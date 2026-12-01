import * as THREE from "three";
import { Building, FLOOR_COUNT } from "./building";
import { CELL, type Fixture, PILLAR } from "./level";
import { Player } from "./player";
import { Entity } from "./entity";
import { GameAudio } from "./audio";
import { GameFX } from "./fx";
import { Items, TOTAL_PAGES } from "./items";
import { randRange } from "./rng";
import { VRRig } from "../../shared/vr";
import { RemoteAvatar } from "./avatar";
import type { ActKind, GameMsg, NetSession, PlayerSnap } from "../../shared/net";
import { MAX_PLAYERS } from "../../shared/net";

export type GameState = "idle" | "playing" | "paused" | "dying" | "dead" | "won";

export interface HudState {
  pages: number;
  totalPages: number;
  stamina: number;
  prompt: string | null;
  objective: string;
  flashlight: boolean;
  sneaking: boolean;
  /** compact list of active cheats, e.g. "GOD · NOCLIP" — null when none */
  cheats: string | null;
  /** dev cheat: the minimap overlay, unlocked+toggled the same way as the rest */
  mapCheat: boolean;
  /** storey the player is on, 0 = ground */
  floor: number;
  floorCount: number;
  /** online status line, e.g. "ROOM K7QX2 · 3 INSIDE · 1 TAKEN" — null solo */
  net: string | null;
}

export interface EngineOptions {
  /** maze seed — online runs share the host's */
  seed?: number;
  net?: NetSession | null;
}

/** One survivor the host's Wanderer can hunt this frame. */
interface Target {
  id: number;
  pos: THREE.Vector3;
  head: THREE.Vector3;
  dir: THREE.Vector3;
  speed: number;
  sprint: boolean;
  sneak: boolean;
  torch: boolean;
  floor: number;
}

export interface MinimapState {
  /** meters from the maze center to its edge, both axes */
  halfExtent: number;
  /** wall segments, flat [x1,z1,x2,z2, ...] — static per run, same array every push */
  walls: Float32Array;
  /** freestanding pillar centers, flat [x,z, ...] — static per run */
  pillars: Float32Array;
  player: { x: number; z: number; yaw: number };
  pages: { x: number; z: number; collected: boolean }[];
  exit: { x: number; z: number; open: boolean; onThisFloor: boolean };
  /** the stairwell doorway — the one way off this storey */
  stair: { x: number; z: number };
  floor: number;
  floorCount: number;
  /** null while the entity hasn't woken up, or when it is on another storey */
  entity: { x: number; z: number } | null;
}

export interface EngineCallbacks {
  onState: (state: GameState) => void;
  onHud: (hud: HudState) => void;
  onMinimap: (m: MinimapState) => void;
  onPageText: (lines: string[]) => void;
  onStats: (stats: { pages: number; seconds: number }) => void;
  onToast: (msg: string) => void;
}

/**
 * Real point lights following the nearest lit fittings. Three.js forward-
 * renders and unrolls the light loop into every material's shader, so each
 * one of these is paid per fragment across the whole frame — going from 12
 * to 6 measured ~15% off the frame time on its own, and the corridor loses
 * nothing because the far ones were drowned in fog anyway.
 */
const POOL_SIZE = 6;

/** Frame budget for the resolution scaler: 60fps with a little headroom. */
const TARGET_FRAME_MS = 15.5;
/** Below this we have room to give resolution back. */
const RELAX_FRAME_MS = 11.5;
/** real point lights while in VR — each one is paid for twice (two eyes) */
const VR_POOL_SIZE = 4;
const NET_HZ = 15;
const UP = new THREE.Vector3(0, 1, 0);
/** keys the browser must not act on while playing (Ctrl+S, space scroll…) */
const GAME_KEYS = new Set([
  "KeyW", "KeyA", "KeyS", "KeyD",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight",
  "KeyE", "KeyF", "KeyC", "Space",
]);

export class Engine {
  state: GameState = "idle";

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private building: Building;
  private player: Player;
  private entity: Entity;
  private items: Items;
  private audio = new GameAudio();
  private fx: GameFX;

  private clock = new THREE.Clock();
  private elapsed = 0;

  private fear = 0;
  private fearSpike = 0;
  private glitch = 0;
  private beatPhase = 0;
  private deathT = 0;
  private startedAt = 0;

  private lightPool: THREE.PointLight[] = [];
  /** reusable nearest-fixture slots — see updateFixtures */
  private lightSlots: { f: Fixture | null; d: number; mult: number }[] = [];
  /**
   * The shaft is lit separately from the storeys. Its battens are not part of
   * any floor's fixture set — the shaft spans all of them — so it gets a
   * small dedicated pair of lights that only wake up when you are in there.
   */
  private stairLights: THREE.PointLight[] = [];
  private stairLightPositions: THREE.Vector3[] = [];
  private fixtureMult: Float32Array;
  private fixtureBurst = new Map<number, number>();
  /** dead fixtures temporarily sputtering alive — index -> seconds left */
  private fixtureFlare = new Map<number, number>();
  private nextAmbientEvent = 18;
  private hudTimer = 0;
  private lastPrompt: string | null = null;
  /** minimap wall/pillar geometry per storey — built once, reused every push */
  private minimapWalls: Float32Array = new Float32Array(0);
  private minimapPillars: Float32Array = new Float32Array(0);
  private minimapWallsByFloor: Float32Array[] = [];
  private minimapPillarsByFloor: Float32Array[] = [];

  /** dev cheats — unlocked by typing "redrum" while playing */
  readonly cheats = {
    unlocked: false,
    god: false,
    noclip: false,
    fullbright: false,
    freeze: false,
    map: false,
  };
  private cheatBuffer = "";
  /** one-time "sneak is C, not Ctrl" toast for muscle-memory players */
  private ctrlHintShown = false;
  private brightLight: THREE.AmbientLight | null = null;

  // pointer-lock bookkeeping (Chromium enforces a ~1.25s relock cooldown)
  private unlockAt = -10000;
  private pendingLock: ReturnType<typeof setTimeout> | null = null;
  /** true once a pointer lock has ever engaged — arms the in-game watchdog */
  private hasLockedOnce = false;
  private lockLossT = 0;
  /** ignore mousemove until this time — lock engagement fires garbage deltas */
  private lockGraceUntil = 0;
  /** primary input is touch (phone/tablet) — no pointer lock on these */
  readonly touchPrimary =
    typeof window !== "undefined" &&
    window.matchMedia?.("(pointer: coarse)").matches === true;

  // scratch vectors — the hot loop must not allocate (GC pauses = stutter)
  private vCamDir = new THREE.Vector3();
  private vA = new THREE.Vector3();
  private vB = new THREE.Vector3();
  private nearestLitSq = Infinity;

  private disposed = false;
  private detachInput: (() => void) | null = null;

  /* --------------------------------- VR --------------------------------- */
  private vr: VRRig;
  private poolActive = POOL_SIZE;
  /** seconds until the headset session is closed after death/escape */
  private vrExitTimer = -1;
  private lastObjectiveKind = "";

  /* ------------------------------- online ------------------------------- */
  private net: NetSession | null;
  private remotes = new Map<number, RemoteAvatar>();
  private remoteSnaps = new Map<number, PlayerSnap>();
  private remoteSpots: THREE.SpotLight[] = [];
  private netTimer = 0;
  private netHandler: ((msg: GameMsg, from: number) => void) | null = null;
  /** host: who the Wanderer was chasing when it struck */
  private entityTargetId = 0;
  /** host/solo: seconds anyone has been inside — wakes it if nobody reads a page */
  private awakeTimer = 0;
  private targets: Target[] = [];
  /** reusable remote-target records (the frame loop stays allocation-free) */
  private targetPool: Target[] = Array.from({ length: MAX_PLAYERS }, () => ({
    id: 0,
    pos: new THREE.Vector3(),
    head: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    speed: 0,
    sprint: false,
    sneak: false,
    torch: false,
    floor: 0,
  }));
  private entityCtx = {
    playerPos: new THREE.Vector3(),
    playerHead: new THREE.Vector3(),
    camDir: new THREE.Vector3(),
    playerSpeed: 0,
    playerSprinting: false,
    playerSneaking: false,
    flashlightOn: true,
    playerFloor: 0,
    time: 0,
    observed: undefined as boolean | undefined,
  };
  /* --- adaptive resolution --- */
  /** hard ceiling: what this display would like us to render at */
  private maxPixelRatio = 1;
  /** what we're actually rendering at right now */
  private curPixelRatio = 1;
  /** smoothed frame time driving the scaler */
  private avgFrameMs = 16;
  /** seconds until the scaler is allowed to move again */
  private scaleCooldown = 1.5;

  constructor(
    private container: HTMLElement,
    private canvas: HTMLCanvasElement,
    private callbacks: EngineCallbacks,
    opts: EngineOptions = {},
  ) {
    const seed = opts.seed ?? ((Date.now() ^ (Math.random() * 0xffffff)) >>> 0);
    this.net = opts.net && !opts.net.closed ? opts.net : null;
    const width = container.clientWidth;
    const height = container.clientHeight;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: "high-performance",
    });
    this.renderer.setSize(width, height, false);
    // This renderer is almost entirely fragment-bound, so pixel count is the
    // single biggest lever on frame time — measured 3.7x between a 1x and a
    // 2x buffer on the same scene. 1.5 is the ceiling rather than the device's
    // own ratio (phones report 3+, retina laptops 2); `adaptResolution` then
    // walks it down from there whenever the machine can't hold the budget.
    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    this.curPixelRatio = this.maxPixelRatio;
    this.renderer.setPixelRatio(this.curPixelRatio);
    this.renderer.shadowMap.enabled = true;
    // PCFSoft costs a wide multi-tap filter on every shadowed fragment for a
    // blur nobody reads in a corridor this dark. Plain PCF looks the same here.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // The battens were blowing the plaster out to a flat glare; pulled back
    // so the corridor keeps its cream and the honey of the doors reads.
    this.renderer.toneMappingExposure = 0.92;

    const fogColor = new THREE.Color(0x100c07);
    this.scene.background = fogColor;
    this.scene.fog = new THREE.FogExp2(fogColor, 0.032);

    // A stairwell at 22:37. The hemisphere is deliberately upside down: its
    // "ground" color lands on downward-facing surfaces, i.e. the ceiling,
    // which in a corridor like this is the brightest thing in frame. The sky
    // color falls on the terrazzo, where the bounce is grey and cold.
    this.scene.add(new THREE.AmbientLight(0x3a331f, 0.34));
    this.scene.add(new THREE.HemisphereLight(0x8b8478, 0xffeec7, 0.26));

    this.building = new Building(seed, this.scene);
    this.building.build();
    this.stairLightPositions = this.building.stair.lightPositions();
    this.fixtureMult = new Float32Array(this.building.fixtures.length).fill(-1);
    this.buildMinimapGeometry();

    this.player = new Player(this.building, width / height);
    this.player.addTo(this.scene);
    if (this.net && this.net.myId > 0) {
      // Don't spawn everyone inside each other.
      const off = [[0, 0], [0.75, 0], [-0.75, 0], [0, 0.75]][this.net.myId % 4];
      this.player.pos.x += off[0];
      this.player.pos.z += off[1];
      this.building.collide(this.player.pos, 0.32, 0);
    }
    this.player.onStep = (sprinting) => this.audio.playerStep(sprinting);

    this.entity = new Entity(this.building, seed);
    this.entity.addTo(this.scene);
    this.entity.onScreech = () => this.onScreech();
    this.entity.onStep = () => this.onEntityStep();
    this.entity.onKill = () => this.handleKill();

    this.items = new Items(this.building, seed, this.scene);

    for (let i = 0; i < POOL_SIZE; i++) {
      const l = new THREE.PointLight(0xffe6b2, 0, 11, 1.9);
      this.lightPool.push(l);
      this.scene.add(l);
      this.lightSlots.push({ f: null, d: Infinity, mult: 0 });
    }
    for (let i = 0; i < 2; i++) {
      const l = new THREE.PointLight(0xffe9c0, 0, 12, 1.8);
      this.stairLights.push(l);
      this.scene.add(l);
    }

    this.fx = new GameFX(this.renderer, this.scene, this.player.camera, width, height);

    this.vr = new VRRig(this.renderer, this.scene, this.player.camera);
    this.vr.onGrip = (hand, grip) => {
      if (!this.player.vr) return;
      if (hand === "right") this.player.setTorchHand(grip);
      else this.vr.attachLeft(grip);
    };
    this.vr.onSessionEnd = () => this.onVREnd();
    this.renderer.xr.addEventListener("sessionstart", () => this.onVRStart());

    if (this.net) this.attachNet(this.net);

    this.attachInput();
    // setAnimationLoop, not requestAnimationFrame: inside a WebXR session
    // the window's rAF stops and only the XR frame loop keeps ticking.
    this.renderer.setAnimationLoop(this.loop);
  }

  /* ----------------------------- lifecycle ----------------------------- */

  start() {
    if (this.state !== "idle") return;
    this.audio.init();
    void this.audio.resume();
    this.setState("playing");
    this.startedAt = this.elapsed;
    if (this.touchPrimary) this.enterTouchFullscreen();
    else this.lockPointer();
    this.pushHud(true);
  }

  /**
   * Start the run inside the headset. Call straight from a click handler:
   * the immersive session request needs the user gesture.
   */
  startVR() {
    if (this.state !== "idle") return;
    const entering = this.vr.enter();
    this.audio.init();
    void this.audio.resume();
    this.setState("playing");
    this.startedAt = this.elapsed;
    this.pushHud(true);
    void entering.then((ok) => {
      if (!ok && !this.disposed) {
        this.toast("COULD NOT OPEN THE HEADSET SESSION");
        this.pause();
      }
    });
  }

  /** Paused (took the headset off / left VR) -> back in. Needs a gesture. */
  resumeVR() {
    if (this.state !== "paused") return;
    void this.vr.enter().then((ok) => {
      if (this.disposed) return;
      if (!ok) {
        this.toast("COULD NOT OPEN THE HEADSET SESSION");
        return;
      }
      void this.audio.resume();
      this.setState("playing");
    });
  }

  private onVRStart() {
    this.player.enterVR(this.vr.dolly);
    this.player.setTorchHand(this.vr.grip("right"));
    this.vr.attachLeft(this.vr.grip("left"));
    this.vr.hud.setActive(true, this.scene);
    // Fewer real lights in the headset; the rest of the fixtures still glow.
    this.poolActive = VR_POOL_SIZE;
    this.lightPool.forEach((l, i) => (l.visible = i < VR_POOL_SIZE));
    this.renderer.toneMappingExposure = 1.02;
    this.lastObjectiveKind = ""; // re-announce the objective in the headset
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.pushHud(true);
  }

  private onVREnd() {
    if (this.disposed) return;
    this.player.exitVR();
    this.vr.hud.setActive(false, this.scene);
    this.poolActive = POOL_SIZE;
    this.lightPool.forEach((l) => (l.visible = true));
    this.renderer.toneMappingExposure = 1.02;
    this.vrExitTimer = -1;
    this.onResize();
    if (this.state === "playing") this.pause();
  }

  /** true while the game is being played in a headset */
  get inVR() {
    return this.player.vr;
  }

  resume() {
    if (this.state !== "paused") return;
    if (this.touchPrimary) {
      // No pointer lock on touch devices — resume directly (and re-grab
      // fullscreen, the back gesture / Esc may have dropped it).
      this.enterTouchFullscreen();
      void this.audio.resume();
      this.setState("playing");
      return;
    }
    // The state flips to "playing" once the pointer lock actually engages
    // (see onLockChange) — flipping early would fight the relock cooldown.
    this.lockPointer();
  }

  /**
   * Phones only: browser chrome eats ~25% of a small landscape screen, so
   * go fullscreen on the start/resume tap (a user gesture, as required).
   * Desktop deliberately stays in-tab. iPhone Safari has no Fullscreen API
   * at all — there the manifest's display:fullscreen (add to home screen)
   * is the only route, so a rejection here is silently ignored.
   */
  private enterTouchFullscreen() {
    if (document.fullscreenElement) return;
    try {
      const p = document.documentElement.requestFullscreen?.({ navigationUI: "hide" });
      void p
        ?.then(() => {
          // Pin landscape while fullscreen (Android; needs fullscreen first).
          const o = screen.orientation as ScreenOrientation & {
            lock?: (o: string) => Promise<void>;
          };
          return o.lock?.("landscape");
        })
        .catch(() => {});
    } catch {
      // older WebKit throws synchronously — nothing to do
    }
  }

  /** External pause (pause button on touch UI / rotate-to-portrait). */
  pause() {
    if (this.state !== "playing") return;
    this.player.clearKeys();
    this.player.touchMove.x = 0;
    this.player.touchMove.z = 0;
    void this.audio.suspend();
    this.setState("paused");
  }

  private setState(s: GameState) {
    if (this.state === s) return;
    this.state = s;
    this.callbacks.onState(s);
  }

  /**
   * Cooldown-aware pointer lock. Chromium rejects requestPointerLock for
   * ~1.25s after an unlock; firing into that window silently fails and the
   * game feels like "the mouse stopped working". Queue the request instead.
   */
  private lockPointer() {
    if (this.pendingLock !== null) {
      clearTimeout(this.pendingLock);
      this.pendingLock = null;
    }
    const wait = 1350 - (performance.now() - this.unlockAt);
    if (wait > 0) {
      this.pendingLock = setTimeout(() => {
        this.pendingLock = null;
        if (!this.disposed && document.pointerLockElement !== this.canvas) {
          this.doLock();
        }
      }, wait);
    } else {
      this.doLock();
    }
  }

  private doLock() {
    const el = this.canvas as HTMLCanvasElement & {
      requestPointerLock(options?: { unadjustedMovement?: boolean }): Promise<void> | void;
    };
    try {
      const res = el.requestPointerLock({ unadjustedMovement: true });
      if (res && typeof (res as Promise<void>).catch === "function") {
        (res as Promise<void>).catch(() => el.requestPointerLock());
      }
    } catch {
      el.requestPointerLock();
    }
  }

  private attachInput() {
    const onMouseMove = (e: MouseEvent) => {
      if (this.state === "playing" && document.pointerLockElement === this.canvas) {
        // Chromium fires bogus movement deltas right as the lock engages
        // (cursor recenter leaks in) — would snap the view across the room.
        if (performance.now() < this.lockGraceUntil) return;
        this.player.onMouseDelta(e.movementX, e.movementY);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (this.state !== "playing") return;
      // Keep game keys away from the browser (Ctrl+S dialog, space scroll…).
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      // OS key repeat fires keydown over and over while a key is held —
      // without this, every toggle (sneak, torch) strobes on/off. Movement
      // is held-key-set based, so repeats carry no information at all.
      if (e.repeat) return;
      // Old habit guard: Ctrl is NOT sneak. A held Ctrl makes W close the
      // tab (Ctrl+W is browser-reserved, unblockable outside fullscreen).
      if (e.code === "ControlLeft" || e.code === "ControlRight") {
        if (!this.ctrlHintShown) {
          this.ctrlHintShown = true;
          this.toast("SNEAK IS ON [C] — DON'T HOLD CTRL, CTRL+W CLOSES THE TAB");
        }
        return;
      }
      this.player.keyDown(e.code);
      if (e.code === "KeyE") this.tryInteract();
      if (e.code === "KeyF") this.audio.click();
      this.handleCheatKeys(e);
    };
    const onCanvasClick = () => {
      // Safety net: relock if the browser dropped the lock without pausing us.
      if (this.state === "playing" && !this.touchPrimary &&
          document.pointerLockElement !== this.canvas) {
        this.lockPointer();
      }
    };
    const onBlur = () => {
      // Focus stolen (alt-tab, OS popup, click outside a windowed game) —
      // pause so keys don't stick and the run isn't lost blind.
      if (this.state === "playing" && !this.touchPrimary && !this.player.vr) this.pause();
    };
    const onKeyUp = (e: KeyboardEvent) => this.player.keyUp(e.code);
    const onLockChange = () => {
      if (document.pointerLockElement === this.canvas) {
        this.hasLockedOnce = true;
        this.lockGraceUntil = performance.now() + 200;
        // Lock (re)acquired — if we were waiting in the pause menu, resume.
        if (this.state === "paused") {
          void this.audio.resume();
          this.setState("playing");
        }
      } else {
        this.unlockAt = performance.now();
        if (this.state === "playing" && !this.player.vr) {
          this.player.clearKeys();
          void this.audio.suspend();
          this.setState("paused");
        }
      }
    };
    const onResize = () => this.onResize();

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("pointerlockchange", onLockChange);
    window.addEventListener("resize", onResize);
    window.addEventListener("blur", onBlur);
    this.canvas.addEventListener("click", onCanvasClick);

    this.detachInput = () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("pointerlockchange", onLockChange);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("blur", onBlur);
      this.canvas.removeEventListener("click", onCanvasClick);
    };
  }

  private onResize() {
    // three refuses (and warns) to resize while a headset is presenting
    if (this.renderer.xr.isPresenting) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.player.camera.aspect = w / h;
    this.player.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.fx.setSize(w, h, this.renderer.getPixelRatio());
  }

  /* --------------------------- touch controls --------------------------- */
  // Driven by the React touch overlay (joystick / look pad / buttons).

  setTouchMove(x: number, z: number) {
    this.player.touchMove.x = x;
    this.player.touchMove.z = z;
  }

  touchLook(dx: number, dy: number) {
    if (this.state === "playing") this.player.onMouseDelta(dx, dy);
  }

  touchInteract() {
    if (this.state === "playing") this.tryInteract();
  }

  touchTorch() {
    if (this.state !== "playing") return;
    this.player.toggleFlashlight();
    this.audio.click();
  }

  setSneak(on: boolean) {
    this.player.sneaking = on;
  }

  /* ------------------------------ cheats ------------------------------ */

  /**
   * Developer cheats. Type "redrum" during a run to unlock, then:
   * G god · N noclip · B fullbright · X freeze entity · P all pages · T to exit
   */
  private handleCheatKeys(e: KeyboardEvent) {
    // Online the host is the authority — local cheats would desync the run.
    if (this.net) return;
    if (/^[a-z]$/i.test(e.key)) {
      this.cheatBuffer = (this.cheatBuffer + e.key.toLowerCase()).slice(-10);
      if (!this.cheats.unlocked && this.cheatBuffer.endsWith("redrum")) {
        this.cheats.unlocked = true;
        this.toast("CHEATS UNLOCKED — [G]OD [N]OCLIP [B]RIGHT [X]FREEZE [M]AP [P]AGES [T]ELEPORT");
        return;
      }
    }
    if (!this.cheats.unlocked) return;

    switch (e.code) {
      case "KeyG":
        this.cheats.god = !this.cheats.god;
        this.toast(`GOD MODE ${this.cheats.god ? "ON" : "OFF"}`);
        break;
      case "KeyN":
        this.cheats.noclip = !this.cheats.noclip;
        this.player.noclip = this.cheats.noclip;
        this.toast(`NOCLIP ${this.cheats.noclip ? "ON — through the walls" : "OFF"}`);
        break;
      case "KeyB":
        this.cheats.fullbright = !this.cheats.fullbright;
        if (this.cheats.fullbright && !this.brightLight) {
          this.brightLight = new THREE.AmbientLight(0xfff4d8, 2.4);
          this.scene.add(this.brightLight);
        } else if (!this.cheats.fullbright && this.brightLight) {
          this.scene.remove(this.brightLight);
          this.brightLight = null;
        }
        this.toast(`FULLBRIGHT ${this.cheats.fullbright ? "ON" : "OFF"}`);
        break;
      case "KeyX":
        this.cheats.freeze = !this.cheats.freeze;
        this.toast(`ENTITY ${this.cheats.freeze ? "FROZEN" : "RELEASED"}`);
        break;
      case "KeyM":
        this.cheats.map = !this.cheats.map;
        this.toast(`MAP ${this.cheats.map ? "ON" : "OFF"}`);
        break;
      case "KeyP": {
        let grabbed = 0;
        this.items.pages.forEach((p, i) => {
          if (!p.collected) {
            this.items.collectPage(i);
            grabbed++;
          }
        });
        if (grabbed > 0 && this.entity.state === "dormant") this.entity.activate();
        this.toast(`PAGES GRANTED (+${grabbed}) — find the door`);
        this.pushHud(true);
        break;
      }
      case "KeyT": {
        const exit = this.building.exit;
        this.player.pos.set(
          exit.doorPos.x + exit.facing.x * 1.6,
          0, // the way out is on the ground floor
          exit.doorPos.z + exit.facing.z * 1.6,
        );
        this.player.floor = 0;
        this.player.vel.set(0, 0, 0);
        this.player.yaw = Math.atan2(-exit.facing.x, -exit.facing.z) + Math.PI;
        this.toast("TELEPORTED TO THE EXIT DOOR");
        break;
      }
    }
  }

  private toast(msg: string) {
    this.callbacks.onToast(msg);
    if (this.player.vr) this.vr.hud.show([msg], 3.2);
  }

  /* ----------------------------- gameplay ----------------------------- */

  /** What you reach for: the torch ray in VR (point at it), the view otherwise. */
  private findReachable() {
    if (this.player.vr) {
      return this.items.findInteractable(this.player.aimOrigin, this.player.aimDir, this.player.floor);
    }
    const camDir = this.player.camera.getWorldDirection(this.vCamDir);
    return this.items.findInteractable(this.player.head, camDir, this.player.floor);
  }

  private tryInteract() {
    const hit = this.findReachable();
    if (!hit) return;
    const kind: ActKind = hit.type;
    const index = hit.type === "door" ? 0 : hit.index;
    if (kind === "door" && (!this.items.allCollected || this.items.exitOpen)) return;
    if (this.net && !this.net.isHost) {
      // Ask the host; the pickup happens when its confirmation comes back
      // (so two players can't both take the same page).
      this.net.send({ t: "act", kind, i: index });
      return;
    }
    this.applyAction(kind, index, this.myId);
  }

  private get myId() {
    return this.net?.myId ?? 0;
  }

  /** Host / solo: validate a pickup, tell everyone, apply it. */
  private applyAction(kind: ActKind, i: number, by: number) {
    if (kind === "page" && (!this.items.pages[i] || this.items.pages[i].collected)) return;
    if (kind === "water" && (!this.items.waters[i] || this.items.waters[i].taken)) return;
    if (kind === "door" && (!this.items.allCollected || this.items.exitOpen)) return;
    this.net?.send({ t: "ev", kind, i, by });
    this.applyEvent(kind, i, by);
  }

  private applyEvent(kind: ActKind, i: number, by: number) {
    const mine = by === this.myId;
    const who = this.net?.nameOf(by) ?? "";
    const authority = !this.net || this.net.isHost;
    if (kind === "page") {
      if (this.items.pages[i]?.collected !== false) return;
      const lines = this.items.collectPage(i);
      if (mine) {
        this.audio.pageStinger();
        this.callbacks.onPageText(lines);
        if (this.player.vr) {
          this.vr.hud.show(lines, 6.5);
          this.vr.pulse("right", 0.6, 90);
        }
        this.fearSpike = Math.min(1, this.fearSpike + 0.22);
      } else {
        this.audio.click();
        this.toast(`${who} FOUND A PAGE — ${this.items.collected}/${TOTAL_PAGES}`);
      }
      if (authority && this.items.collected === 1) this.entity.activate();
    } else if (kind === "water") {
      if (this.items.waters[i]?.taken !== false) return;
      this.items.drinkWater(i);
      if (mine) {
        this.player.restoreStamina();
        // the lore is true: it calms you down
        this.fearSpike = Math.max(0, this.fearSpike - 0.5);
        this.fear = Math.max(0, this.fear - 0.3);
        this.audio.drink();
        this.toast("STAMINA RESTORED — YOUR HEART SLOWS");
      }
    } else if (kind === "door") {
      if (this.items.exitOpen) return;
      this.items.openExit();
      this.audio.zap();
      this.fearSpike = Math.min(1, this.fearSpike + 0.15);
      if (!mine) this.toast(`${who} OPENED THE DOOR — GET OUT`);
    }
    this.pushHud(true);
  }

  private onScreech() {
    // Online it may be screaming at someone on the far side of the maze.
    if (this.net && this.entity.pos.distanceTo(this.player.pos) > 35) return;
    if (this.player.vr) this.vr.pulse("both", 1, 320);
    this.audio.screech();
    this.fearSpike = 1;
    this.glitch = Math.min(1, this.glitch + 0.8);
    this.player.shake = 1;
  }

  private onEntityStep() {
    const toEntity = this.vA.subVectors(this.entity.pos, this.player.pos);
    const dist = toEntity.length();
    toEntity.normalize();
    const camDir = this.player.camera.getWorldDirection(this.vCamDir);
    const right = this.vB.crossVectors(camDir, UP).normalize();
    this.audio.entityStep(dist, toEntity.dot(right));
    if (this.player.vr && dist < 9) this.vr.pulse("both", (1 - dist / 9) * 0.35, 35);
  }

  /** The Wanderer reached its target (solo: you; host: whoever it chased). */
  private handleKill() {
    if (!this.net) {
      this.beginDeath();
      return;
    }
    const id = this.entityTargetId;
    if (id === this.myId) {
      this.beginDeath();
    } else {
      const s = this.remoteSnaps.get(id);
      if (s) s.st = "dying"; // stop hunting them until their next packet
      this.toast(`${this.net.nameOf(id)} WAS TAKEN`);
    }
    this.net.send({ t: "kill", id });
    this.entity.afterKill();
  }

  private beginDeath() {
    // online the world doesn't pause — it can take you from the pause menu
    if (this.state !== "playing" && !(this.net && this.state === "paused")) return;
    if (this.cheats.god) return; // it reaches for you and passes through
    this.setState("dying");
    this.deathT = 0;
    this.audio.death();
    this.glitch = 1;
    this.player.clearKeys();
  }

  /* ------------------------------- loop ------------------------------- */

  private loop = () => {
    if (this.disposed) return;

    const dt = Math.min(0.05, this.clock.getDelta());
    this.elapsed += dt;
    const t = this.elapsed;

    if (this.state === "playing" && this.player.vr) this.handleVRInput();

    if (this.state === "playing") {
      // Watchdog: the pointer lock died without an event (browser quirk) —
      // the cursor would drift free over the close button while the game
      // runs. Pause within half a second so it's obvious and recoverable.
      if (!this.touchPrimary && !this.player.vr && this.hasLockedOnce &&
          document.pointerLockElement !== this.canvas) {
        this.lockLossT += dt;
        if (this.lockLossT > 0.5) {
          this.lockLossT = 0;
          this.pause();
        }
      } else {
        this.lockLossT = 0;
      }

      this.player.update(dt, t);
      // Swap storeys in and out of the scene as the player moves between
      // them. Outside the shaft this is a no-op almost every frame.
      this.building.updateResidency(this.player.pos.x, this.player.pos.z, this.player.pos.y);
      this.updateInteractionPrompt();

      // Walking into the light beyond the open door = escape.
      const exitDoor = this.building.exit.doorPos;
      const doorDx = this.player.pos.x - exitDoor.x;
      const doorDz = this.player.pos.z - exitDoor.z;
      if (this.items.exitOpen && this.player.floor === 0 &&
          Math.hypot(doorDx, doorDz) < 1.05) {
        this.setState("won");
        this.audio.win();
        this.callbacks.onStats({
          pages: this.items.collected,
          seconds: Math.floor(t - this.startedAt),
        });
        document.exitPointerLock();
        if (this.player.vr) {
          this.vr.hud.show(["YOU GOT OUT"], 3);
          this.vrExitTimer = 2.5;
        }
      }
    } else if (this.state === "dying") {
      this.updateDeath(dt);
    } else if (this.state === "paused" && this.player.vr) {
      // keep the rig glued to the head while the session winds down
      this.player.update(0, t);
    }

    this.updateEntity(dt, t);
    this.items.update(dt, t);
    this.updateRemotes(dt);
    this.netTick(dt);

    this.updateFixtures(t, dt);
    this.updateFearAndAudio(dt);

    if (this.renderer.xr.isPresenting) {
      // Post-processing can't run per-eye in WebXR; fear is carried by
      // exposure (darker as it rises, black on death) and haptics instead.
      if (this.state === "playing") {
        this.renderer.toneMappingExposure = 1.02 * (1 - this.fear * 0.22);
      }
      this.vr.hud.update(dt);
      if (this.vrExitTimer > 0) {
        this.vrExitTimer -= dt;
        if (this.vrExitTimer <= 0) this.vr.exit(); // show the 2D result screen
      }
      this.renderer.render(this.scene, this.player.camera);
    } else {
      this.adaptResolution(dt);
      this.fx.update(t, this.fear, this.glitch, this.beat, this.deathT);
      this.fx.render();
    }

    this.hudTimer -= dt;
    if (this.hudTimer <= 0 && (this.state === "playing" || this.state === "dying")) {
      this.hudTimer = 0.12;
      this.pushHud();
    }
  };

  /**
   * Dynamic resolution. The frame cost here is dominated by how many pixels
   * we shade, so when a machine can't hold the budget the cheapest thing to
   * give up is buffer size — a 0.85x buffer is far less noticeable than the
   * stutter it buys back, and it recovers on its own once the view opens up.
   *
   * Moves in coarse steps behind a cooldown: resizing reallocates every
   * render target in the composer, so thrashing it would cost more than it
   * saves.
   */
  private adaptResolution(dt: number) {
    // Long frames (tab restored, level built) would yank the scaler down.
    const sample = Math.min(dt * 1000, 60);
    this.avgFrameMs += (sample - this.avgFrameMs) * Math.min(1, dt * 3);

    this.scaleCooldown -= dt;
    if (this.scaleCooldown > 0) return;

    const MIN = 0.6;
    let next = this.curPixelRatio;
    if (this.avgFrameMs > TARGET_FRAME_MS && this.curPixelRatio > MIN) {
      next = Math.max(MIN, this.curPixelRatio - 0.15);
    } else if (this.avgFrameMs < RELAX_FRAME_MS && this.curPixelRatio < this.maxPixelRatio) {
      next = Math.min(this.maxPixelRatio, this.curPixelRatio + 0.1);
    }
    if (next === this.curPixelRatio) return;

    this.curPixelRatio = next;
    this.renderer.setPixelRatio(next);
    this.fx.setSize(this.container.clientWidth, this.container.clientHeight, next);
    // Give the new resolution time to show up in the average before judging it.
    this.scaleCooldown = 1.2;
    this.avgFrameMs = (TARGET_FRAME_MS + RELAX_FRAME_MS) / 2;
  }

  private updateDeath(dt: number) {
    this.deathT = Math.min(1, this.deathT + dt * 0.55);
    if (this.player.vr) {
      // Never wrench a tracked head around — fade the world out instead.
      this.renderer.toneMappingExposure = 1.02 * Math.max(0.02, 1 - this.deathT);
      if (this.deathT >= 1) {
        this.setState("dead");
        this.callbacks.onStats({
          pages: this.items.collected,
          seconds: Math.floor(this.elapsed - this.startedAt),
        });
        this.vrExitTimer = 1.2;
      }
      return;
    }
    // Camera wrenched around to face it.
    const head = this.entity.headWorldPos;
    const cam = this.player.camera;
    const target = this.vA.subVectors(head, cam.position);
    const yaw = Math.atan2(-target.x, -target.z);
    const pitch = Math.atan2(target.y, Math.hypot(target.x, target.z));
    const k = Math.min(1, dt * 7);
    cam.rotation.y += (yaw - cam.rotation.y) * k;
    cam.rotation.x += (pitch - cam.rotation.x) * k;
    cam.position.y += (1.1 - cam.position.y) * dt * 0.7; // dragged down
    this.player.shake = 0.7;

    if (this.deathT >= 1) {
      this.setState("dead");
      this.callbacks.onStats({
        pages: this.items.collected,
        seconds: Math.floor(this.elapsed - this.startedAt),
      });
      document.exitPointerLock();
    }
  }

  private updateInteractionPrompt() {
    const hit = this.findReachable();
    const key = this.player.vr ? "[TRIGGER]" : "[E]";
    const prompt = hit
      ? hit.type !== "door" || this.items.allCollected
        ? `${key} ${hit.label}`
        : hit.label
      : null;
    if (prompt !== this.lastPrompt) {
      this.lastPrompt = prompt;
      if (this.player.vr) this.vr.hud.setPrompt(prompt);
      this.pushHud(true);
    }
  }

  /* ------------------------------ VR input ------------------------------ */

  private handleVRInput() {
    const inp = this.vr.poll();
    this.player.touchMove.x = inp.moveX;
    this.player.touchMove.z = inp.moveZ;
    if (inp.snap) this.player.snapTurn(inp.snap);
    if (inp.torch) {
      this.player.toggleFlashlight();
      this.audio.click();
      this.vr.pulse("right", 0.3, 30);
    }
    if (inp.sneak) {
      this.player.sneaking = !this.player.sneaking;
      this.vr.pulse("left", 0.3, 30);
    }
    if (inp.interact) this.tryInteract();
  }

  /* ---------------------------- the Wanderer ---------------------------- */

  /**
   * Solo: hunts you while you play. Online host: hunts whichever survivor
   * is nearest (line of sight counts double), and freezes if ANY of them
   * is staring at it. Online guest: replays the host's copy.
   */
  private updateEntity(dt: number, t: number) {
    const ctx = this.entityCtx;
    ctx.time = t;
    const camDir = this.player.camera.getWorldDirection(this.vCamDir);

    if (this.net && !this.net.isHost) {
      ctx.playerPos.copy(this.player.pos);
      ctx.playerHead.copy(this.player.head);
      ctx.playerFloor = this.player.floor;
      this.entity.puppet(dt, ctx);
      return;
    }

    // --- who is in the maze and fair game right now
    const targets = this.targets;
    targets.length = 0;
    const huntable = (st: string) =>
      st === "playing" || (this.net !== null && st === "paused");
    if (huntable(this.state)) {
      targets.push({
        id: this.myId,
        pos: this.player.pos,
        head: this.player.head,
        dir: camDir,
        speed: this.player.speed,
        sprint: this.player.sprinting,
        sneak: this.player.sneaking,
        torch: this.player.flashlightOn,
        floor: this.player.floor,
      });
    }
    let slot = 0;
    for (const [id, s] of this.remoteSnaps) {
      if (!huntable(s.st) || slot >= this.targetPool.length) continue;
      const r = this.remotes.get(id);
      const x = r ? r.x : s.x, z = r ? r.z : s.z;
      const cp = Math.cos(s.pitch);
      const tg = this.targetPool[slot++];
      tg.id = id;
      tg.pos.set(x, s.y, z);
      tg.head.set(x, s.y + s.hy, z);
      tg.floor = s.fl;
      tg.dir.set(-Math.sin(s.yaw) * cp, Math.sin(s.pitch), -Math.cos(s.yaw) * cp);
      tg.speed = s.v;
      tg.sprint = s.r === 1;
      tg.sneak = s.s === 1;
      tg.torch = s.f === 1;
      targets.push(tg);
    }
    if (targets.length === 0) return;

    this.awakeTimer += dt;
    // Auto-wake the entity even if nobody touches a page.
    if (this.entity.state === "dormant" && this.awakeTimer > 45) this.entity.activate();
    if (this.cheats.freeze || this.entity.state === "dormant") return;

    let best = targets[0];
    let bestScore = Infinity;
    let observed = false;
    for (const tg of targets) {
      const los = this.entity.hasLOS(tg.pos, tg.floor);
      // prefer whoever shares its storey, then whoever it can see
      const score = this.entity.pos.distanceTo(tg.pos) * (los ? 1 : 2) *
        (tg.floor === this.entity.floor ? 1 : 3);
      if (score < bestScore) {
        bestScore = score;
        best = tg;
      }
      if (this.entity.watchedBy(tg.pos, tg.dir, tg.torch, tg.floor, los)) observed = true;
    }
    this.entityTargetId = best.id;
    ctx.playerPos.copy(best.pos);
    ctx.playerHead.copy(best.head);
    ctx.camDir.copy(best.dir);
    ctx.playerSpeed = best.speed;
    ctx.playerSprinting = best.sprint;
    ctx.playerSneaking = best.sneak;
    ctx.flashlightOn = best.torch;
    ctx.playerFloor = best.floor;
    ctx.observed = this.net ? observed : undefined;
    this.entity.update(dt, ctx);
  }

  /* ------------------------------- online ------------------------------- */

  private attachNet(net: NetSession) {
    this.remoteSpots = [];
    for (let i = 0; i < MAX_PLAYERS - 1; i++) {
      const sp = new THREE.SpotLight(0xfff3d6, 0, 22, 0.42, 0.5, 1.5);
      sp.castShadow = false;
      this.scene.add(sp, sp.target);
      this.remoteSpots.push(sp);
    }
    this.netHandler = (msg, from) => this.onNetMessage(msg, from);
    net.onGame = this.netHandler;
    if (!net.isHost) net.send({ t: "ready" });
  }

  private onNetMessage(msg: GameMsg, from: number) {
    const net = this.net;
    if (!net || this.disposed) return;
    switch (msg.t) {
      case "p":
        if (net.isHost) this.applyRemoteSnap({ ...msg.p, id: from });
        break;
      case "snap": {
        if (net.isHost) break;
        const seen = new Set<number>();
        for (const p of msg.ps) {
          if (p.id === net.myId) continue;
          seen.add(p.id);
          this.applyRemoteSnap(p);
        }
        for (const id of [...this.remotes.keys()]) if (!seen.has(id)) this.dropRemote(id);
        if (msg.e) this.entity.netApply(msg.e.st, msg.e.x, msg.e.y, msg.e.z, msg.e.h, msg.e.fl, msg.e.fr === 1);
        break;
      }
      case "act":
        if (net.isHost) this.applyAction(msg.kind, msg.i, from);
        break;
      case "ev":
        if (!net.isHost) this.applyEvent(msg.kind, msg.i, msg.by);
        break;
      case "kill":
        if (net.isHost) break;
        if (msg.id === net.myId) this.beginDeath();
        else this.toast(`${net.nameOf(msg.id)} WAS TAKEN`);
        break;
      case "ready":
        if (net.isHost) {
          net.sendTo(from, {
            t: "sync",
            pages: this.items.pages.flatMap((p, i) => (p.collected ? [i] : [])),
            waters: this.items.waters.flatMap((w, i) => (w.taken ? [i] : [])),
            door: this.items.exitOpen,
            awake: this.entity.state !== "dormant",
          });
        }
        break;
      case "sync":
        // Joined mid-run: catch the world up, quietly.
        for (const i of msg.pages) if (!this.items.pages[i]?.collected) this.items.collectPage(i);
        for (const i of msg.waters) if (!this.items.waters[i]?.taken) this.items.drinkWater(i);
        if (msg.door) this.items.openExit();
        this.pushHud(true);
        break;
      case "left":
        this.toast(`${net.nameOf(msg.id)} LEFT`);
        this.dropRemote(msg.id);
        break;
    }
  }

  private applyRemoteSnap(p: PlayerSnap) {
    const net = this.net!;
    const prev = this.remoteSnaps.get(p.id);
    if (prev && prev.st !== p.st && p.st === "won") this.toast(`${net.nameOf(p.id)} GOT OUT`);
    this.remoteSnaps.set(p.id, p);
    let av = this.remotes.get(p.id);
    if (!av) {
      const used = new Set([...this.remotes.values()].map((a) => a.spot));
      const spot = this.remoteSpots.find((s) => !used.has(s));
      if (!spot) return; // room is full
      av = new RemoteAvatar(net.nameOf(p.id), net.colorOf(p.id), spot);
      this.remotes.set(p.id, av);
      this.scene.add(av.root);
    }
    av.apply(p);
  }

  private dropRemote(id: number) {
    this.remotes.get(id)?.dispose();
    this.remotes.delete(id);
    this.remoteSnaps.delete(id);
  }

  private updateRemotes(dt: number) {
    for (const av of this.remotes.values()) av.update(dt, this.player.pos.y);
  }

  private netTick(dt: number) {
    const net = this.net;
    if (!net || net.closed) return;
    this.netTimer -= dt;
    if (this.netTimer > 0) return;
    this.netTimer = 1 / NET_HZ;
    const me = this.localSnap();
    if (net.isHost) {
      const ps = [me, ...this.remoteSnaps.values()];
      net.send({ t: "snap", ps, e: this.entity.netSnapshot() });
    } else {
      net.send({ t: "p", p: me });
    }
  }

  private localSnap(): PlayerSnap {
    const p = this.player;
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    return {
      id: this.myId,
      x: r2(p.pos.x),
      z: r2(p.pos.z),
      y: r2(p.pos.y),
      fl: p.floor,
      hy: r2(p.head.y ? p.head.y - p.pos.y : 1.62),
      yaw: r3(p.yaw),
      pitch: r3(p.pitch),
      ty: r3(Math.atan2(-p.aimDir.x, -p.aimDir.z)),
      tp: r3(Math.asin(Math.max(-1, Math.min(1, p.aimDir.y)))),
      v: r2(p.speed),
      f: p.flashlightOn ? 1 : 0,
      s: p.sneaking ? 1 : 0,
      r: p.sprinting ? 1 : 0,
      vr: p.vr ? 1 : 0,
      st: this.state,
    };
  }

  /* --------------------------- light orchestra --------------------------- */

  private updateFixtures(t: number, dt: number) {
    // Only the storeys actually in the scene — a batten three floors up has
    // nothing to light and nothing to be seen by.
    const fixtures = this.building.floors[this.player.floor].fixtures;
    const playerPos = this.player.pos;
    const entityActive = this.entity.state !== "dormant";

    // Random ambient events. Two flavors:
    //  - choke: a nearby light strangles for a few seconds (scare)
    //  - flare: a DEAD light down some corridor sputters alive, then dies
    //    again (lure — something to walk toward)
    this.nextAmbientEvent -= dt;
    if (this.nextAmbientEvent <= 0 && this.state === "playing") {
      this.nextAmbientEvent = randRange(Math.random, 16, 38);
      if (this.entity.state !== "chase") {
        const wantFlare = Math.random() < 0.45;
        const dead = wantFlare
          ? fixtures.filter((f) => {
              if (f.state !== "off") return false;
              const d = f.pos.distanceToSquared(playerPos);
              return d > 100 && d < 484; // 10-22m: visible, not adjacent
            })
          : [];
        if (dead.length > 0) {
          const f = dead[Math.floor(Math.random() * dead.length)];
          this.fixtureFlare.set(f.index, 4.5 + Math.random() * 3);
          this.audio.buzz();
        } else {
          const near = fixtures.filter(
            (f) => f.state === "on" && f.pos.distanceToSquared(playerPos) < 169,
          );
          if (near.length > 0) {
            const f = near[Math.floor(Math.random() * near.length)];
            this.fixtureBurst.set(f.index, 2.5 + Math.random() * 2);
            this.audio.zap();
            this.fearSpike = Math.min(1, this.fearSpike + 0.12);
          }
        }
      }
    }

    // Kept as a reusable insertion-sorted top-N rather than "collect every
    // candidate into fresh objects, then sort". At 60fps the old version
    // handed the collector a few thousand short-lived objects a second, and
    // the resulting pauses landed as exactly the stutter you feel walking.
    const slots = this.lightSlots;
    let slotCount = 0;
    this.nearestLitSq = Infinity;

    const floorY = this.building.floors[this.player.floor].baseY;
    for (const f of fixtures) {
      // Fixture positions are storey-local; lift them to compare with the
      // player, who lives in world space now that the building has height.
      const dy = f.pos.y + floorY - playerPos.y;
      const ddx = f.pos.x - playerPos.x;
      const ddz = f.pos.z - playerPos.z;
      const dSq = ddx * ddx + ddz * ddz + dy * dy;
      if (f.state !== "off" && dSq < this.nearestLitSq) this.nearestLitSq = dSq;
      if (dSq > 676) continue; // beyond fog (26m) — irrelevant this frame

      let mult: number;
      switch (f.state) {
        case "off":
          mult = 0.006;
          break;
        case "flicker": {
          const n = Math.sin(t * 13 + f.phase * 7) + Math.sin(t * 31 + f.phase);
          mult = n > 0.4 ? 1 : n > -0.6 ? 0.45 : 0.05;
          break;
        }
        default:
          mult = 0.97 + Math.sin(t * 40 + f.phase) * 0.03;
      }

      // Flare events: a dead panel arcs back to life, stuttering.
      const flare = this.fixtureFlare.get(f.index);
      if (flare !== undefined) {
        if (flare <= 0) this.fixtureFlare.delete(f.index);
        else {
          this.fixtureFlare.set(f.index, flare - dt);
          // bangs on like a real tube, stutters, then sputters out
          const n = Math.sin(t * 19 + f.phase) + Math.sin(t * 47 + f.phase * 3);
          const dieOff = Math.min(1, flare * 1.2);
          mult = Math.max(mult, (n > -0.3 ? 0.9 : 0.12) * dieOff);
        }
      }

      // Burst events override.
      const burst = this.fixtureBurst.get(f.index);
      if (burst !== undefined) {
        if (burst <= 0) this.fixtureBurst.delete(f.index);
        else {
          this.fixtureBurst.set(f.index, burst - dt);
          mult *= Math.random() < 0.45 ? 0.08 : 0.7;
        }
      }

      // The entity smothers light around it.
      if (entityActive) {
        const dEntSq = f.pos.distanceToSquared(this.entity.pos);
        if (dEntSq < 64) {
          const aura = 1 - Math.sqrt(dEntSq) / 8;
          f.aura += (aura - f.aura) * Math.min(1, dt * 6);
        } else {
          f.aura += (0 - f.aura) * Math.min(1, dt * 3);
        }
        if (f.aura > 0.01) {
          const strangle = Math.random() < f.aura * 0.7 ? 0.06 : 1 - f.aura * 0.75;
          mult *= strangle;
        }
      }

      // Update instanced panel color only when it changed noticeably.
      if (Math.abs(mult - this.fixtureMult[f.index]) > 0.025) {
        this.fixtureMult[f.index] = mult;
        f.owner.setFixtureColor(
          f.localIndex,
          f.base[0] * mult,
          f.base[1] * mult,
          f.base[2] * mult,
        );
      }

      if (mult > 0.04 && (f.state !== "off" || this.fixtureFlare.has(f.index))) {
        // Insert into the nearest-N list; anything farther than the current
        // worst is dropped without touching memory.
        if (slotCount < POOL_SIZE || dSq < slots[slotCount - 1].d) {
          let at = Math.min(slotCount, POOL_SIZE - 1);
          while (at > 0 && slots[at - 1].d > dSq) {
            const prev = slots[at - 1];
            const cur = slots[at];
            cur.f = prev.f;
            cur.d = prev.d;
            cur.mult = prev.mult;
            at--;
          }
          const s = slots[at];
          s.f = f;
          s.d = dSq;
          s.mult = mult;
          if (slotCount < POOL_SIZE) slotCount++;
        }
      }
    }

    // Assign the real point lights to the nearest glowing fixtures.
    for (let i = 0; i < POOL_SIZE; i++) {
      const light = this.lightPool[i];
      if (i < slotCount && i < this.poolActive) {
        const c = slots[i];
        const f = c.f!;
        light.position.set(f.pos.x, f.owner.baseY + f.pos.y - 0.18, f.pos.z);
        light.intensity = 6.4 * c.mult;
        // light color tracks the panel so anomaly zones wash the room
        light.color.setRGB(f.base[0] * 0.53, f.base[1] * 0.53, f.base[2] * 0.54);
      } else {
        light.intensity = 0;
      }
    }

    this.updateStairLights();

    // Entity interference with the flashlight.
    if (entityActive) {
      const d = this.entity.pos.distanceTo(playerPos);
      this.player.flashlightInterference = d < 9 ? (1 - d / 9) * 0.85 : 0;
    }
  }

  /**
   * Light the two nearest landings when the player is in or at the shaft,
   * and switch off entirely otherwise so they cost nothing on a normal floor.
   */
  private updateStairLights() {
    const p = this.player.pos;
    const near = this.building.stair.contains(p.x, p.z) ||
      this.building.stair.doorwayDistanceSq(p.x, p.z) < 36;
    if (!near) {
      for (const l of this.stairLights) l.intensity = 0;
      return;
    }
    let bestA = -1, bestB = -1;
    let dA = Infinity, dB = Infinity;
    for (let i = 0; i < this.stairLightPositions.length; i++) {
      const d = this.stairLightPositions[i].distanceToSquared(p);
      if (d < dA) { dB = dA; bestB = bestA; dA = d; bestA = i; }
      else if (d < dB) { dB = d; bestB = i; }
    }
    const pick = [bestA, bestB];
    for (let i = 0; i < this.stairLights.length; i++) {
      const idx = pick[i];
      if (idx >= 0) {
        this.stairLights[i].position.copy(this.stairLightPositions[idx]);
        this.stairLights[i].intensity = 5.4;
      } else {
        this.stairLights[i].intensity = 0;
      }
    }
  }

  /* ----------------------------- fear/audio ----------------------------- */

  private get beat(): number {
    return Math.pow(Math.max(0, Math.sin(this.beatPhase)), 6);
  }

  private updateFearAndAudio(dt: number) {
    const playerPos = this.player.pos;

    // Darkness factor — nearest live light, computed in the fixture pass.
    const nearestLit = Math.sqrt(this.nearestLitSq);
    let dark = Math.min(1, Math.max(0, (nearestLit - 5) / 13));
    if (this.player.flashlightOn) dark = Math.min(dark, 0.55);

    // Entity factor.
    const eDist = this.entity.state === "dormant"
      ? Infinity
      : this.entity.pos.distanceTo(playerPos);
    let entityFear = 0;
    switch (this.entity.state) {
      case "roam": entityFear = Math.max(0, 1 - eDist / 40) * 0.3; break;
      case "stalk": entityFear = 0.4 + Math.max(0, 1 - eDist / 30) * 0.3; break;
      case "search": entityFear = 0.45; break;
      // (online it may be chasing someone else across the maze)
      case "chase": entityFear = this.net && eDist > 30 ? 0.45 : 0.95; break;
    }
    if (eDist < 8) entityFear = Math.max(entityFear, 0.8);

    this.fearSpike = Math.max(0, this.fearSpike - dt * 0.25);
    const target = Math.min(1, dark * 0.35 + entityFear + this.fearSpike * 0.5);
    const rate = target > this.fear ? 1.6 : 0.13;
    this.fear += (target - this.fear) * Math.min(1, dt * rate);

    this.glitch = Math.max(0, this.glitch - dt * 2.2);
    if (eDist < 10) this.glitch = Math.max(this.glitch, (1 - eDist / 10) * 0.25);

    this.beatPhase += dt * Math.PI * 2 * (0.95 + this.fear * 1.25);

    if (this.audio.ready) {
      const camDir = this.player.camera.getWorldDirection(this.vCamDir);
      const toEntity = this.vA.subVectors(this.entity.pos, playerPos).normalize();
      const right = this.vB.crossVectors(camDir, UP).normalize();
      this.audio.setParams({
        fear: this.fear,
        humProximity: Math.max(0, 1 - nearestLit / 11),
        entityDist: eDist,
        entityPan: isFinite(eDist) ? toEntity.dot(right) : 0,
        chasing: this.entity.state === "chase" && (!this.net || eDist < 30),
      });
      this.audio.update(dt);
    }
  }

  /* ------------------------------ minimap ------------------------------ */

  /**
   * Wall/pillar layout for the minimap, one set per storey — built once, no
   * maze changes mid-run. The HUD is handed whichever storey you are on.
   */
  private buildMinimapGeometry() {
    for (const lvl of this.building.floors) {
      const { walls, pillars } = this.minimapForLevel(lvl);
      this.minimapWallsByFloor.push(walls);
      this.minimapPillarsByFloor.push(pillars);
    }
    this.minimapWalls = this.minimapWallsByFloor[0];
    this.minimapPillars = this.minimapPillarsByFloor[0];
  }

  private minimapForLevel(lvl: Building["floors"][number]) {
    const S = lvl.size;
    const half = CELL / 2;
    const walls: number[] = [];
    for (let z = 0; z < S; z++) {
      for (let x = 0; x <= S; x++) {
        if (!lvl.hasWallV(x, z)) continue;
        const wx = lvl.worldX(x) - half;
        walls.push(wx, lvl.worldZ(z) - half, wx, lvl.worldZ(z) + half);
      }
    }
    for (let x = 0; x < S; x++) {
      for (let z = 0; z <= S; z++) {
        if (!lvl.hasWallH(x, z)) continue;
        const wz = lvl.worldZ(z) - half;
        walls.push(lvl.worldX(x) - half, wz, lvl.worldX(x) + half, wz);
      }
    }
    const pillars: number[] = [];
    for (let z = 0; z < S; z++) {
      for (let x = 0; x < S; x++) {
        if (lvl.cell(x, z) === PILLAR) pillars.push(lvl.worldX(x), lvl.worldZ(z));
      }
    }
    return {
      walls: new Float32Array(walls),
      pillars: new Float32Array(pillars),
    };
  }

  /* ------------------------------- HUD ------------------------------- */

  private pushHud(force = false) {
    void force;
    const active: string[] = [];
    if (this.cheats.god) active.push("GOD");
    if (this.cheats.noclip) active.push("NOCLIP");
    if (this.cheats.fullbright) active.push("BRIGHT");
    if (this.cheats.freeze) active.push("FROZEN");
    if (this.cheats.map) active.push("MAP");
    this.callbacks.onHud({
      pages: this.items.collected,
      totalPages: TOTAL_PAGES,
      stamina: this.player.stamina,
      prompt: this.lastPrompt,
      objective: !this.items.allCollected
        ? `COLLECT THE PAGES — ${this.items.collected}/${TOTAL_PAGES}`
        : this.items.exitOpen
          ? "GET OUT"
          : "FIND THE EXIT DOOR",
      flashlight: this.player.flashlightOn,
      sneaking: this.player.sneaking,
      cheats: active.length > 0 ? active.join(" · ") : null,
      mapCheat: this.cheats.map,
      net: this.netStatus(),
      floor: this.player.floor,
      floorCount: FLOOR_COUNT,
    });
    if (this.player.vr) {
      const objective = !this.items.allCollected
        ? "COLLECT THE PAGES"
        : this.items.exitOpen ? "GET OUT" : "FIND THE EXIT DOOR";
      if (objective !== this.lastObjectiveKind) {
        this.lastObjectiveKind = objective;
        this.vr.hud.show(
          objective === "COLLECT THE PAGES"
            ? ["OBJECTIVE", "COLLECT THE 8 PAGES", "POINT THE TORCH + PULL THE TRIGGER"]
            : objective === "FIND THE EXIT DOOR"
              ? ["ALL PAGES FOUND", "A DOOR HAS UNLOCKED SOMEWHERE"]
              : ["THE DOOR IS OPEN", "RUN"],
          5,
        );
      }
      const net = this.netStatus();
      this.vr.hud.setStatus({
        lines: [
          { text: objective, bold: true },
          { text: `PAGES ${this.items.collected}/${TOTAL_PAGES} · ${this.player.floor === 0 ? "GROUND" : `FLOOR ${this.player.floor}`}` },
          { text: `TORCH ${this.player.flashlightOn ? "ON" : "OFF"}  [A]` },
          { text: `SNEAK ${this.player.sneaking ? "ON" : "OFF"}  [X]` },
          ...(net ? [{ text: net, color: "rgba(160,220,255,0.85)" }] : []),
        ],
        bar: this.player.stamina,
        barColor: this.player.stamina < 0.25 ? "#e06060" : "#f0dca8",
      });
    }
    const floor = this.player.floor;
    this.callbacks.onMinimap({
      halfExtent: (this.building.floors[floor].size / 2) * CELL,
      walls: this.minimapWallsByFloor[floor],
      pillars: this.minimapPillarsByFloor[floor],
      player: { x: this.player.pos.x, z: this.player.pos.z, yaw: this.player.yaw },
      // Only what is on this storey — a marker for a page one floor up would
      // just send you walking into a wall.
      pages: this.items.pages
        .filter((p) => p.floor === floor)
        .map((p) => ({ x: p.basePos.x, z: p.basePos.z, collected: p.collected })),
      exit: {
        x: this.building.exit.doorPos.x,
        z: this.building.exit.doorPos.z,
        open: this.items.exitOpen,
        onThisFloor: floor === 0,
      },
      stair: this.building.stair.doorwayWorld(),
      floor,
      floorCount: FLOOR_COUNT,
      entity: this.entity.state === "dormant" || this.entity.floor !== floor
        ? null
        : { x: this.entity.pos.x, z: this.entity.pos.z },
    });
  }

  private netStatus(): string | null {
    const net = this.net;
    if (!net) return null;
    if (net.closed) return "OFFLINE";
    let taken = this.state === "dead" || this.state === "dying" ? 1 : 0;
    let out = this.state === "won" ? 1 : 0;
    for (const s of this.remoteSnaps.values()) {
      if (s.st === "dead" || s.st === "dying") taken++;
      else if (s.st === "won") out++;
    }
    const parts = [`ROOM ${net.code}`, `${net.players.length} IN ROOM`];
    if (taken) parts.push(`${taken} TAKEN`);
    if (out) parts.push(`${out} OUT`);
    return parts.join(" · ");
  }

  /* ----------------------------- teardown ----------------------------- */

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    if (this.net && this.net.onGame === this.netHandler) this.net.onGame = null;
    for (const id of [...this.remotes.keys()]) this.dropRemote(id);
    this.vr.dispose();
    if (this.pendingLock !== null) clearTimeout(this.pendingLock);
    this.detachInput?.();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.audio.dispose();
    this.fx.dispose();
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          for (const key of Object.keys(m)) {
            const v = (m as unknown as Record<string, unknown>)[key];
            if (v instanceof THREE.Texture) v.dispose();
          }
          m.dispose();
        }
      }
    });
    this.renderer.dispose();
  }
}
