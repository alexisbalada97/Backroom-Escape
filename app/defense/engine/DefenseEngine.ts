import * as THREE from "three";
import { VRRig } from "../../shared/vr";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import {
  BATON, BLASTER, SHOP_ORDER, SPRINT_SPEED, STRUCTURES, StructureKind, WALK_SPEED, WAVES,
  CORE_HP, PLAYER_HP, BUILD_TIME, WARDEN,
} from "./config";
import { World, Phase, toCell, cellX, cellZ, hitSphere, Enemy, PlayerState, RESPAWN_POS, WorldEvent, Structure, handlePos, isBehind } from "./world";
import type { NetSession } from "../../shared/net";
import { MAX_PLAYERS } from "../../shared/net";
import { RemoteAvatar } from "../../game/engine/avatar";
import { TDMsg, TDPlayerSnap, Replica, encodeSnap, encodeEvent, decodeEvent } from "./netsync";
import { buildArena, ArenaHandles, SHOP_POS, SHOP_RADIUS } from "./arena";
import { RobotRenderer } from "./robots";
import { StructureRenderer, Ghost } from "./structures";
import { Effects } from "./fx";
import { DefenseAudio } from "./audio";
import { ShopPanel, ShopAction } from "./shop";
import { buildSky, buildBeams, Embers, PostFX, bakeEnvironment, buildHalos } from "./atmosphere";
import { ProjectileRenderer } from "./projectiles";
import { GRENADE, SCATTER, OVERCHARGE, REPAIR } from "./config";
import { Settings, loadSettings, saveSettings, SettingsPanel, SettingsAction, applyAction, tutorialDone, markTutorialDone } from "./settings";

export type TDState = "idle" | "playing" | "paused" | "won" | "lost";
export type Mode = "weapon" | StructureKind;

export interface TDHud {
  wave: number;
  totalWaves: number;
  phase: Phase;
  buildTimer: number;
  scrap: number;
  core: number; // 0..1
  hp: number; // 0..1
  alive: boolean;
  respawn: number;
  heat: number;
  overheated: boolean;
  mode: Mode;
  inventory: Record<StructureKind, number>;
  nearShop: boolean;
  enemiesLeft: number;
  boss: number | null;
  prompt: string | null;
  /** online status, e.g. "ROOM K7QX2 · 3 SURVIVORS · 1 DOWN" — null solo */
  net: string | null;
  /** next wave's composition (build phase only) */
  nextWave: string | null;
  /** blaster / baton put away */
  holstered: { right: boolean; left: boolean };
  /** a placed defense picked up to be moved */
  carrying: StructureKind | null;
  /** online: every survivor's scrap, to coordinate who buys what — null solo */
  team: TeamEntry[] | null;
}

export interface TeamEntry {
  id: number;
  name: string;
  /** CSS color of their name tag */
  color: string;
  scrap: number;
  alive: boolean;
  you: boolean;
  /** what they're carrying to place: a picked-up defense, or bought items */
  carrying: string | null;
}

export interface TDStats {
  wave: number;
  kills: number;
  seconds: number;
  scrap: number;
}

export interface TDCallbacks {
  onState: (s: TDState) => void;
  onHud: (h: TDHud) => void;
  onToast: (msg: string) => void;
  onStats: (s: TDStats) => void;
  /** a blaster/baton hit landed ("kill" if it finished the robot) */
  onHitMarker?: (kind: "hit" | "kill") => void;
  /** something threw inside the game loop (shown on the page so it can be reported) */
  onError?: (message: string) => void;
  /** big centre-screen announcement (wave start / clear) */
  onBanner?: (title: string, sub: string, tone: "alert" | "good") => void;
}

const EYE = 1.7;
const STEP = 1 / 60;
const RADIUS = 0.35;
const UP = new THREE.Vector3(0, 1, 0);
const SNAP = Math.PI / 6;
const NET_HZ = 15;
const FWD = new THREE.Vector3(0, 0, -1);
/** how close a free hand must be to a handle / to its holster */
const GRAB_REACH = 0.35;
const HOLSTER_REACH = 0.26;

export class DefenseEngine {
  state: TDState = "idle";

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private world = new World();
  private arena: ArenaHandles;
  private robots: RobotRenderer;
  private structures: StructureRenderer;
  private ghost: Ghost;
  private fx: Effects;
  private audio = new DefenseAudio();
  private shop: ShopPanel;
  private vr: VRRig;
  private post: PostFX;
  /** muzzle flash light (desktop only — a per-pixel light costs double in VR) */
  private flash = new THREE.PointLight(0x9fe8ff, 0, 8, 2);
  private embers: Embers;
  private halos: THREE.Group;
  private projectiles: ProjectileRenderer;
  // --- grenades (VR: Y arms one in the left hand, left trigger hold+release throws it)
  private grenadeArmed = false;
  private grenadeHeld = false;
  private grenadeMesh: THREE.Mesh;
  private handHist: { p: THREE.Vector3; t: number }[] = [];
  /** blaster mode: single bolts or a close-range scatter (right stick click) */
  private scatter = false;
  /** seconds of overcharge left (picked-up cell: faster, no heat) */
  private overcharge = 0;
  private shieldTipShown = false;
  private cellMesh: THREE.InstancedMesh;
  private cellMat = new THREE.Matrix4();
  /** left-hand energy shield (VR): raised while the free left hand holds grip */
  private handShield: THREE.Mesh;
  /** repair beam target + time to send (guests batch it) */
  private repairTarget: Structure | null = null;
  private repairSend = 0;
  /** extra rotation for the defense being placed (VR: right stick up/down) */
  private placeTurn = 0;
  private turnArmed = true;
  /** bolts that already whizzed past your head (play once each) */
  private whizzed = new Set<number>();
  // --- comfort / fit (VR)
  private settings: Settings = loadSettings();
  private settingsPanel: SettingsPanel;
  private settingsHover: SettingsAction | null = null;
  // --- first-run tutorial (VR)
  private tutStep = tutorialDone() ? -1 : 0;
  private tutT = 0;
  private tutShow = 0;
  // --- automatic quality (VR): steps down when frames run long
  private quality = 0;
  private frameAcc = 0;
  private frameN = 0;
  /** seconds into the VR session we check whether you're sitting down */
  private seatedCheck = -1;

  private clock = new THREE.Clock();
  private acc = 0;
  private elapsed = 0;
  private startedAt = 0;
  private hudTimer = 0;
  /** errors already reported (once each), so a frame that keeps failing doesn't spam */
  private seenErrors = new Set<string>();
  private disposed = false;
  private detach: (() => void) | null = null;

  // --- player
  private yaw = Math.PI * 0.85; // facing the core from the spawn
  private pitch = -0.08;
  private keys = new Set<string>();
  private fireHeld = false;
  private clickQueued = false;
  private mode: Mode = "weapon";
  private heat = 0;
  private overheatT = 0;
  private fireCd = 0;
  private meleeCd = 0;
  private swingT = 0;
  private hurtFlash = 0;
  /** camera shake (flat mode only — never move a VR head) */
  private shake = 0;
  private prompt: string | null = null;

  // --- view models
  private blaster: THREE.Group;
  private blasterCoil: THREE.MeshStandardMaterial;
  private baton: THREE.Group;
  private batonTip = new THREE.Object3D();
  private muzzle = new THREE.Object3D();
  private laser: THREE.Mesh;
  /** holsters: blaster on the right hip, baton on the left */
  private holstered = { right: false, left: false };
  private holsterR: THREE.Group;
  private holsterL: THREE.Group;
  private handR: THREE.Group;
  private handL: THREE.Group;
  /** aim point on the right controller when the blaster is holstered */
  private pointer = new THREE.Object3D();
  private bodyYaw = 0;
  /** the defense whose handle you could grab right now */
  private grabTarget: Structure | null = null;
  /** a weapon-holding hand is at a handle (hint: holster to grab) */
  private grabBlocked = false;

  // --- VR
  private dolly = new THREE.Group();
  private vrYaw = 0;
  private vrRecenter = 0;
  private tipPrev = new THREE.Vector3();
  private tipHasPrev = false;
  private meleeHitAt = new Map<number, number>();
  private vrExitTimer = -1;
  /** seconds both thumbsticks have been held in (the VR pause gesture) */
  private pauseHold = 0;

  // --- scratch
  private vA = new THREE.Vector3();
  private vB = new THREE.Vector3();
  private vDir = new THREE.Vector3();
  private qA = new THREE.Quaternion();
  private ray = new THREE.Ray();
  private plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private unlockAt = -10000;

  // --- online
  private net: NetSession<TDMsg> | null;
  private replica: Replica | null = null;
  /** host: everyone's latest pose (mine included) */
  private poses = new Map<number, TDPlayerSnap>();
  /** host: events to ship in the next snapshot */
  private outEvents: (string | number)[][] = [];
  private avatars = new Map<number, RemoteAvatar>();
  private netTimer = 0;
  private dummySpot = new THREE.SpotLight();

  readonly touchOnly =
    typeof window !== "undefined" &&
    window.matchMedia?.("(pointer: coarse)").matches === true &&
    window.matchMedia?.("(hover: none)").matches === true;

  constructor(
    private container: HTMLElement,
    private canvas: HTMLCanvasElement,
    private cb: TDCallbacks,
    net: NetSession<TDMsg> | null = null,
  ) {
    this.net = net && !net.closed ? net : null;
    if (this.net) {
      this.world.removePlayer(0);
      this.world.player(this.myId);
      if (!this.net.isHost) this.replica = new Replica();
      this.net.onGame = (m, from) => this.onNet(m, from);
    }
    const w = container.clientWidth, h = container.clientHeight;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(w, h, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;

    this.camera = new THREE.PerspectiveCamera(75, w / h, 0.05, 400);
    this.camera.rotation.order = "YXZ";
    this.scene.add(this.camera);
    this.scene.add(this.dolly);

    this.arena = buildArena(this.scene, this.world);
    buildSky(this.scene);
    bakeEnvironment(this.renderer, this.scene);
    buildBeams(this.scene);
    this.embers = new Embers(this.scene);
    this.scene.add(this.flash);
    this.halos = buildHalos(this.scene);
    this.grenadeMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.06, 14, 10),
      new THREE.MeshStandardMaterial({ color: 0x2a2f24, metalness: 0.5, roughness: 0.5, emissive: 0xff3010, emissiveIntensity: 1.5 }),
    );
    this.grenadeMesh.visible = false;
    this.cellMesh = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.22, 0),
      new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x80ffe0, emissiveIntensity: 2.6 }),
      32,
    );
    this.cellMesh.frustumCulled = false;
    this.cellMesh.count = 0;
    this.scene.add(this.cellMesh);
    this.handShield = new THREE.Mesh(
      new THREE.CircleGeometry(0.34, 32),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 1.4, 1.6), transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }),
    );
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.012, 6, 40), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2, 2.2), toneMapped: false }));
    this.handShield.add(rim);
    this.handShield.visible = false;
    this.post = new PostFX(this.renderer, this.scene, this.camera, w, h);
    this.arena.sun.castShadow = true;
    this.robots = new RobotRenderer(this.scene, true);
    this.structures = new StructureRenderer(this.scene, true);
    this.ghost = new Ghost(this.scene);
    this.fx = new Effects(this.scene);
    this.projectiles = new ProjectileRenderer(this.scene, this.fx);
    this.shop = new ShopPanel(this.arena.shopPanelAnchor);
    this.settingsPanel = new SettingsPanel(this.arena.shopPanelAnchor.parent!);

    // view models
    const bl = buildBlaster();
    this.blaster = bl.root;
    this.blasterCoil = bl.coil;
    this.muzzle.position.set(0, 0.035, -0.33);
    this.blaster.add(this.muzzle);
    this.baton = buildBaton();
    this.batonTip.position.set(0, 0, -0.62);
    this.baton.add(this.batonTip);
    this.laser = new THREE.Mesh(
      new THREE.CylinderGeometry(0.004, 0.004, 1, 6).rotateX(Math.PI / 2).translate(0, 0, -0.5),
      new THREE.MeshBasicMaterial({ color: 0x80e0ff, transparent: true, opacity: 0.7, fog: false }),
    );
    this.laser.visible = false;
    this.scene.add(this.laser);
    this.holsterR = buildHolster(0.26);
    this.holsterL = buildHolster(0.5);
    this.holsterR.visible = this.holsterL.visible = false;
    this.scene.add(this.holsterR, this.holsterL);
    this.handR = buildHand(1);
    this.handL = buildHand(-1);
    this.pointer.position.set(0, 0, -0.06);
    this.attachFlat();

    this.vr = new VRRig(this.renderer, this.scene, this.camera);
    this.scene.remove(this.vr.dolly); // we use our own rig…
    this.vr.adoptGrips(this.dolly); // …so the controllers (and what they hold) ride in it
    this.vr.onGrip = () => this.mountVR();
    this.vr.onSessionEnd = () => this.onVREnd();
    this.renderer.xr.addEventListener("sessionstart", () => this.onVRStart());

    this.attachInput();
    this.renderer.setAnimationLoop(this.loop);
    this.pushHud();
  }

  /* ------------------------------ lifecycle ------------------------------ */

  start() {
    if (this.state !== "idle") return;
    this.audio.init();
    this.audio.resume();
    this.begin();
    this.lock();
  }

  startVR() {
    if (this.state !== "idle") return;
    const entering = this.vr.enter();
    this.audio.init();
    this.audio.resume();
    this.begin();
    void entering.then((ok) => {
      if (!ok && !this.disposed) {
        this.cb.onToast("COULD NOT OPEN THE HEADSET SESSION");
        this.pause();
      }
    });
  }

  private begin() {
    this.startedAt = this.elapsed;
    this.setState("playing");
    this.toast("BUY DEFENSES AT THE YELLOW TERMINAL — START THE FIRST WAVE WHEN READY");
  }

  resume() {
    if (this.state !== "paused") return;
    this.lock();
  }

  resumeVR() {
    if (this.state !== "paused") return;
    void this.vr.enter().then((ok) => {
      if (this.disposed) return;
      if (!ok) {
        this.cb.onToast("COULD NOT OPEN THE HEADSET SESSION");
        return;
      }
      this.audio.resume();
      this.setState("playing");
    });
  }

  pause() {
    if (this.state !== "playing") return;
    this.keys.clear();
    this.fireHeld = false;
    this.audio.suspend();
    this.setState("paused");
  }

  /** shop actions from the React overlay (desktop shortcut list) */
  buy(kind: StructureKind) {
    this.doShop({ t: "buy", kind });
  }

  startWave() {
    this.doShop({ t: "wave" });
  }

  get inVR() {
    return this.renderer.xr.isPresenting;
  }

  private setState(s: TDState) {
    if (this.state === s) return;
    this.state = s;
    this.cb.onState(s);
  }

  private toast(msg: string, secs = 3.2) {
    this.cb.onToast(msg);
    if (this.inVR) this.vr.hud.show(wrap(msg, 34), secs);
  }

  /** hands, mapped for left-handed players (blaster hand = "right") */
  private grip(side: "left" | "right") {
    return this.vr.grip(this.settings.leftHanded ? (side === "left" ? "right" : "left") : side);
  }
  private pulse(side: "left" | "right" | "both", intensity: number, ms: number) {
    const s = side === "both" || !this.settings.leftHanded ? side : side === "left" ? "right" : "left";
    this.vr.pulse(s, intensity, ms);
  }
  private pollHands() {
    const h = this.vr.pollHands();
    return this.settings.leftHanded ? { left: h.right, right: h.left } : h;
  }

  private get myId() {
    return this.net?.myId ?? 0;
  }

  /** my own survivor record (on a guest, a replica whose position is mine) */
  private get me(): PlayerState {
    return this.world.player(this.myId);
  }

  private get isGuest() {
    return this.replica !== null;
  }

  /* ------------------------------ pointer lock ------------------------------ */

  private lock() {
    const wait = 1350 - (performance.now() - this.unlockAt);
    const go = () => {
      if (this.disposed || document.pointerLockElement === this.canvas) return;
      try {
        const r = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        r?.catch?.(() => {});
      } catch {
        /* needs a gesture */
      }
    };
    if (wait > 0) setTimeout(go, wait);
    else go();
  }

  private attachInput() {
    const onMove = (e: MouseEvent) => {
      if (this.state !== "playing" || document.pointerLockElement !== this.canvas) return;
      if (Math.abs(e.movementX) > 500 || Math.abs(e.movementY) > 500) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch - e.movementY * 0.0022));
    };
    const onDown = (e: MouseEvent) => {
      if (this.state !== "playing" || this.inVR) return;
      if (document.pointerLockElement !== this.canvas) {
        this.lock();
        return;
      }
      if (e.button === 0) {
        this.fireHeld = true;
        this.clickQueued = true;
      } else if (e.button === 2 && !this.holstered.left) this.meleeFlat();
    };
    const onUp = (e: MouseEvent) => {
      if (e.button === 0) this.fireHeld = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (this.state !== "playing" || this.inVR) return;
      if (["KeyW", "KeyA", "KeyS", "KeyD", "Space", "KeyQ", "KeyF"].includes(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === "KeyQ") this.cycleMode();
      if (e.code === "KeyF" && !this.holstered.left) this.meleeFlat();
      if (e.code === "KeyN" || e.code === "Enter") this.doShop({ t: "wave" });
      if (e.code === "KeyX" && this.mode !== "weapon") this.setMode("weapon");
      if (e.code === "KeyG" && this.me.grenades > 0 && this.me.alive) {
        const eye = this.camera.getWorldPosition(new THREE.Vector3());
        const dir = this.camera.getWorldDirection(new THREE.Vector3());
        this.launchGrenade(eye.addScaledVector(dir, 0.5), dir.multiplyScalar(13).add(new THREE.Vector3(0, 3, 0)));
      }
      if (e.code === "KeyR") this.toggleScatter();
      if (e.code === "KeyH") {
        const on = !(this.holstered.right && this.holstered.left);
        this.setHolster("right", on);
        this.setHolster("left", on);
      }
      if (e.code === "KeyE" && this.grabTarget) this.pickUp(this.grabTarget);
      const n = ["Digit1", "Digit2", "Digit3", "Digit4"].indexOf(e.code);
      if (n >= 0 && this.nearShop) this.doShop({ t: "buy", kind: SHOP_ORDER[n] });
    };
    const onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code);
    const onLock = () => {
      if (document.pointerLockElement === this.canvas) {
        if (this.state === "paused") {
          this.audio.resume();
          this.setState("playing");
        }
      } else {
        this.unlockAt = performance.now();
        if (this.state === "playing" && !this.inVR) this.pause();
      }
    };
    const onBlur = () => {
      if (this.state === "playing" && !this.inVR) this.pause();
    };
    const onCtx = (e: Event) => e.preventDefault();
    const onResize = () => this.onResize();
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("keydown", onKey);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("pointerlockchange", onLock);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize);
    this.canvas.addEventListener("contextmenu", onCtx);
    this.detach = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("pointerlockchange", onLock);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
      this.canvas.removeEventListener("contextmenu", onCtx);
    };
  }

  private onResize() {
    if (this.renderer.xr.isPresenting) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.post.setSize(w, h, this.renderer.getPixelRatio());
  }

  /* --------------------------------- VR --------------------------------- */

  /** flat mode: both tools held in front of the camera */
  private attachFlat() {
    this.camera.add(this.blaster, this.baton);
    this.blaster.position.set(0.22, -0.22, -0.42);
    this.blaster.scale.setScalar(0.85);
    this.blaster.rotation.set(0.02, 0.04, 0);
    this.baton.position.set(-0.34, -0.36, -0.36);
    this.baton.rotation.set(0.2, 0.3, 0.3);
    // flat mode: a holstered tool simply leaves the view
    this.blaster.visible = !this.holstered.right;
    this.baton.visible = !this.holstered.left;
    this.handR.removeFromParent();
    this.handL.removeFromParent();
    this.holsterR.visible = this.holsterL.visible = false;
    this.laser.visible = false;
  }

  /** VR: each tool in its hand, or in its hip holster with a bare hand showing */
  private mountVR() {
    if (!this.inVR) return;
    const right = this.grip("right"), left = this.grip("left");
    this.blaster.visible = this.baton.visible = true;
    this.blaster.scale.setScalar(1);
    if (this.holstered.right) {
      this.holsterR.add(this.blaster);
      this.blaster.position.set(0, 0.0, 0.02);
      this.blaster.rotation.set(0, 0, 0);
    } else {
      (right ?? this.camera).add(this.blaster);
      this.blaster.position.set(0, right ? -0.01 : -0.25, right ? 0.02 : -0.4);
      this.blaster.rotation.set(0, 0, 0);
    }
    if (this.holstered.left) {
      this.holsterL.add(this.baton);
      this.baton.position.set(0, 0, 0.0);
      this.baton.rotation.set(0, 0, 0);
    } else {
      (left ?? this.camera).add(this.baton);
      this.baton.position.set(0, left ? 0 : -0.3, left ? 0.05 : -0.4);
      this.baton.rotation.set(0, 0, 0);
    }
    if (right) {
      right.add(this.pointer);
      if (this.holstered.right) right.add(this.handR);
      else this.handR.removeFromParent();
    }
    if (left) {
      if (this.holstered.left) left.add(this.handL);
      else this.handL.removeFromParent();
    }
    this.holsterR.visible = this.holsterL.visible = true;
    this.vr.attachLeft(null); // our own hands
    this.vr.hud.setWristAnchor(left);
  }

  /** put a tool away / take it out (VR: at the hip; flat: H) */
  private setHolster(side: "right" | "left", on: boolean) {
    if (this.holstered[side] === on) return;
    this.holstered[side] = on;
    if (side === "left") this.tipHasPrev = false;
    if (on && side === "right") this.fireHeld = false;
    if (this.inVR) {
      this.mountVR();
      this.pulse(side, 0.5, 45);
    } else this.attachFlat();
    this.audio.play(on ? "place" : "whoosh", undefined, 0.35);
    this.pushHud();
  }

  /** hips follow the head's yaw lazily (turning your head doesn't swing the holsters) */
  private placeHolsters(dt: number) {
    const head = this.camera.getWorldPosition(this.vB);
    let d = this.yaw - this.bodyYaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    if (Math.abs(d) > 0.6) this.bodyYaw += d * Math.min(1, dt * 3);
    const y = Math.max(0.5, head.y * this.settings.holsterHeight);
    const rx = Math.cos(this.bodyYaw), rz = -Math.sin(this.bodyYaw);
    const fx = -Math.sin(this.bodyYaw), fz = -Math.cos(this.bodyYaw);
    const flip = this.settings.leftHanded ? -1 : 1;
    for (const [h, side] of [[this.holsterR, flip], [this.holsterL, -flip]] as const) {
      h.position.set(head.x + rx * 0.21 * side + fx * 0.04, y, head.z + rz * 0.21 * side + fz * 0.04);
      // hang muzzle-down, tilted a little forward, like a real holster
      h.rotation.set(-Math.PI / 2 + 0.25, this.bodyYaw, 0, "YXZ");
    }
  }

  private onVRStart() {
    this.dolly.add(this.camera);
    this.camera.position.set(0, EYE, 0);
    this.vrYaw = this.yaw;
    this.dolly.rotation.set(0, this.vrYaw, 0);
    this.vrRecenter = 4;
    this.mountVR();
    this.vr.hud.setActive(true, this.scene);
    // shadows and the extra gate lights are the first things a Quest can't afford
    this.arena.sun.castShadow = false;
    this.flash.visible = false;
    this.halos.visible = true;
    this.projectiles.trailEvery = 0.06;
    this.robots.setShadows(false);
    this.structures.setShadows(false);
    this.renderer.toneMappingExposure = 1.1;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.bodyYaw = this.yaw;
    this.seatedCheck = 3;
    this.toast("TRIGGER FIRE · SWING LEFT HAND · Y = GRENADE · GRIP AT HIP = HOLSTER · GRIP ON A HANDLE = MOVE IT · DUCK THE GREEN BOLTS", 8);
  }

  private onVREnd() {
    if (this.disposed) return;
    this.dolly.remove(this.camera);
    this.scene.add(this.camera);
    this.camera.rotation.order = "YXZ";
    this.attachFlat();
    this.vr.hud.setActive(false, this.scene);
    this.arena.sun.castShadow = true;
    this.flash.visible = true;
    this.halos.visible = false;
    this.projectiles.trailEvery = 0.03;
    this.robots.setShadows(true);
    this.structures.setShadows(true);
    this.renderer.toneMappingExposure = 1.1;
    this.vrExitTimer = -1;
    this.tipHasPrev = false;
    this.onResize();
    if (this.state === "playing") this.pause();
  }

  /* ------------------------------ the loop ------------------------------ */

  private loop = () => {
    if (this.disposed) return;
    const dt = Math.min(0.05, this.clock.getDelta());
    this.elapsed += dt;
    // one bad frame must never freeze the headset: report it, keep drawing
    try {
      this.tick(dt);
    } catch (err) {
      this.reportError(err);
    }
    try {
      if (this.renderer.xr.isPresenting) this.renderer.render(this.scene, this.camera);
      else this.post.render(this.me.alive ? this.hurtFlash * 0.8 : 0.9);
    } catch (err) {
      this.reportError(err);
    }
  };

  /** show an error where the player can read it: in the headset and on the page */
  private reportError(err: unknown) {
    const e = err instanceof Error ? err : new Error(String(err));
    const where = (e.stack ?? "").split("\n").find((l) => l.includes(".js") || l.includes(".ts")) ?? "";
    const key = e.message + where;
    if (this.seenErrors.has(key)) return;
    this.seenErrors.add(key);
    console.error("[reactor-siege]", e);
    const msg = `ERROR: ${e.message}`.toUpperCase();
    const lines = ["SOMETHING BROKE — SEND THIS TO CLAUDE:"];
    for (let i = 0; i < msg.length && lines.length < 5; i += 34) lines.push(msg.slice(i, i + 34));
    try {
      this.vr.hud.show(lines, 20);
    } catch {
      /* the HUD itself is broken */
    }
    this.cb.onError?.(`${e.message} ${where.trim()}`);
    // a corrupt position (NaN) would leave the whole rig invisible: put me back
    const p = this.me;
    if (!Number.isFinite(p.pos.x) || !Number.isFinite(p.pos.z)) p.pos.copy(RESPAWN_POS);
    if (!Number.isFinite(this.vrYaw)) this.vrYaw = 0;
    if (!Number.isFinite(this.yaw)) this.yaw = 0;
    if (!Number.isFinite(this.bodyYaw)) this.bodyYaw = 0;
  }

  private tick(dt: number) {
    const w = this.world;

    if (this.state === "playing") {
      if (this.inVR) this.updateVR(dt);
      else this.updateFlat(dt);
      this.updateWeapons(dt);
    }
    this.attractCamera();
    this.updateTutorial(dt);
    this.updateQuality(dt);
    this.checkSeated(dt);
    // robots ignore me while I'm still in the menu / after the run
    this.me.present = this.state === "playing" || this.state === "paused";

    if (this.replica) {
      // guest: the host simulates; we glide our copy toward its snapshots
      this.replica.interpolate(w, dt);
      this.consumeEvents();
    } else {
      // Solo: the world pauses with you. Online host: it never does —
      // your friends are still in there.
      const simulate = this.net
        ? this.state !== "won" && this.state !== "lost"
        : this.state === "playing";
      if (simulate) {
        this.acc += dt;
        let n = 0;
        while (this.acc >= STEP && n < 4) {
          w.step(STEP);
          this.acc -= STEP;
          n++;
        }
        if (n === 4) this.acc = 0;
        this.consumeEvents();
      } else if (this.state === "won" || this.state === "lost") {
        w.step(dt);
        this.consumeEvents();
      }
    }
    this.netTick(dt);

    this.present(dt);

    this.hudTimer -= dt;
    if (this.hudTimer <= 0) {
      this.hudTimer = 0.1;
      this.pushHud();
    }
    if (this.vrExitTimer > 0) {
      this.vrExitTimer -= dt;
      if (this.vrExitTimer <= 0) this.vr.exit();
    }
    this.embers.update(dt, this.elapsed);
    this.flash.intensity = Math.max(0, this.flash.intensity - dt * 120);
    // NaN creeping into my position would leave the rig (and the controllers) invisible
    const p = this.me;
    if (!Number.isFinite(p.pos.x) || !Number.isFinite(p.pos.z)) {
      p.pos.copy(RESPAWN_POS);
      this.reportError(new Error("player position was NaN — reset"));
    }
  }

  /**
   * Menu / result screens: a slow crane shot circling the reactor instead
   * of a camera parked at ground level with a floating gun in it.
   */
  private attractCamera() {
    const attract = !this.inVR && (this.state === "idle" || this.state === "won" || this.state === "lost");
    if (!attract) {
      if (!this.inVR && this.wasAttract) {
        this.wasAttract = false;
        this.blaster.visible = !this.holstered.right;
        this.baton.visible = !this.holstered.left;
      }
      return;
    }
    this.wasAttract = true;
    this.blaster.visible = this.baton.visible = false;
    const t = this.elapsed * 0.045 + 0.6;
    const r = 21 + Math.sin(this.elapsed * 0.11) * 3;
    this.camera.position.set(Math.sin(t) * r, 7.5 + Math.sin(this.elapsed * 0.07) * 1.5, Math.cos(t) * r);
    this.camera.lookAt(0, 2.6, 0);
  }
  private wasAttract = false;

  /* ------------------------------ movement ------------------------------ */

  private updateFlat(dt: number) {
    const p = this.me;
    let ix = 0, iz = 0;
    if (p.alive) {
      if (this.keys.has("KeyW")) iz -= 1;
      if (this.keys.has("KeyS")) iz += 1;
      if (this.keys.has("KeyA")) ix -= 1;
      if (this.keys.has("KeyD")) ix += 1;
    }
    const speed = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") ? SPRINT_SPEED : WALK_SPEED;
    this.move(ix, iz, speed, this.yaw, dt);
    const down = !p.alive ? 0.9 : 0;
    this.camera.position.set(p.pos.x, EYE - down + Math.sin(this.elapsed * 9) * 0.015 * Math.min(1, Math.hypot(ix, iz)), p.pos.z);
    this.camera.rotation.set(this.pitch, this.yaw, !p.alive ? 0.5 : 0);
    if (this.shake > 0.001) {
      const k = this.shake * this.shake;
      this.camera.position.x += (Math.random() - 0.5) * 0.14 * k;
      this.camera.position.y += (Math.random() - 0.5) * 0.14 * k;
      this.camera.rotation.z += (Math.random() - 0.5) * 0.05 * k;
      this.shake = Math.max(0, this.shake - dt * 2.5);
    }
    // melee swing animation
    this.swingT = Math.max(0, this.swingT - dt * 4);
    const sw = Math.sin(this.swingT * Math.PI);
    // rest low on the left; a swing sweeps the tip across the view
    this.baton.rotation.set(0.2 + sw * 0.5, 0.3 - sw * 1.3, 0.3 - sw * 0.9);
    this.baton.position.set(-0.34 + sw * 0.3, -0.36 + sw * 0.12, -0.36 - sw * 0.1);
    // recoil settles
    this.blaster.position.z += (-0.42 - this.blaster.position.z) * Math.min(1, dt * 14);
  }

  private move(ix: number, iz: number, speed: number, yaw: number, dt: number) {
    const p = this.me;
    if (ix || iz) {
      const len = Math.hypot(ix, iz);
      const nx = ix / Math.max(1, len), nz = iz / Math.max(1, len);
      const s = Math.sin(yaw), c = Math.cos(yaw);
      p.pos.x += (c * nx + s * nz) * speed * dt;
      p.pos.z += (-s * nx + c * nz) * speed * dt;
    }
    this.world.collide(p.pos, RADIUS);
  }

  private updateVR(dt: number) {
    const p = this.me;
    const hands = this.pollHands();
    const cl = this.camera.position;
    let sY = Math.sin(this.vrYaw), cY = Math.cos(this.vrYaw);
    let offX = cl.x * cY + cl.z * sY;
    let offZ = -cl.x * sY + cl.z * cY;
    if (this.vrRecenter > 0) this.vrRecenter--;
    else {
      p.pos.x = this.dolly.position.x + offX;
      p.pos.z = this.dolly.position.z + offZ;
    }
    // snap turn (applied after following the head, so it pivots about it)
    const rx = hands.right.stickX;
    if (this.settings.smoothTurn) {
      if (Math.abs(rx) > 0.2) this.vrYaw -= Math.sign(rx) * (Math.abs(rx) - 0.2) * 2.6 * dt;
    } else if (this.snapArmed && Math.abs(rx) > 0.7) {
      this.vrYaw += rx > 0 ? -SNAP : SNAP;
      this.snapArmed = false;
    } else if (Math.abs(rx) < 0.3) this.snapArmed = true;
    // head yaw drives stick direction
    this.qA.setFromAxisAngle(UP, this.vrYaw).multiply(this.camera.quaternion);
    const dir = this.vDir.set(0, 0, -1).applyQuaternion(this.qA);
    this.yaw = Math.atan2(-dir.x, -dir.z);
    this.pitch = Math.asin(Math.max(-1, Math.min(1, dir.y)));

    const mx = p.alive ? hands.left.stickX : 0, mz = p.alive ? hands.left.stickY : 0;
    const mag = Math.hypot(mx, mz);
    if (mag > 0.15) this.move(mx, mz, mag > 0.94 ? SPRINT_SPEED : WALK_SPEED, this.yaw, dt);
    else this.world.collide(p.pos, RADIUS);

    sY = Math.sin(this.vrYaw);
    cY = Math.cos(this.vrYaw);
    offX = cl.x * cY + cl.z * sY;
    offZ = -cl.x * sY + cl.z * cY;
    this.dolly.position.set(p.pos.x - offX, this.settings.seated ? 0.45 : 0, p.pos.z - offZ);
    this.dolly.rotation.set(0, this.vrYaw, 0);
    this.dolly.updateMatrixWorld(true);

    // buttons
    this.fireHeld = p.alive && hands.right.trigger;
    if (hands.right.triggerDown) this.clickQueued = true;
    if (hands.right.aDown) this.cycleMode();
    if (hands.right.bDown && this.mode !== "weapon") this.setMode("weapon");
    // pause: hold BOTH thumbsticks in (the Quest keeps its menu button for itself)
    if (hands.left.stick && hands.right.stick) {
      this.pauseHold += dt;
      if (this.pauseHold > 0.25) this.vr.hud.show(["PAUSING…", "KEEP BOTH STICKS PRESSED"], 0.3);
      if (this.pauseHold >= 1.2) {
        this.pauseHold = 0;
        this.vr.exit(); // session end → onVREnd → pause() → the menu with RESUME
        return;
      }
    } else this.pauseHold = 0;
    if (hands.right.stickDown && !hands.left.stick) this.toggleScatter();
    // build mode: flick the right stick up/down to rotate what you're placing
    const ry = hands.right.stickY;
    if (this.mode !== "weapon" && this.turnArmed && Math.abs(ry) > 0.7) {
      this.placeTurn += ry < 0 ? Math.PI / 4 : -Math.PI / 4;
      this.turnArmed = false;
      this.pulse("right", 0.25, 25);
    } else if (Math.abs(ry) < 0.3) this.turnArmed = true;
    if (hands.left.aDown) this.doShop({ t: "wave" }); // X
    // Y: arm a grenade in the left hand (puts the baton away)
    if (hands.left.bDown && !this.grenadeArmed) {
      if (this.me.grenades > 0) {
        this.grenadeArmed = true;
        this.setHolster("left", true);
        const lg = this.grip("left");
        if (lg) {
          lg.add(this.grenadeMesh);
          this.grenadeMesh.position.set(0, -0.02, -0.06);
        }
        this.grenadeMesh.visible = true;
        this.pulse("left", 0.4, 40);
      } else this.toast("NO GRENADES — BUY A PACK AT THE TERMINAL", 2);
    }
    if (this.grenadeArmed) {
      // track the hand so the throw carries your real arm speed
      const lg = this.grip("left");
      if (lg) {
        this.handHist.push({ p: lg.getWorldPosition(new THREE.Vector3()), t: this.elapsed });
        // keep ~150 ms of hand motion: the release swing, not the wind-up
        // (and at least 6 samples, so a slow frame rate never empties it)
        while (this.handHist.length > 6 && this.elapsed - this.handHist[0].t > 0.15) this.handHist.shift();
      }
      if (hands.left.triggerDown) this.grenadeHeld = true;
      if (this.grenadeHeld && !hands.left.trigger) this.throwGrenadeVR(dt);
    } else if (hands.left.triggerDown && this.mode === "weapon") this.clickQueued = true; // left trigger also clicks the shop

    this.placeHolsters(dt);
    this.updateGrab(hands.right.gripDown, hands.left.gripDown);
    // left hand free (baton holstered, no grenade) + grip held = energy shield
    const lg = this.grip("left");
    const raise = !!lg && p.alive && this.holstered.left && !this.grenadeArmed && hands.left.grip && !this.grabTarget;
    if (raise && lg) {
      if (this.handShield.parent !== lg) {
        lg.add(this.handShield);
        this.handShield.position.set(0, 0.02, -0.16);
        this.handShield.rotation.set(0, 0, 0);
      }
      this.handShield.visible = true;
      p.shield = this.handShield.getWorldPosition(p.shield ?? new THREE.Vector3());
    } else {
      this.handShield.visible = false;
      p.shield = null;
    }
    if (!this.holstered.left) this.updateSwing(dt);
    this.renderer.toneMappingExposure = 1.1 * (p.alive ? 1 - this.hurtFlash * 0.35 : 0.25);
  }
  private snapArmed = true;

  /** release: velocity = how your hand was actually moving over the last frames */
  private throwGrenadeVR(dt: number) {
    this.grenadeArmed = false;
    this.grenadeHeld = false;
    this.grenadeMesh.visible = false;
    this.grenadeMesh.removeFromParent();
    const h = this.handHist;
    const from = h.length ? h[h.length - 1].p.clone() : this.me.pos.clone().setY(1.3);
    // peak hand velocity over the window: people brake their arm as they let go,
    // so the last sample alone would throw the grenade at their feet
    const vel = new THREE.Vector3();
    for (let i = 1; i < h.length; i++) {
      const span = h[i].t - h[i - 1].t;
      if (span < 1e-3) continue;
      const v = h[i].p.clone().sub(h[i - 1].p).divideScalar(span);
      if (v.lengthSq() > vel.lengthSq()) vel.copy(v);
    }
    void dt;
    vel.multiplyScalar(this.settings.throwPower); // a little help — nobody throws hard in a living room
    if (vel.length() > 28) vel.setLength(28);
    this.handHist = [];
    this.launchGrenade(from, vel);
    this.pulse("left", 0.6, 50);
  }

  private launchGrenade(from: THREE.Vector3, vel: THREE.Vector3) {
    this.audio.play("whoosh", from, 0.8);
    if (this.isGuest) {
      if (this.me.grenades <= 0) return;
      this.me.grenades--;
      this.net!.send({ t: "throw", p: [r2(from.x), r2(from.y), r2(from.z)], v: [r2(vel.x), r2(vel.y), r2(vel.z)] });
    } else this.world.throwGrenade(this.myId, from, vel);
  }

  /** VR melee: the baton hits whatever its tip passes through fast enough */
  private updateSwing(dt: number) {
    const tip = this.batonTip.getWorldPosition(this.vA);
    if (!this.tipHasPrev) {
      this.tipPrev.copy(tip);
      this.tipHasPrev = true;
      return;
    }
    const speed = tip.distanceTo(this.tipPrev) / Math.max(dt, 1e-4);
    const vel = this.vB.subVectors(tip, this.tipPrev);
    this.tipPrev.copy(tip);
    if (speed < BATON.swingSpeed || !this.me.alive) return;
    for (const e of this.world.enemies) {
      if (!e.alive) continue;
      const hs = hitSphere(e);
      const d = Math.hypot(e.pos.x - tip.x, hs.y - tip.y, e.pos.z - tip.z);
      if (d > hs.r + 0.25) continue;
      const last = this.meleeHitAt.get(e.id) ?? -10;
      if (this.elapsed - last < BATON.cooldown) continue;
      this.meleeHitAt.set(e.id, this.elapsed);
      const knock = vel.setY(0).normalize().multiplyScalar(BATON.knockback * 2);
      this.hitEnemy(e, BATON.damage * Math.min(1.5, speed / 4), knock);
      this.fx.burst(tip, 10, 0x80c0ff, 4, 0.3);
      this.audio.play("melee", tip);
      this.pulse("left", 0.9, 70);
    }
  }

  /* ------------------------------ weapons ------------------------------ */

  private updateWeapons(dt: number) {
    const p = this.me;
    this.fireCd -= dt;
    this.meleeCd -= dt;
    this.hurtFlash = Math.max(0, this.hurtFlash - dt * 2);
    if (this.overheatT > 0) {
      this.overheatT -= dt;
      this.heat = Math.max(0, this.heat - dt * BLASTER.coolRate * 0.6);
    } else if (!this.fireHeld || this.mode !== "weapon") {
      this.heat = Math.max(0, this.heat - dt * BLASTER.coolRate);
    }
    const coil = this.blasterCoil;
    coil.emissive.setRGB(0.2 + this.heat * 1.0, 0.85 - this.heat * 0.7, 1 - this.heat * 0.95);
    coil.emissiveIntensity = this.overheatT > 0 ? 0.6 + Math.sin(this.elapsed * 30) * 0.5 : 1.1;

    // where am I aiming? (flat: screen center; VR: the blaster barrel)
    const origin = this.vA, dir = this.vDir;
    if (this.inVR) {
      const aimNode = this.holstered.right ? this.pointer : this.muzzle;
      aimNode.getWorldPosition(origin);
      aimNode.getWorldQuaternion(this.qA);
      dir.set(0, 0, -1).applyQuaternion(this.qA);
    } else {
      this.camera.getWorldPosition(origin);
      this.camera.getWorldDirection(dir);
    }

    // a defense being moved stays "in hand" until it's set down again
    if (p.carrying && this.mode !== p.carrying.kind) this.mode = p.carrying.kind;
    if (!this.inVR) this.updateGrabFlat(origin, dir);

    // 1) shop panel under the aim takes the click
    const nearShop = this.nearShop;
    const hover = nearShop && p.alive ? this.shop.hover(origin, dir) : null;
    this.shop.setState({
      grenades: this.me.grenades,
      scrap: Math.floor(this.me.scrap),
      inventory: this.me.inventory,
      phase: this.world.phase,
      near: nearShop,
      hover,
      wave: this.world.wave,
    });

    // 1b) the comfort & fit screen on the terminal's flank
    this.settingsHover = nearShop && p.alive && !hover ? this.settingsPanel.hover(origin, dir) : null;
    this.settingsPanel.draw(this.settings, this.settingsHover);

    // 2) build placement
    let ghostKind: StructureKind | null = null;
    let cell: { gx: number; gz: number } | null = null;
    if (this.mode !== "weapon" && p.alive && !hover) {
      this.ray.set(origin, dir);
      const hit = this.ray.intersectPlane(this.plane, this.vB);
      if (hit && hit.distanceTo(origin) < 14) {
        cell = toCell(hit.x, hit.z);
        ghostKind = this.mode;
      }
    }
    const ok = cell ? this.world.canPlace(cell.gx, cell.gz) : false;
    this.ghost.show(ghostKind, cell ? cellX(cell.gx) : 0, cell ? cellZ(cell.gz) : 0, ok, cell ? this.placeYaw(cell.gx, cell.gz) : 0);

    // VR laser pointer when there is something to point at
    if (this.inVR) {
      const showLaser = !!hover || !!this.settingsHover || this.mode !== "weapon";
      this.laser.visible = showLaser;
      if (showLaser) {
        const len = hover ? this.shop.hoverDist : this.settingsHover ? this.settingsPanel.hoverDist : cell ? this.vB.distanceTo(origin) : 6;
        this.laser.position.copy(origin);
        this.laser.quaternion.setFromUnitVectors(FWD, dir);
        this.laser.scale.set(1, 1, Math.max(0.05, len));
      }
    }

    // clicks
    if (this.clickQueued) {
      this.clickQueued = false;
      if (hover) this.doShop(hover);
      else if (this.settingsHover) this.changeSetting(this.settingsHover);
      else if (this.mode !== "weapon" && cell) this.placeAt(cell.gx, cell.gz, ok);
    }

    // 2b) repair beam: free right hand (blaster holstered) aimed at a hurt defense
    this.repairTarget = null;
    if (this.holstered.right && this.mode === "weapon" && !hover && p.alive) {
      let bestD = REPAIR.range;
      for (const st of this.world.structures) {
        if (!st.alive || st.hp >= st.maxHp) continue;
        const c = this.vB.set(st.pos.x, 0.8, st.pos.z);
        const to = c.clone().sub(origin);
        const along = to.dot(dir);
        if (along < 0 || along > bestD) continue;
        if (to.addScaledVector(dir, -along).length() > 0.9) continue;
        bestD = along;
        this.repairTarget = st;
      }
      if (this.repairTarget && this.fireHeld) {
        const st = this.repairTarget;
        const at = new THREE.Vector3(st.pos.x, 0.8, st.pos.z);
        this.fx.beam(origin, at, 0x60ff90, 0.04, 0.06);
        if (Math.random() < 0.5) this.fx.burst(at, 2, 0x80ffb0, 1.5, 0.3);
        if (this.inVR && Math.random() < 0.3) this.pulse("right", 0.15, 20);
        if (this.isGuest) {
          this.repairSend += dt;
          if (this.repairSend > 0.1) {
            this.net!.send({ t: "repair", id: st.id, dt: Math.round(this.repairSend * 100) / 100 });
            this.repairSend = 0;
          }
        } else this.world.repair(this.myId, st.id, dt);
      }
    }

    // 3) shooting
    if (this.mode === "weapon" && this.fireHeld && !this.holstered.right && !hover && !this.settingsHover && p.alive && this.fireCd <= 0 && this.overheatT <= 0) {
      const rate = this.scatter ? SCATTER.rate : BLASTER.rate;
      this.fireCd = 1 / (this.overcharge > 0 ? rate * OVERCHARGE.rateMult : rate);
      this.shoot(origin, dir);
    }

    const grabName = this.grabTarget ? STRUCTURES[this.grabTarget.kind].name : "";
    this.prompt = !p.alive
      ? null
      : this.grenadeArmed
        ? this.grenadeHeld ? "SWING AND LET GO OF THE TRIGGER" : "GRENADE ARMED — HOLD LEFT TRIGGER, SWING, RELEASE"
      : hover
        ? null
        : p.carrying
          ? `${this.inVR ? "[TRIGGER]" : "[CLICK]"} SET DOWN THE ${STRUCTURES[p.carrying.kind].name}`
        : this.repairTarget
          ? `[TRIGGER] REPAIR ${STRUCTURES[this.repairTarget.kind].name} — ${Math.round((this.repairTarget.hp / this.repairTarget.maxHp) * 100)}%`
        : this.grabTarget
          ? this.inVR ? `[GRIP] MOVE ${grabName}` : `[E] MOVE ${grabName}`
        : this.grabBlocked
          ? "HOLSTER IT (GRIP AT YOUR HIP) TO FREE THAT HAND"
        : this.mode !== "weapon"
          ? `${this.inVR ? "[TRIGGER]" : "[CLICK]"} PLACE ${STRUCTURES[this.mode].name} ×${this.me.inventory[this.mode]} · ${this.inVR ? "R-STICK ↕ ROTATE · [B]" : "[X]"} CANCEL`
          : nearShop
            ? this.inVR ? "POINT AT THE TERMINAL + TRIGGER TO BUY" : "AIM AT THE TERMINAL AND CLICK — OR PRESS 1-4"
            : null;
    if (this.inVR) this.vr.hud.setPrompt(this.prompt);
  }

  private toggleScatter() {
    this.scatter = !this.scatter;
    this.audio.play("place", undefined, 0.4);
    if (this.inVR) this.pulse("right", 0.4, 40);
    this.toast(this.scatter ? "SCATTER MODE — CLOSE RANGE SPREAD" : "BOLT MODE", 1.4);
    this.pushHud();
  }

  private shoot(origin: THREE.Vector3, dir: THREE.Vector3) {
    if (this.scatter) {
      // a cone of pellets: brutal up close, useless at range
      const muzzle = this.muzzle.getWorldPosition(new THREE.Vector3());
      const right = new THREE.Vector3().crossVectors(dir, UP).normalize();
      const up = new THREE.Vector3().crossVectors(right, dir).normalize();
      let any = false;
      for (let i = 0; i < SCATTER.pellets; i++) {
        const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * SCATTER.spread;
        const d = dir.clone().addScaledVector(right, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r).normalize();
        const hit = this.world.raycastEnemy(origin, d, SCATTER.range);
        const end = d.clone().multiplyScalar(hit ? hit.dist : SCATTER.range).add(origin);
        this.fx.tracer(muzzle, end, "player");
        if (hit) {
          this.hitEnemy(hit.e, SCATTER.damage, d.clone().setY(0).multiplyScalar(0.6));
          any = true;
        }
        if (i === 0) this.shareShot(muzzle, end);
      }
      this.audio.play("explode", undefined, 0.35);
      if (any) this.audio.play("hit", undefined, 0.8);
      this.addHeat(SCATTER.heat);
      if (this.inVR) this.pulse("right", 0.7, 60);
      return;
    }
    const hit = this.world.raycastEnemy(origin, dir, BLASTER.range);
    const muzzle = this.muzzle.getWorldPosition(new THREE.Vector3());
    const end = new THREE.Vector3().copy(dir).multiplyScalar(hit ? hit.dist : BLASTER.range).add(origin);
    if (!hit) {
      // stop the bolt on the floor if it gets there first
      if (dir.y < -0.01) {
        const t = -origin.y / dir.y;
        if (t < BLASTER.range) end.copy(dir).multiplyScalar(t).add(origin);
      }
    }
    this.fx.tracer(muzzle, end, "player");
    if (!this.inVR) {
      this.flash.position.copy(muzzle);
      this.flash.intensity = 7;
    }
    this.shareShot(muzzle, end);
    this.audio.play("blaster", undefined, 0.6);
    if (hit) {
      this.hitEnemy(hit.e, BLASTER.damage);
      this.audio.play("hit", end, 0.7);
    }
    this.addHeat(BLASTER.heatPerShot);
    if (this.inVR) this.pulse("right", 0.25, 25);
    else this.blaster.position.z = -0.36; // recoil kick
  }

  private addHeat(h: number) {
    if (this.overcharge > 0) return; // overcharged: no heat at all
    this.heat += h;
    if (this.heat >= 1) {
      this.heat = 1;
      this.overheatT = BLASTER.overheatLock;
      this.audio.play("overheat", undefined, 0.8);
      this.toast("BLASTER OVERHEATED", 1.4);
    }
  }

  private meleeFlat() {
    if (this.state !== "playing" || this.meleeCd > 0 || !this.me.alive) return;
    this.meleeCd = BATON.cooldown;
    this.swingT = 1;
    const p = this.me.pos;
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    let any = false;
    for (const e of this.world.enemies) {
      if (!e.alive) continue;
      const dx = e.pos.x - p.x, dz = e.pos.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > BATON.reach + e.def.radius || (e.def.air && e.pos.y > 2.6)) continue;
      if (d > 0.3 && (dx * fx + dz * fz) / d < 0.45) continue;
      this.hitEnemy(e, BATON.damage, new THREE.Vector3(fx, 0, fz).multiplyScalar(BATON.knockback * 2));
      this.fx.burst(new THREE.Vector3(e.pos.x, hitSphere(e).y, e.pos.z), 10, 0x80c0ff, 4, 0.3);
      any = true;
    }
    this.audio.play(any ? "melee" : "whoosh", undefined, 0.8);
  }

  /* --------------------------- comfort settings --------------------------- */

  private changeSetting(a: SettingsAction) {
    if (a.t === "tutorial") {
      this.tutStep = 0;
      this.tutT = 0;
      this.audio.play("buy", undefined, 0.5);
      return;
    }
    const before = this.settings.leftHanded;
    this.settings = applyAction(this.settings, a);
    saveSettings(this.settings);
    this.audio.play("place", undefined, 0.4);
    if (this.settings.leftHanded !== before && this.inVR) {
      this.handR.removeFromParent();
      this.handL.removeFromParent();
      this.pointer.removeFromParent();
      this.mountVR();
      this.toast(this.settings.leftHanded ? "LEFT-HANDED: BLASTER IN YOUR LEFT HAND" : "RIGHT-HANDED", 2);
    }
  }

  /** first run in the headset: one hint at a time, each cleared by doing it */
  private updateTutorial(dt: number) {
    if (this.tutStep < 0 || !this.inVR || this.state !== "playing") return;
    const w = this.world, p = this.me;
    const steps: { lines: string[]; done: () => boolean }[] = [
      { lines: ["TUTORIAL 1/6", "WALK TO THE YELLOW TERMINAL", "LEFT STICK TO MOVE"], done: () => this.nearShop },
      { lines: ["TUTORIAL 2/6", "POINT AT TURRET ON THE SCREEN", "PULL THE RIGHT TRIGGER TO BUY"], done: () => Object.values(p.inventory).some((n) => n > 0) || w.structures.length > 0 },
      { lines: ["TUTORIAL 3/6", "POINT AT THE FLOOR", "TRIGGER TO PLACE IT · R-STICK ↕ ROTATES"], done: () => w.structures.length > 0 },
      { lines: ["TUTORIAL 4/6", "PRESS X TO START THE WAVE"], done: () => w.phase === "wave" },
      { lines: ["TUTORIAL 5/6", "RIGHT TRIGGER FIRES", "SWING YOUR LEFT HAND TO SMASH"], done: () => w.kills >= 3 },
      { lines: ["TUTORIAL 6/6", "GREEN BOLTS: DUCK OR STEP ASIDE", "Y = GRENADE · LEFT GRIP = SHIELD", "COMFORT SETTINGS: NEXT TO THE TERMINAL"], done: () => this.tutT > 9 },
    ];
    const st = steps[this.tutStep];
    if (!st) return;
    this.tutT += dt;
    this.tutShow -= dt;
    if (this.tutShow <= 0) {
      this.tutShow = 1.5;
      this.vr.hud.show(st.lines, 2);
    }
    if (st.done()) {
      this.tutStep++;
      this.tutT = 0;
      this.tutShow = 0;
      this.audio.play("buy", undefined, 0.5);
      this.pulse("both", 0.3, 40);
      if (this.tutStep >= steps.length) {
        this.tutStep = -1;
        markTutorialDone();
        this.vr.hud.show(["TUTORIAL DONE", "HOLD THE LINE"], 3);
      }
    }
  }

  /**
   * Quest frame budget is ~13.9 ms (72 Hz). If frames keep running long,
   * shed the prettiest, least useful things first.
   */
  /** a few seconds into the session: eyes under 1.3 m → you're probably seated */
  private checkSeated(dt: number) {
    if (this.seatedCheck < 0 || !this.inVR) return;
    this.seatedCheck -= dt;
    if (this.seatedCheck > 0) return;
    this.seatedCheck = -1;
    if (!this.settings.seated && this.camera.position.y < 1.3) {
      this.vr.hud.show(["PLAYING SEATED?", "TURN ON SEATED MODE ON THE SCREEN", "NEXT TO THE YELLOW TERMINAL"], 7);
    }
  }

  private updateQuality(dt: number) {
    if (!this.inVR || this.quality >= 3) return;
    this.frameAcc += dt;
    this.frameN++;
    if (this.frameAcc < 3) return;
    const avg = this.frameAcc / this.frameN;
    this.frameAcc = 0;
    this.frameN = 0;
    if (avg < 1 / 62) return;
    this.quality++;
    const hide = (name: string) => this.scene.traverse((o) => { if (o.name === name) o.visible = false; });
    if (this.quality === 1) {
      hide("embers");
      hide("beam");
      this.projectiles.trailEvery = 0.1;
    } else if (this.quality === 2) {
      hide("puddles");
      this.halos.visible = false;
    } else {
      this.projectiles.trailEvery = 0.2;
      this.arena.coreLight.distance = 14;
    }
  }

  /* ------------------------------ grabbing ------------------------------ */

  /**
   * VR: grip with a hand at its hip holster puts the tool away / takes it
   * out; grip with a FREE hand on a defense's handle picks the defense up.
   */
  private updateGrab(rightDown: boolean, leftDown: boolean) {
    this.grabTarget = null;
    this.grabBlocked = false;
    const p = this.me;
    if (!p.alive) return;
    for (const side of ["right", "left"] as const) {
      const grip = this.grip(side);
      if (!grip) continue;
      const hand = grip.getWorldPosition(new THREE.Vector3());
      const holster = side === "right" ? this.holsterR : this.holsterL;
      const nearHolster = hand.distanceTo(holster.getWorldPosition(this.vA)) < HOLSTER_REACH;
      const free = this.holstered[side];
      let target: Structure | null = null;
      let best = GRAB_REACH;
      for (const st of this.world.structures) {
        if (!st.alive) continue;
        const d = handlePos(st, this.vA).distanceTo(hand);
        if (d < best) {
          best = d;
          target = st;
        }
      }
      if (target && !free) this.grabBlocked = true;
      const canGrab = target !== null && free && !p.carrying;
      if (canGrab && !this.grabTarget) this.grabTarget = target;
      const down = side === "right" ? rightDown : leftDown;
      if (!down) continue;
      if (nearHolster) this.setHolster(side, !this.holstered[side]);
      else if (canGrab) this.pickUp(target!);
    }
  }

  /** desktop: look at a defense's handle from behind it, within reach */
  private updateGrabFlat(eye: THREE.Vector3, dir: THREE.Vector3) {
    this.grabTarget = null;
    this.grabBlocked = false;
    const p = this.me;
    if (!p.alive || p.carrying) return;
    let bestDot = 0.9;
    for (const st of this.world.structures) {
      if (!st.alive || !isBehind(st, p.pos.x, p.pos.z)) continue;
      const h = handlePos(st, this.vB);
      const d = h.distanceTo(eye);
      if (d > 2.7) continue;
      const dot = h.sub(eye).divideScalar(d).dot(dir);
      if (dot > bestDot) {
        bestDot = dot;
        this.grabTarget = st;
      }
    }
  }

  private pickUp(st: Structure) {
    if (this.me.carrying) {
      this.toast("YOU'RE ALREADY CARRYING SOMETHING");
      return;
    }
    if (this.isGuest) this.net!.send({ t: "pickup", id: st.id });
    else if (this.world.pickUp(this.myId, st.id)) this.picked(st.kind);
  }

  private picked(kind: StructureKind) {
    this.audio.play("whoosh", undefined, 0.7);
    if (this.inVR) this.pulse("both", 0.4, 60);
    this.mode = kind;
    this.toast(`MOVING THE ${STRUCTURES[kind].name} — SET IT DOWN ANYWHERE`, 2.5);
    this.pushHud();
  }

  /* ------------------------------ building ------------------------------ */

  private get nearShop() {
    const p = this.me.pos;
    return Math.hypot(p.x - SHOP_POS.x, p.z - SHOP_POS.z) < SHOP_RADIUS + 0.6;
  }

  private doShop(a: ShopAction) {
    if (this.state !== "playing") return;
    if (a.t === "wave") {
      if (this.isGuest) this.net!.send({ t: "wave" });
      else if (this.world.phase === "ready" || this.world.phase === "build") this.world.startWaves();
      return;
    }
    if (!this.nearShop) {
      this.toast("GO TO THE YELLOW TERMINAL TO BUY");
      return;
    }
    if (a.t === "grenades") {
      if (this.me.scrap < GRENADE.cost) {
        this.audio.play("deny");
        this.toast(`GRENADES COST ${GRENADE.cost}`);
        return;
      }
      if (this.isGuest) {
        this.net!.send({ t: "buyg" });
        this.me.grenades += GRENADE.pack; // optimistic; the snapshot settles it
        this.me.scrap -= GRENADE.cost;
      } else this.world.buyGrenades(this.myId);
      this.audio.play("buy");
      this.toast(`+${GRENADE.pack} GRENADES — Y TO ARM, LEFT TRIGGER: HOLD, SWING, RELEASE`, 3.5);
      return;
    }
    if (this.me.scrap < STRUCTURES[a.kind].cost) {
      this.bought(a.kind, false);
      return;
    }
    if (this.isGuest) this.net!.send({ t: "buy", kind: a.kind }); // the host owns wallets
    else this.bought(a.kind, this.world.buy(this.myId, a.kind));
  }

  /** feedback once a purchase is settled (locally, or by the host's answer) */
  private bought(kind: StructureKind, ok: boolean) {
    if (!ok) {
      this.audio.play("deny");
      this.toast(`NOT ENOUGH SCRAP — ${STRUCTURES[kind].name} COSTS ${STRUCTURES[kind].cost}`);
      return;
    }
    this.audio.play("buy");
    if (this.inVR) this.pulse("right", 0.4, 40);
    this.setMode(kind);
  }

  /** defenses face the way you're pointing: away from you, toward where you placed it */
  private placeYaw(gx: number, gz: number) {
    const p = this.me.pos;
    const dx = cellX(gx) - p.x, dz = cellZ(gz) - p.z;
    // snap to 45° so lines and arcs are easy to read
    const yaw = Math.atan2(dx, dz) + this.placeTurn;
    return Math.round(yaw / (Math.PI / 4)) * (Math.PI / 4);
  }

  private placeAt(gx: number, gz: number, ok: boolean) {
    const kind = this.mode;
    if (kind === "weapon") return;
    const moving = this.me.carrying?.kind === kind;
    if (!ok || (!moving && this.me.inventory[kind] <= 0)) {
      this.audio.play("deny");
      return;
    }
    if (this.isGuest) {
      // optimistic: show it now, the host's snapshot makes it real (or not)
      this.net!.send({ t: "place", kind, gx, gz, yaw: this.placeYaw(gx, gz) });
      if (moving) this.me.carrying = null;
      else this.me.inventory[kind]--;
      this.placed(kind, new THREE.Vector3(cellX(gx), 0, cellZ(gz)));
      return;
    }
    const s = this.world.place(this.myId, kind, gx, gz, this.placeYaw(gx, gz));
    if (s) this.placed(kind, s.pos);
  }

  private placed(kind: StructureKind, at: THREE.Vector3) {
    this.audio.play("place", at);
    this.fx.burst(at.clone().setY(0.3), 12, 0xe8c040, 3, 0.4);
    if (this.inVR) this.pulse("right", 0.5, 40);
    if (this.me.inventory[kind] <= 0) this.cycleMode(true);
  }

  /** my blaster/baton hit a robot (guests tell the host; it owns the robot) */
  private hitEnemy(e: Enemy, amount: number, knock?: THREE.Vector3) {
    // a warden's shield eats shots from the front — checked here so guests feel it too
    if (this.world.wardenBlocks(e, this.me.pos)) {
      amount *= WARDEN.frontMult;
      knock = undefined;
      const at = new THREE.Vector3(e.pos.x + Math.sin(e.yaw) * 0.7, 1.3, e.pos.z + Math.cos(e.yaw) * 0.7);
      this.fx.burst(at, 8, 0xffa040, 4, 0.25);
      this.audio.play("melee", at, 0.5);
      if (this.inVR) this.pulse("right", 0.25, 30);
      if (!this.shieldTipShown) {
        this.shieldTipShown = true;
        this.toast("SHIELDED — FLANK IT, ZAP IT WITH TESLA OR BLOW IT UP", 3);
      }
    }
    this.cb.onHitMarker?.(e.hp - amount <= 0 ? "kill" : "hit");
    if (this.isGuest) {
      e.flash = 1;
      this.net!.send({ t: "dmg", id: e.id, a: Math.round(amount), kx: knock ? Math.round(knock.x * 10) / 10 : 0, kz: knock ? Math.round(knock.z * 10) / 10 : 0 });
    } else {
      this.world.damageEnemy(e, amount, knock);
    }
  }

  private setMode(m: Mode) {
    if (this.me.carrying && m !== this.me.carrying.kind) {
      this.toast(`SET THE ${STRUCTURES[this.me.carrying.kind].name} DOWN FIRST`, 1.8);
      return;
    }
    this.mode = m;
    this.pushHud();
  }

  /** weapon → each owned defense → weapon */
  private cycleMode(fromEmpty = false) {
    if (this.me.carrying) {
      this.setMode("weapon"); // explains why not
      return;
    }
    const owned = SHOP_ORDER.filter((k) => this.me.inventory[k] > 0);
    if (owned.length === 0) {
      this.setMode("weapon");
      if (!fromEmpty) this.toast("NOTHING TO BUILD — BUY AT THE YELLOW TERMINAL");
      return;
    }
    if (this.mode === "weapon") return this.setMode(owned[0]);
    const i = owned.indexOf(this.mode);
    this.setMode(i >= 0 && i + 1 < owned.length ? owned[i + 1] : fromEmpty && owned.length ? owned[0] : "weapon");
  }

  /* ------------------------------ world events ------------------------------ */

  private consumeEvents() {
    const w = this.world;
    const host = this.net && !this.isGuest;
    for (const ev of w.events) {
      if (host) {
        const enc = encodeEvent(ev);
        if (enc) this.outEvents.push(enc);
      }
      this.handleEvent(ev, -1);
    }
    w.events.length = 0;
  }

  private nameOf(id: number) {
    return this.net?.nameOf(id) ?? "";
  }

  /** present one world event here (local world, or decoded from the host) */
  private handleEvent(ev: WorldEvent, by: number) {
    switch (ev.t) {
      case "tracer":
        if (ev.kind === "player" && by === this.myId) break; // drew my own already
        this.fx.tracer(ev.from, ev.to, ev.kind);
        this.audio.play(ev.kind === "drone" ? "drone" : ev.kind === "player" ? "blaster" : "turret", ev.from, 0.5);
        break;
      case "rail":
        this.fx.beam(ev.from, ev.to, 0x80c0ff, 0.22, 0.35);
        this.fx.beam(ev.from, ev.to, 0xffffff, 0.06, 0.25);
        this.fx.burst(ev.from, 12, 0x80c0ff, 4, 0.4);
        this.audio.play("zap", ev.from, 1);
        this.audio.play("bigExplode", ev.from, 0.25);
        break;
      case "overcharge":
        if (ev.id !== this.myId) break;
        this.overcharge = OVERCHARGE.duration;
        this.heat = 0;
        this.overheatT = 0;
        this.audio.play("waveClear", undefined, 0.7);
        this.toast("OVERCHARGED — RAPID FIRE, NO HEAT", 2.5);
        if (this.inVR) this.pulse("both", 0.6, 150);
        break;
      case "blocked":
        this.fx.burst(ev.at, 5, 0xffa040, 3, 0.2);
        break;
      case "stolen":
        if (ev.id === this.myId) {
          this.toast(`A SPROCKET STOLE ${ev.amount} SCRAP — KILL IT BEFORE IT REACHES A GATE!`, 3.5);
          this.audio.play("coreHit", undefined, 0.6);
          if (this.inVR) this.pulse("both", 0.7, 120);
        } else this.toast(`SPROCKET ROBBED ${this.nameOf(ev.id)} — STOP IT!`, 2.5);
        break;
      case "recovered":
        if (ev.id === this.myId) {
          this.toast(`+${ev.amount} SCRAP RECOVERED`, 2);
          this.audio.play("waveClear", undefined, 0.4);
        } else this.toast(`${this.nameOf(ev.id)}'S ${ev.amount} SCRAP RECOVERED`, 2);
        break;
      case "stomp": {
        // a ring of dust racing outward + a ground shake you feel in both hands
        for (let i = 0; i < 24; i++) {
          const a = (i / 24) * Math.PI * 2;
          this.fx.burst(new THREE.Vector3(ev.at.x + Math.sin(a) * 2, 0.2, ev.at.z + Math.cos(a) * 2), 2, 0x8a8478, 7, 0.7, 0.14);
        }
        this.fx.explode(ev.at, 1.2);
        this.audio.play("bigExplode", ev.at, 1);
        const d = ev.at.distanceTo(this.me.pos);
        if (this.inVR && d < 20) this.pulse("both", 1 - d / 20, 300);
        break;
      }
      case "parry":
        if (ev.id !== this.myId) break;
        this.audio.play("melee", undefined, 0.9);
        this.pulse("left", 1, 90);
        break;
      case "podLand": {
        this.fx.explode(ev.at, 1.6);
        this.audio.play("bigExplode", ev.at, 0.9);
        const d = ev.at.distanceTo(this.me.pos);
        if (this.inVR && d < 12) this.pulse("both", 0.8 * (1 - d / 12), 200);
        break;
      }
      case "hit":
        this.fx.burst(ev.at, 6, 0x60ff80, 3, 0.3);
        break;
      case "zap":
        this.fx.zap(ev.points);
        this.audio.play("zap", ev.points[0], 0.8);
        break;
      case "explode": {
        this.fx.explode(ev.at, ev.size);
        const d = ev.at.distanceTo(this.me.pos);
        if (d < 12) this.shake = Math.min(1, this.shake + (ev.size * 0.6 + 0.2) * (1 - d / 12));
      }
        this.audio.play(ev.size > 2 ? "bigExplode" : "explode", ev.at, 0.9);
        break;
      case "coreHit":
        this.audio.play("coreHit", undefined, 0.5);
        break;
      case "shieldHit":
        this.structures.shieldHit(ev.at);
        this.fx.burst(ev.at, 3, 0x60ffb0, 2, 0.3);
        break;
      case "structureLost":
        this.toast(`${STRUCTURES[ev.s.kind].name} DESTROYED`, 2);
        break;
      case "playerHit":
        if (ev.id !== this.myId) break;
        this.hurtFlash = 1;
        this.shake = Math.min(1, this.shake + 0.35);
        if (ev.sx !== undefined && ev.sz !== undefined) {
          // which side did it come from? buzz that hand, pan the sound there
          const src = new THREE.Vector3(ev.sx, 1.2, ev.sz);
          this.audio.play("hurt", src, 1.2);
          if (this.inVR) {
            const dx = ev.sx - this.me.pos.x, dz = ev.sz - this.me.pos.z;
            const side = dx * Math.cos(this.yaw) - dz * Math.sin(this.yaw);
            const d = Math.hypot(dx, dz);
            if (d < 0.3 || Math.abs(side) < d * 0.35) this.pulse("both", 0.7, 130);
            else this.pulse(side > 0 ? "right" : "left", 0.9, 160);
          }
        } else {
          this.audio.play("hurt", undefined, 0.7);
          if (this.inVR) this.pulse("both", 0.6, 120);
        }
        break;
      case "playerDown":
        if (ev.id !== this.myId) {
          this.toast(`${this.nameOf(ev.id)} IS DOWN`, 2.5);
          break;
        }
        this.audio.play("down");
        this.toast("YOU'RE DOWN — REBOOTING AT THE CORE…", 4);
        this.fireHeld = false;
        break;
      case "playerUp":
        if (ev.id !== this.myId) break;
        // the host's world moved my record; on a guest my position is mine to move
        if (this.isGuest) this.me.pos.copy(RESPAWN_POS);
        this.vrRecenter = 2;
        this.toast("BACK ONLINE", 1.5);
        break;
      case "waveStart": {
        this.audio.play("waveStart");
        const has = (k: string) => WAVES[ev.wave - 1]?.some((g) => g.kind === k);
        const sub = ev.wave === WAVES.length ? "THE TITAN IS COMING"
          : has("colossus") ? "SIEGE WALKER — MOVE OUT OF THE ORANGE RINGS"
          : has("warden") ? "RIOT SHIELDS — HIT THEM FROM THE SIDE"
          : has("reaper") ? "REAPERS — THEY DON'T STAY DOWN"
          : has("sprocket") ? "THIEVES — GUARD YOUR SCRAP"
          : "MACHINES INBOUND";
        this.cb.onBanner?.(
          ev.wave === WAVES.length ? "FINAL WAVE" : `WAVE ${ev.wave}`,
          sub,
          "alert",
        );
        // desktop gets the big banner; the headset gets it on the message strip
        if (this.inVR) this.vr.hud.show([`WAVE ${ev.wave}/${WAVES.length}`, sub], 4);
        break;
      }
      case "waveClear":
        this.audio.play("waveClear");
        if (ev.wave < WAVES.length) this.cb.onBanner?.(`WAVE ${ev.wave} CLEARED`, `+${ev.bonus} SCRAP`, "good");
        if (ev.wave < WAVES.length) {
          if (this.inVR) {
            const next = this.world.nextWaveSummary();
            this.vr.hud.show([`WAVE ${ev.wave} CLEARED · +${ev.bonus} SCRAP`, ...(next ? ["NEXT:", ...wrap(next, 34)] : [])].slice(0, 6), 8);
          }
          else this.cb.onToast(`${BUILD_TIME}s TO BUILD — [N] TO START EARLY`);
        }
        break;
      case "won":
        this.finish("won");
        break;
      case "lost":
        this.finish("lost");
        break;
    }
  }

  /* ------------------------------ online ------------------------------ */

  private onNet(m: TDMsg, from: number) {
    if (this.disposed) return;
    const w = this.world;
    if (this.isGuest) {
      if (m.t === "snap") {
        this.replica!.apply(w, m.s, this.myId);
        for (const a of m.s.ev) {
          const d = decodeEvent(a);
          if (d) this.handleEvent(d.ev, d.by);
        }
      } else if (m.t === "res") {
        if (m.what === "buy") {
          if (m.ok) {
            // optimistic until the next snapshot confirms the wallet
            this.me.inventory[m.kind]++;
            this.me.scrap -= STRUCTURES[m.kind].cost;
          }
          this.bought(m.kind, m.ok);
        } else if (m.what === "pickup") {
          if (m.ok) {
            this.me.carrying = { kind: m.kind, hp: 0, maxHp: 0 }; // snapshot fills in the rest
            this.picked(m.kind);
          } else this.toast("SOMEONE GOT THERE FIRST");
        } else if (!m.ok) {
          this.audio.play("deny");
          this.toast("COULDN'T BUILD THERE");
        }
      }
      return;
    }
    // ---- host
    switch (m.t) {
      case "p": {
        const p = w.player(from);
        p.pos.set(m.p.x, 0, m.p.z);
        p.present = m.p.st === "playing" || m.p.st === "paused";
        p.headY = m.p.hy || 1.7;
        p.shield = m.p.sh ? new THREE.Vector3(m.p.sh[0], m.p.sh[1], m.p.sh[2]) : null;
        this.poses.set(from, { ...m.p, id: from });
        break;
      }
      case "buy": {
        const p = w.player(from);
        const near = Math.hypot(p.pos.x - SHOP_POS.x, p.pos.z - SHOP_POS.z) < SHOP_RADIUS + 1.5;
        this.net!.sendTo(from, { t: "res", what: "buy", kind: m.kind, ok: near && w.buy(from, m.kind) });
        break;
      }
      case "place": {
        const s = w.place(from, m.kind, m.gx, m.gz, m.yaw);
        if (!s) this.net!.sendTo(from, { t: "res", what: "place", kind: m.kind, ok: false });
        else this.audio.play("place", s.pos);
        break;
      }
      case "wave":
        if (w.phase === "ready" || w.phase === "build") w.startWaves();
        break;
      case "throw":
        w.throwGrenade(from, new THREE.Vector3(m.p[0], m.p[1], m.p[2]), new THREE.Vector3(m.v[0], m.v[1], m.v[2]));
        break;
      case "buyg":
        w.buyGrenades(from);
        break;
      case "repair":
        w.repair(from, m.id, m.dt);
        break;
      case "pickup": {
        const st = w.structures.find((x) => x.id === m.id && x.alive);
        if (st) this.net!.sendTo(from, { t: "res", what: "pickup", kind: st.kind, ok: w.pickUp(from, m.id) });
        break;
      }
      case "dmg": {
        const e = w.enemyById(m.id);
        if (e?.alive) {
          const knock = m.kx || m.kz ? new THREE.Vector3(m.kx, 0, m.kz) : undefined;
          w.damageEnemy(e, Math.min(120, Math.max(0, m.a)), knock);
        }
        break;
      }
      case "shot": {
        const from3 = new THREE.Vector3(m.f[0], m.f[1], m.f[2]);
        const to3 = new THREE.Vector3(m.to[0], m.to[1], m.to[2]);
        this.handleEvent({ t: "tracer", from: from3, to: to3, kind: "player" }, from);
        const enc = encodeEvent({ t: "tracer", from: from3, to: to3, kind: "player" }, from);
        if (enc) this.outEvents.push(enc);
        break;
      }
      case "left":
        w.removePlayer(m.id);
        this.poses.delete(m.id);
        this.toast(`${this.nameOf(m.id)} LEFT`, 2.5);
        break;
    }
  }

  /** everyone else sees my bolts too */
  private shareShot(from: THREE.Vector3, to: THREE.Vector3) {
    if (!this.net) return;
    const f = [r1(from.x), r1(from.y), r1(from.z)], t = [r1(to.x), r1(to.y), r1(to.z)];
    if (this.isGuest) this.net.send({ t: "shot", f, to: t });
    else {
      const enc = encodeEvent({ t: "tracer", from, to, kind: "player" }, this.myId);
      if (enc) this.outEvents.push(enc);
    }
  }

  private myPose(): TDPlayerSnap {
    const p = this.me;
    const head = this.camera.getWorldPosition(this.vB);
    this.blaster.getWorldDirection(this.vDir); // +z of the blaster = backwards
    return {
      id: this.myId,
      x: r2(p.pos.x),
      z: r2(p.pos.z),
      hy: r2(this.inVR ? head.y : 1.7),
      yaw: r2(this.yaw),
      pitch: r2(this.pitch),
      ty: r2(Math.atan2(this.vDir.x, this.vDir.z)),
      tp: r2(Math.asin(Math.max(-1, Math.min(1, -this.vDir.y)))),
      st: this.state,
      vr: this.inVR ? 1 : 0,
      sh: p.shield ? [r2(p.shield.x), r2(p.shield.y), r2(p.shield.z)] : null,
    };
  }

  private netTick(dt: number) {
    const net = this.net;
    if (!net || net.closed) return;
    this.netTimer -= dt;
    if (this.netTimer > 0) return;
    this.netTimer = 1 / NET_HZ;
    const mine = this.myPose();
    if (this.isGuest) {
      net.send({ t: "p", p: mine });
    } else {
      this.poses.set(this.myId, mine);
      net.send({ t: "snap", s: encodeSnap(this.world, this.poses, this.outEvents) });
      this.outEvents = [];
    }
  }

  /** teammates as avatars (reusing the Backrooms survivor model) */
  private updateAvatars(dt: number) {
    if (!this.net) return;
    const poses = this.isGuest ? this.replica!.poses : this.poses;
    for (const [id, pose] of poses) {
      if (id === this.myId) continue;
      const pl = this.world.players.get(id);
      if (!pl) continue;
      let av = this.avatars.get(id);
      if (!av) {
        if (this.avatars.size >= MAX_PLAYERS - 1) continue;
        av = new RemoteAvatar(this.nameOf(id), this.net.colorOf(id), this.dummySpot);
        this.avatars.set(id, av);
        this.scene.add(av.root);
      }
      av.apply({
        id, x: pl.pos.x, z: pl.pos.z, y: 0, fl: 0, hy: pose.hy, yaw: pose.yaw, pitch: pose.pitch,
        ty: pose.ty, tp: pose.tp, v: 0, f: 0, s: 0, r: 0, vr: pose.vr,
        // down players vanish until they reboot
        st: pl.alive ? pose.st : "dead",
      });
      av.update(dt, 0);
    }
    for (const [id, av] of this.avatars) {
      if (!poses.has(id) || !this.world.players.has(id)) {
        av.dispose();
        this.avatars.delete(id);
      }
    }
  }

  /** the scoreboard: you first, then teammates by join order */
  private teamList(): TeamEntry[] | null {
    const net = this.net;
    if (!net) return null;
    const out: TeamEntry[] = [];
    for (const p of this.world.players.values()) {
      const bag = SHOP_ORDER.filter((k) => p.inventory[k] > 0).map((k) => `${STRUCTURES[k].name}×${p.inventory[k]}`);
      out.push({
        id: p.id,
        name: net.nameOf(p.id),
        color: `#${net.colorOf(p.id).toString(16).padStart(6, "0")}`,
        scrap: Math.floor(p.scrap),
        alive: p.alive,
        you: p.id === this.myId,
        carrying: p.carrying ? `MOVING ${STRUCTURES[p.carrying.kind].name}` : bag.length ? bag.join(" ") : null,
      });
    }
    out.sort((a, b) => (a.you === b.you ? a.id - b.id : a.you ? -1 : 1));
    return out;
  }

  /** host/solo knows the wave table; guests compute it from the replicated wave number */
  private nextWaveText() {
    return this.world.nextWaveSummary();
  }

  private netStatus(): string | null {
    const net = this.net;
    if (!net) return null;
    if (net.closed) return "OFFLINE";
    let down = 0;
    for (const p of this.world.players.values()) if (!p.alive) down++;
    const parts = [`ROOM ${net.code}`, `${this.world.players.size} SURVIVOR${this.world.players.size === 1 ? "" : "S"}`];
    if (down) parts.push(`${down} DOWN`);
    return parts.join(" · ");
  }

  private finish(s: "won" | "lost") {
    this.audio.play(s === "won" ? "win" : "lose");
    this.setState(s);
    this.cb.onStats({
      wave: this.world.wave,
      kills: this.world.kills,
      seconds: Math.floor(this.elapsed - this.startedAt),
      scrap: this.world.scrapEarned,
    });
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    if (this.inVR) {
      this.vr.hud.show([s === "won" ? "THE CORE HOLDS" : "THE CORE IS LOST"], 3);
      this.vrExitTimer = 3.5;
    }
  }

  /* ------------------------------ presentation ------------------------------ */

  private present(dt: number) {
    const w = this.world;
    const camPos = this.camera.getWorldPosition(this.vB);
    this.robots.update(w.enemies, this.elapsed);
    this.robotFx(dt);
    this.projectiles.update(w.projectiles, w.pods, dt, this.elapsed);
    // incoming bolts: a whoosh from their direction as they pass within 3 m of your head
    for (const pr of w.projectiles) {
      if (pr.kind !== "bolt" || pr.reflected || this.whizzed.has(pr.id)) continue;
      if (pr.pos.distanceTo(camPos) < 3) {
        this.whizzed.add(pr.id);
        this.audio.play("whoosh", pr.pos, 1.6);
      }
    }
    if (this.whizzed.size > 200) this.whizzed.clear();
    // overcharge cells: spinning, bobbing, impossible to miss
    let nc = 0;
    for (const c of w.cells) {
      if (nc >= 32) break;
      this.qA.setFromAxisAngle(UP, this.elapsed * 3 + c.id);
      this.vA.set(c.pos.x, 0.45 + Math.sin(this.elapsed * 3 + c.id) * 0.1, c.pos.z);
      this.cellMat.compose(this.vA, this.qA, this.vDir.set(1, 1.4, 1));
      this.cellMesh.setMatrixAt(nc++, this.cellMat);
    }
    this.cellMesh.count = nc;
    this.cellMesh.instanceMatrix.needsUpdate = true;
    if (this.overcharge > 0) {
      this.overcharge = Math.max(0, this.overcharge - dt);
      this.blasterCoil.emissive.setRGB(0.5, 1, 0.9);
    }
    if (this.inVR) this.me.headY = camPos.y;
    this.updateAvatars(dt);
    this.structures.highlight(this.state === "playing" ? this.grabTarget?.id ?? null : null, this.elapsed);
    this.structures.sync(w.structures, dt, camPos, this.elapsed);
    this.fx.update(dt);

    // core: spin, pulse, and bleed from cyan to red as it is hurt
    const f = w.coreHp / CORE_HP;
    this.arena.coreRings.forEach((r, i) => {
      r.rotation.x = this.elapsed * (0.6 + i * 0.4);
      r.rotation.y = this.elapsed * (0.9 - i * 0.3);
    });
    this.arena.coreGlow.emissive.setRGB(0.19 + (1 - f) * 0.8, 0.88 * f + 0.1, 1 * f + 0.05);
    this.arena.coreGlow.emissiveIntensity = 0.75 + Math.sin(this.elapsed * (2 + (1 - f) * 8)) * 0.2;
    this.arena.coreLight.color.copy(this.arena.coreGlow.emissive);
    this.arena.coreLight.intensity = w.phase === "lost" ? 0 : 22 + Math.sin(this.elapsed * 3) * 3;
    this.arena.beamMat.uniforms.uTime.value = this.elapsed;
    (this.arena.beamMat.uniforms.uColor.value as THREE.Color).copy(this.arena.coreGlow.emissive).multiplyScalar(w.phase === "lost" ? 0 : 1.1);
    this.arena.beacon.rotation.y = this.elapsed * 4;
    // gates strobe red while a wave is pouring through them
    const strobe = w.phase === "wave" ? 0.5 + 0.5 * Math.max(0, Math.sin(this.elapsed * 7)) : 0.35;
    this.arena.gateMat.emissiveIntensity = 0.6 + strobe * 2.2;
    for (const l of this.arena.gateLights) l.intensity = 2 + strobe * 10;
    (this.arena.beacon.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.5 + Math.max(0, Math.sin(this.elapsed * 8)) * 1.5;
    const bar = this.arena.coreBar;
    bar.scale.x = Math.max(0.001, f);
    (bar.material as THREE.MeshBasicMaterial).color.copy(this.arena.coreGlow.emissive);
    const yawToCam = Math.atan2(camPos.x, camPos.z);
    bar.rotation.y = this.arena.coreBarBg.rotation.y = yawToCam;
    (this.arena.shopZone.material as THREE.MeshBasicMaterial).opacity = this.nearShop ? 0.9 : 0.45 + Math.sin(this.elapsed * 3) * 0.1;

    this.audio.setListener(camPos, this.yaw);
    this.audio.setCoreHealth(f);
    if (this.inVR) this.vr.hud.update(dt);
  }

  /** robot life signs: a red warp flash when one arrives, sparks + smoke when badly hurt */
  private seenEnemies = new Set<number>();
  private titanStep = 0;
  private robotFx(dt: number) {
    const live = new Set<number>();
    for (const e of this.world.enemies) {
      if (!e.alive) continue;
      live.add(e.id);
      const hs = hitSphere(e);
      if (!this.seenEnemies.has(e.id)) {
        this.seenEnemies.add(e.id);
        const at = new THREE.Vector3(e.pos.x, hs.y, e.pos.z);
        this.fx.burst(at, 14, 0xff3020, 3.5, 0.5, 0.06);
        this.fx.beam(new THREE.Vector3(e.pos.x, 0, e.pos.z), new THREE.Vector3(e.pos.x, 6, e.pos.z), 0xff4030, 0.25 + e.def.radius * 0.3, 0.35);
      }
      if (e.def.kind === "titan" && !e.attacking) {
        const step = Math.floor(e.phase / Math.PI);
        if (step !== this.titanStep) {
          this.titanStep = step;
          const d = e.pos.distanceTo(this.me.pos);
          if (d < 30) this.shake = Math.min(1, this.shake + 0.45 * (1 - d / 30));
          this.fx.burst(new THREE.Vector3(e.pos.x, 0.1, e.pos.z), 10, 0x5a5650, 3, 0.8, 0.12);
        }
      }
      const f = e.hp / e.maxHp;
      if (f < 0.45 && Math.random() < dt * (f < 0.2 ? 9 : 4)) {
        const at = new THREE.Vector3(e.pos.x + (Math.random() - 0.5) * e.def.radius, hs.y + hs.r * 0.4, e.pos.z + (Math.random() - 0.5) * e.def.radius);
        this.fx.burst(at, 2, Math.random() < 0.5 ? 0xffc060 : 0x3a3c40, 1.6, 0.7, 0.05 + Math.random() * 0.05);
      }
    }
    for (const id of this.seenEnemies) if (!live.has(id)) this.seenEnemies.delete(id);
  }

  private pushHud() {
    const w = this.world, p = this.me;
    const titan = w.enemies.find((e: Enemy) => e.alive && e.def.kind === "titan");
    const hud: TDHud = {
      wave: w.wave,
      totalWaves: WAVES.length,
      phase: w.phase,
      buildTimer: Math.ceil(w.buildTimer),
      scrap: Math.floor(p.scrap),
      core: w.coreHp / CORE_HP,
      hp: p.hp / PLAYER_HP,
      alive: p.alive,
      respawn: Math.ceil(p.respawnT),
      heat: this.heat,
      overheated: this.overheatT > 0,
      mode: this.mode,
      inventory: { ...this.me.inventory },
      net: this.netStatus(),
      holstered: { ...this.holstered },
      carrying: p.carrying?.kind ?? null,
      nearShop: this.nearShop,
      enemiesLeft: w.aliveEnemies,
      boss: titan ? titan.hp / titan.maxHp : null,
      prompt: this.prompt,
      team: this.teamList(),
      nextWave: this.nextWaveText(),
    };
    this.cb.onHud(hud);
    if (this.inVR) {
      const phase = w.phase === "ready" ? "READY — [X] START" : w.phase === "build" ? `BUILD ${hud.buildTimer}s — [X] SKIP` : w.phase === "wave" ? `${hud.enemiesLeft} HOSTILES` : w.phase.toUpperCase();
      this.vr.hud.setStatus({
        lines: [
          { text: `WAVE ${Math.max(1, w.wave)}/${WAVES.length} · ${phase}`, bold: true },
          { text: `SCRAP ${Math.floor(p.scrap)} · GRENADES ${p.grenades}`, color: "#f0d070" },
          { text: `CORE ${Math.round(hud.core * 100)}% · HP ${Math.round(hud.hp * 100)}%`, color: hud.hp < 0.35 ? "#ff8080" : undefined },
          {
            text: p.carrying
              ? `MOVING ${STRUCTURES[p.carrying.kind].name}`
              : this.mode === "weapon"
                ? this.holstered.right ? "BLASTER HOLSTERED"
                  : `${this.scatter ? "SCATTER" : "BLASTER"}${this.overcharge > 0 ? ` — OVERCHARGE ${Math.ceil(this.overcharge)}s` : hud.overheated ? " — OVERHEAT" : ""}`
                : `BUILD ${STRUCTURES[this.mode].name} ×${this.me.inventory[this.mode]}`,
            color: "#a0e0ff",
          },
          ...(hud.boss !== null ? [{ text: `TITAN ${Math.round(hud.boss * 100)}%`, color: "#ff6060" }] : []),
          ...(hud.nextWave ? [{ text: `NEXT: ${hud.nextWave}`, color: "#ffb0a0" }] : []),
          // everyone's scrap on one line, in their colors' order
          ...(hud.team && hud.team.length > 1
            ? [{
                text: hud.team.filter((t) => !t.you).map((t) => `${t.name.slice(0, 6)} ${t.scrap}${t.alive ? "" : "✝"}`).join("  "),
                color: "#c8e8ff",
              }]
            : []),
        ],
        bar: hud.core,
        barColor: hud.core > 0.5 ? "#40e0ff" : hud.core > 0.25 ? "#f0c040" : "#ff4040",
      });
    }
  }

  /* ------------------------------ teardown ------------------------------ */

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    if (this.net) this.net.onGame = null;
    for (const av of this.avatars.values()) av.dispose();
    this.detach?.();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.vr.dispose();
    this.post.dispose();
    this.audio.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry?.dispose();
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          (mat as THREE.MeshStandardMaterial).map?.dispose();
          mat.dispose();
        }
      }
    });
    this.renderer.dispose();
  }
}

/* ------------------------------ view models ------------------------------ */

function buildBlaster() {
  const root = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0x2b3036, metalness: 0.75, roughness: 0.32 });
  const shell = new THREE.MeshStandardMaterial({ color: 0xd9dde2, metalness: 0.35, roughness: 0.45 });
  const trim = new THREE.MeshStandardMaterial({ color: 0xc9a227, metalness: 0.5, roughness: 0.4 });
  const coil = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x40e0ff, emissiveIntensity: 1.1 });
  const rb = (w: number, h: number, d: number, r: number) => new RoundedBoxGeometry(w, h, d, 2, r);
  // receiver: dark core with a white upper shell
  const frame = new THREE.Mesh(rb(0.058, 0.075, 0.27, 0.018), body);
  frame.position.set(0, 0.025, -0.1);
  const upper = new THREE.Mesh(rb(0.064, 0.04, 0.2, 0.016), shell);
  upper.position.set(0, 0.075, -0.13);
  // barrel with heat-sink fins and a glowing muzzle ring
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.02, 0.16, 12).rotateX(Math.PI / 2), body);
  barrel.position.set(0, 0.035, -0.3);
  root.add(frame, upper, barrel);
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.027, 0.006, 12).rotateX(Math.PI / 2), body);
    fin.position.set(0, 0.035, -0.25 - i * 0.022);
    root.add(fin);
  }
  const muzzleRing = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.005, 6, 16), coil);
  muzzleRing.position.set(0, 0.035, -0.38);
  // exposed energy cell on the side (its color shows heat)
  const cell = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.13, 12).rotateX(Math.PI / 2), coil);
  cell.position.set(0.034, 0.025, -0.08);
  const cellCage = new THREE.Mesh(rb(0.016, 0.05, 0.15, 0.006), body);
  cellCage.position.set(0.045, 0.025, -0.08);
  // holo sight
  const sightPost = new THREE.Mesh(rb(0.02, 0.03, 0.03, 0.006), body);
  sightPost.position.set(0, 0.105, -0.06);
  const sight = new THREE.Mesh(new THREE.TorusGeometry(0.016, 0.003, 6, 18), coil);
  sight.position.set(0, 0.13, -0.06);
  // grip + trigger guard
  const grip = new THREE.Mesh(rb(0.042, 0.12, 0.05, 0.014), body);
  grip.position.set(0, -0.045, 0.0);
  grip.rotation.x = 0.3;
  const guard = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.004, 6, 12, Math.PI), body);
  guard.rotation.set(0, Math.PI / 2, Math.PI);
  guard.position.set(0, -0.01, -0.05);
  const stripe = new THREE.Mesh(rb(0.066, 0.012, 0.16, 0.004), trim);
  stripe.position.set(0, 0.052, -0.12);
  root.add(muzzleRing, cell, cellCage, sightPost, sight, grip, guard, stripe);
  return { root, coil };
}

function buildBaton() {
  const root = new THREE.Group();
  const handle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.02, 0.022, 0.18, 10).rotateX(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x1b1d21, roughness: 0.8 }),
  );
  handle.position.z = 0.02;
  const shaft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.014, 0.018, 0.5, 10).rotateX(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x8a9098, metalness: 0.8, roughness: 0.3 }),
  );
  shaft.position.z = -0.32;
  const tip = new THREE.Mesh(
    new THREE.SphereGeometry(0.035, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x70b0ff, emissiveIntensity: 1.2 }),
  );
  tip.position.z = -0.6;
  root.add(handle, shaft, tip);
  return root;
}

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if ((line + " " + word).trim().length > width) {
      out.push(line.trim());
      line = word;
    } else line += " " + word;
  }
  if (line.trim()) out.push(line.trim());
  return out;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** a dark holster that hangs at the hip; `len` = how long the tool is */
function buildHolster(len: number) {
  const g = new THREE.Group();
  const leather = new THREE.MeshStandardMaterial({ color: 0x2a2018, roughness: 0.85 });
  const sheath = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.07, len), leather);
  sheath.position.z = -len / 2 + 0.03; // the tool slides in along -z
  const strap = new THREE.Mesh(
    new THREE.BoxGeometry(0.09, 0.02, 0.04),
    new THREE.MeshStandardMaterial({ color: 0xc9a227, roughness: 0.6 }),
  );
  strap.position.set(0, 0.04, -0.02);
  g.add(sheath, strap);
  return g;
}

/** a plain gloved hand for a controller with nothing in it (side: 1 right, -1 left) */
function buildHand(side: 1 | -1) {
  const g = new THREE.Group();
  const glove = new THREE.MeshStandardMaterial({ color: 0x3a3e44, roughness: 0.8 });
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.028, 0.095), glove);
  palm.position.z = 0.01;
  g.add(palm);
  for (let i = 0; i < 4; i++) {
    const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.05, 4, 8), glove);
    f.rotation.x = Math.PI / 2 + 0.45;
    f.position.set((-0.028 + i * 0.019) * side, -0.012, -0.055);
    g.add(f);
  }
  const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.011, 0.04, 4, 8), glove);
  thumb.position.set(-0.046 * side, -0.004, -0.005);
  thumb.rotation.set(Math.PI / 2, 0, 0.7 * side);
  g.add(thumb);
  return g;
}
