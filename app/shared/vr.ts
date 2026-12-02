import * as THREE from "three";

/**
 * WebXR plumbing for Meta Quest (and any headset with xr-standard
 * controllers): session lifecycle, controller input, haptics, a left hand
 * model and the in-headset HUD. The DOM HUD is invisible inside an
 * immersive session, so everything the player must read is drawn onto
 * canvas textures in the world.
 *
 *   Left stick    walk (head-relative) — push all the way to run
 *   Right stick   snap turn 30°
 *   Triggers      interact (pages, almond water, the door)
 *   A             torch on/off
 *   X             sneak toggle
 */

export interface VRInput {
  moveX: number;
  moveZ: number;
  snap: number; // radians to turn this frame (0 almost always)
  interact: boolean;
  torch: boolean;
  sneak: boolean;
}

type Hand = "left" | "right";

/** One controller's buttons. On Quest: a/b = A/B on the right, X/Y on the left. */
export interface VRHandState {
  connected: boolean;
  stickX: number;
  stickY: number;
  trigger: boolean;
  triggerDown: boolean;
  grip: boolean;
  gripDown: boolean;
  stick: boolean;
  stickDown: boolean;
  a: boolean;
  aDown: boolean;
  b: boolean;
  bDown: boolean;
}

function emptyHand(): VRHandState {
  return {
    connected: false, stickX: 0, stickY: 0,
    trigger: false, triggerDown: false, grip: false, gripDown: false,
    stick: false, stickDown: false, a: false, aDown: false, b: false, bDown: false,
  };
}

const SNAP = Math.PI / 6;

export class VRRig {
  readonly dolly = new THREE.Group();
  readonly hud: VRHud;
  session: XRSession | null = null;
  onGrip: ((hand: Hand, grip: THREE.Group | null) => void) | null = null;
  onSessionEnd: (() => void) | null = null;

  private grips: THREE.Group[] = [];
  private gripHand: (Hand | null)[] = [null, null];
  private leftHand: THREE.Group;
  private prev = new Map<string, boolean>();
  private snapArmed = true;
  private rawPrev = new Map<string, boolean>();
  private hands = { left: emptyHand(), right: emptyHand() };
  private input: VRInput = { moveX: 0, moveZ: 0, snap: 0, interact: false, torch: false, sneak: false };

  static async supported(): Promise<boolean> {
    try {
      const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
      return !!xr && (await xr.isSessionSupported("immersive-vr"));
    } catch {
      return false;
    }
  }

  constructor(
    private renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ) {
    scene.add(this.dolly);
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType("local-floor");
    // Quest 2 is a phone GPU driving two ~1832×1920 eyes at 72 Hz. Trade a
    // little sharpness for frame rate, and let the edges render coarser.
    renderer.xr.setFramebufferScaleFactor(0.85);

    for (let i = 0; i < 2; i++) {
      const grip = renderer.xr.getControllerGrip(i);
      grip.addEventListener("connected", (e) => {
        const src = (e as unknown as { data: XRInputSource }).data;
        const hand = src.handedness === "left" ? "left" : src.handedness === "right" ? "right" : null;
        this.gripHand[i] = hand;
        if (hand) this.onGrip?.(hand, grip);
      });
      grip.addEventListener("disconnected", () => {
        const hand = this.gripHand[i];
        this.gripHand[i] = null;
        if (hand) this.onGrip?.(hand, null);
      });
      this.dolly.add(grip);
      this.grips.push(grip);
    }

    this.leftHand = buildLeftHand();
    this.hud = new VRHud(camera);

    renderer.xr.addEventListener("sessionend", () => {
      this.session = null;
      this.leftHand.removeFromParent();
      this.onSessionEnd?.();
    });
  }

  /**
   * Games that move their own rig (instead of this.dolly) must carry the
   * controllers along: a grip outside the scene graph is never drawn, and
   * anything held in it — guns, hands, pointers — vanishes with it.
   */
  adoptGrips(parent: THREE.Object3D) {
    for (const g of this.grips) parent.add(g);
  }

  get active() {
    return this.session !== null;
  }

  grip(hand: Hand): THREE.Group | null {
    const i = this.gripHand.indexOf(hand);
    return i >= 0 ? this.grips[i] : null;
  }

  /**
   * Must be called synchronously from a click/tap handler — browsers only
   * open an immersive session from a user gesture.
   */
  enter(): Promise<boolean> {
    const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
    if (!xr) return Promise.resolve(false);
    let req: Promise<XRSession>;
    try {
      req = xr.requestSession("immersive-vr", {
        optionalFeatures: ["local-floor", "bounded-floor"],
      });
    } catch {
      return Promise.resolve(false);
    }
    return req
      .then(async (session) => {
        this.session = session;
        await this.renderer.xr.setSession(session);
        // Foveation must be set once the session's layer exists.
        this.renderer.xr.setFoveation(1);
        return true;
      })
      .catch(() => {
        this.session = null;
        return false;
      });
  }

  exit() {
    void this.session?.end().catch(() => {});
  }

  /** Attach the left hand + wrist HUD whenever a left grip appears. */
  attachLeft(grip: THREE.Group | null) {
    if (grip) grip.add(this.leftHand);
    else this.leftHand.removeFromParent();
    this.hud.setWristAnchor(grip);
  }

  /** Read both controllers. Edge-triggered buttons fire once per press. */
  poll(): VRInput {
    const inp = this.input;
    inp.moveX = 0;
    inp.moveZ = 0;
    inp.snap = 0;
    inp.interact = false;
    inp.torch = false;
    inp.sneak = false;
    const session = this.session;
    if (!session) return inp;

    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp) continue;
      // xr-standard: axes[2], axes[3] = thumbstick; buttons: 0 trigger,
      // 1 squeeze, 3 stick press, 4 A/X, 5 B/Y
      const ax = gp.axes.length >= 4 ? gp.axes[2] : gp.axes[0] ?? 0;
      const ay = gp.axes.length >= 4 ? gp.axes[3] : gp.axes[1] ?? 0;
      const pressed = (b: number) => gp.buttons[b]?.pressed === true;
      const edge = (b: number) => {
        const key = `${src.handedness}:${b}`;
        const now = pressed(b);
        const was = this.prev.get(key) ?? false;
        this.prev.set(key, now);
        return now && !was;
      };

      if (src.handedness === "left") {
        if (Math.hypot(ax, ay) > 0.15) {
          inp.moveX = ax;
          inp.moveZ = ay;
        }
        if (edge(4)) inp.sneak = true; // X
        if (edge(0)) inp.interact = true;
      } else if (src.handedness === "right") {
        // snap turn: one step per flick, re-armed at center
        if (this.snapArmed && Math.abs(ax) > 0.7) {
          inp.snap = ax > 0 ? -SNAP : SNAP;
          this.snapArmed = false;
        } else if (Math.abs(ax) < 0.3) {
          this.snapArmed = true;
        }
        if (edge(4)) inp.torch = true; // A
        if (edge(0)) inp.interact = true;
      }
    }
    return inp;
  }

  /**
   * Raw state of both controllers (for games with their own button map).
   * `*Down` fields are true only on the frame the button went down.
   */
  pollHands(): { left: VRHandState; right: VRHandState } {
    const out = this.hands;
    for (const h of [out.left, out.right]) {
      h.connected = false;
      h.stickX = h.stickY = 0;
      h.trigger = h.grip = h.a = h.b = h.stick = false;
      h.triggerDown = h.gripDown = h.aDown = h.bDown = h.stickDown = false;
    }
    const session = this.session;
    if (!session) return out;
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp || (src.handedness !== "left" && src.handedness !== "right")) continue;
      const h = out[src.handedness];
      h.connected = true;
      h.stickX = gp.axes.length >= 4 ? gp.axes[2] : gp.axes[0] ?? 0;
      h.stickY = gp.axes.length >= 4 ? gp.axes[3] : gp.axes[1] ?? 0;
      const btn = (i: number, key: string): [boolean, boolean] => {
        const now = gp.buttons[i]?.pressed === true;
        const k = `${src.handedness}:${key}`;
        const was = this.rawPrev.get(k) ?? false;
        this.rawPrev.set(k, now);
        return [now, now && !was];
      };
      [h.trigger, h.triggerDown] = btn(0, "t");
      [h.grip, h.gripDown] = btn(1, "g");
      [h.stick, h.stickDown] = btn(3, "s");
      [h.a, h.aDown] = btn(4, "a");
      [h.b, h.bDown] = btn(5, "b");
    }
    return out;
  }

  pulse(hand: Hand | "both", intensity: number, ms: number) {
    const session = this.session;
    if (!session) return;
    for (const src of session.inputSources) {
      if (hand !== "both" && src.handedness !== hand) continue;
      const act = src.gamepad?.hapticActuators?.[0] as
        | (GamepadHapticActuator & { pulse?: (v: number, d: number) => Promise<boolean> })
        | undefined;
      try {
        void act?.pulse?.(intensity, ms);
      } catch {
        /* no haptics */
      }
    }
  }

  dispose() {
    this.exit();
    this.hud.dispose();
  }
}

/* --------------------------------- HUD --------------------------------- */

export interface VRWristLine {
  text: string;
  /** CSS color, defaults to warm white */
  color?: string;
  bold?: boolean;
}

/** What the wrist card shows: a title + a few lines + an optional bar. */
export interface VRHudStatus {
  lines: VRWristLine[];
  /** 0..1, drawn under the lines (stamina, core health…) */
  bar?: number;
  barColor?: string;
}

/**
 * Two canvas panels:
 *  - a message strip floating low in front of your eyes (prompts, page
 *    text, toasts) — head-locked, so it is kept small and transient;
 *  - a "wrist" card hovering over the left controller with the objective,
 *    pages, stamina and room status — glance down to read it.
 */
export class VRHud {
  private msgCanvas = document.createElement("canvas");
  private msgTex: THREE.CanvasTexture;
  private msgMesh: THREE.Mesh;
  private wristCanvas = document.createElement("canvas");
  private wristTex: THREE.CanvasTexture;
  private wristMesh: THREE.Mesh;
  private wristAnchor: THREE.Object3D | null = null;

  private prompt: string | null = null;
  private message: string[] = [];
  private messageT = 0;
  private status: VRHudStatus | null = null;
  private msgDirty = true;
  private wristKey = "";
  private vA = new THREE.Vector3();
  private vB = new THREE.Vector3();

  constructor(private camera: THREE.Camera) {
    this.msgCanvas.width = 1024;
    this.msgCanvas.height = 384;
    this.msgTex = new THREE.CanvasTexture(this.msgCanvas);
    this.msgTex.colorSpace = THREE.SRGBColorSpace;
    this.msgMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.64, 0.24),
      hudMaterial(this.msgTex),
    );
    this.msgMesh.position.set(0, -0.2, -0.95);
    this.msgMesh.renderOrder = 999;
    this.msgMesh.visible = false;

    this.wristCanvas.width = 512;
    this.wristCanvas.height = 320;
    this.wristTex = new THREE.CanvasTexture(this.wristCanvas);
    this.wristTex.colorSpace = THREE.SRGBColorSpace;
    this.wristMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.16, 0.1),
      hudMaterial(this.wristTex),
    );
    this.wristMesh.renderOrder = 999;
    this.wristMesh.visible = false;
  }

  /** shown only while the headset is on */
  setActive(on: boolean, scene: THREE.Scene) {
    if (on) {
      this.camera.add(this.msgMesh);
      scene.add(this.wristMesh);
    } else {
      this.msgMesh.removeFromParent();
      this.wristMesh.removeFromParent();
    }
  }

  setWristAnchor(a: THREE.Object3D | null) {
    this.wristAnchor = a;
  }

  setPrompt(p: string | null) {
    if (p !== this.prompt) {
      this.prompt = p;
      this.msgDirty = true;
    }
  }

  show(lines: string[], seconds: number) {
    this.message = lines;
    this.messageT = seconds;
    this.msgDirty = true;
  }

  setStatus(s: VRHudStatus) {
    this.status = s;
  }

  update(dt: number) {
    if (this.messageT > 0) {
      this.messageT -= dt;
      if (this.messageT <= 0) {
        this.message = [];
        this.msgDirty = true;
      }
    }
    if (this.msgDirty) {
      this.msgDirty = false;
      this.drawMessage();
    }

    // Wrist card floats above the left controller, turned to face you.
    const a = this.wristAnchor;
    this.wristMesh.visible = !!a && !!this.status;
    if (a && this.status) {
      a.getWorldPosition(this.vA);
      this.wristMesh.position.set(this.vA.x, this.vA.y + 0.1, this.vA.z);
      this.camera.getWorldPosition(this.vB);
      this.wristMesh.lookAt(this.vB);
      const s = this.status;
      const key = `${s.lines.map((l) => l.text + (l.color ?? "")).join("|")}|${Math.round((s.bar ?? -1) * 40)}|${s.barColor}`;
      if (key !== this.wristKey) {
        this.wristKey = key;
        this.drawWrist(s);
      }
    }
  }

  private drawMessage() {
    const c = this.msgCanvas;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, c.width, c.height);
    const lines = [...this.message];
    const hasPrompt = !!this.prompt;
    if (!lines.length && !hasPrompt) {
      this.msgMesh.visible = false;
      return;
    }
    this.msgMesh.visible = true;
    g.textAlign = "center";
    g.textBaseline = "middle";
    if (lines.length) {
      const h = Math.min(300, 40 + lines.length * 44);
      panelPath(g, 40, 10, c.width - 80, h, 18);
      g.fillStyle = "rgba(8,12,16,0.85)";
      g.fill();
      g.strokeStyle = "rgba(160,220,255,0.3)";
      g.lineWidth = 2;
      g.stroke();
      g.fillStyle = "rgba(160,220,255,0.6)";
      g.fillRect(c.width / 2 - 60, 10, 120, 3);
      g.fillStyle = "rgba(255,240,205,0.95)";
      g.font = "34px monospace";
      lines.slice(0, 6).forEach((l, i) => {
        g.fillText(l, c.width / 2, 10 + 40 + i * 44, c.width - 120);
      });
    }
    if (hasPrompt) {
      g.font = "bold 40px monospace";
      g.lineWidth = 8;
      g.strokeStyle = "rgba(0,0,0,0.9)";
      g.strokeText(this.prompt!, c.width / 2, c.height - 40, c.width - 60);
      g.fillStyle = "#fff1c8";
      g.fillText(this.prompt!, c.width / 2, c.height - 40, c.width - 60);
    }
    this.msgTex.needsUpdate = true;
  }

  private drawWrist(s: VRHudStatus) {
    const c = this.wristCanvas;
    const g = c.getContext("2d")!;
    const W = c.width, H = c.height;
    g.clearRect(0, 0, W, H);
    // panel with clipped corners and an accent edge
    panelPath(g, 4, 4, W - 8, H - 8, 22);
    g.fillStyle = "rgba(6,12,18,0.9)";
    g.fill();
    g.strokeStyle = "rgba(120,220,255,0.35)";
    g.lineWidth = 3;
    g.stroke();
    g.fillStyle = s.barColor ?? "#40e0ff";
    g.fillRect(4, 26, 6, H - 52);
    g.textAlign = "left";
    g.textBaseline = "top";
    let y = 20;
    for (const l of s.lines.slice(0, 6)) {
      g.font = l.bold ? "bold 30px monospace" : "26px monospace";
      g.shadowColor = l.color ?? "rgba(255,240,200,0.6)";
      g.shadowBlur = l.bold ? 10 : 4;
      g.fillStyle = l.color ?? (l.bold ? "#f4fbff" : "rgba(220,240,255,0.85)");
      g.fillText(l.text, 28, y, W - 52);
      y += l.bold ? 46 : 38;
    }
    g.shadowBlur = 0;
    if (s.bar !== undefined) {
      // segmented, glowing — same language as the desktop HUD
      const segs = 24, by = H - 40, bw = W - 56, gap = 3;
      const sw = (bw - gap * (segs - 1)) / segs;
      const on = Math.round(Math.max(0, Math.min(1, s.bar)) * segs);
      for (let i = 0; i < segs; i++) {
        const x = 28 + i * (sw + gap);
        g.fillStyle = i < on ? s.barColor ?? "#40e0ff" : "rgba(255,255,255,0.1)";
        g.shadowColor = s.barColor ?? "#40e0ff";
        g.shadowBlur = i < on ? 8 : 0;
        g.beginPath();
        g.moveTo(x + 4, by); g.lineTo(x + sw + 4, by); g.lineTo(x + sw, by + 16); g.lineTo(x, by + 16);
        g.closePath();
        g.fill();
      }
      g.shadowBlur = 0;
    }
    this.wristTex.needsUpdate = true;
  }

  dispose() {
    this.msgMesh.removeFromParent();
    this.wristMesh.removeFromParent();
    for (const m of [this.msgMesh, this.wristMesh]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.msgTex.dispose();
    this.wristTex.dispose();
  }
}

function hudMaterial(map: THREE.Texture) {
  return new THREE.MeshBasicMaterial({
    map,
    transparent: true,
    depthTest: false, // never swallowed by a wall you're standing against
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
}

/** A plain, slightly curled left hand that sits on the left controller. */
function buildLeftHand(): THREE.Group {
  const skin = new THREE.MeshStandardMaterial({ color: 0xeee4d4, roughness: 0.62 });
  const cuffMat = new THREE.MeshStandardMaterial({ color: 0x2c3038, roughness: 0.95 });
  const g = new THREE.Group();
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.025, 0.09), skin);
  palm.position.set(0, 0, 0.01);
  g.add(palm);
  for (let i = 0; i < 4; i++) {
    const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.05, 4, 8), skin);
    f.rotation.x = Math.PI / 2 + 0.5;
    f.position.set(-0.027 + i * 0.018, -0.012, -0.055);
    g.add(f);
  }
  const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.011, 0.04, 4, 8), skin);
  thumb.position.set(0.045, -0.005, -0.005);
  thumb.rotation.set(Math.PI / 2, 0, -0.7);
  g.add(thumb);
  const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.04, 0.12, 12), cuffMat);
  wrist.rotation.x = Math.PI / 2;
  wrist.position.set(0, 0, 0.11);
  g.add(wrist);
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) o.castShadow = false;
  });
  return g;
}

/** rectangle with 45° clipped corners — the sci-fi panel shape */
function panelPath(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, cut: number) {
  g.beginPath();
  g.moveTo(x + cut, y);
  g.lineTo(x + w - cut, y);
  g.lineTo(x + w, y + cut);
  g.lineTo(x + w, y + h - cut);
  g.lineTo(x + w - cut, y + h);
  g.lineTo(x + cut, y + h);
  g.lineTo(x, y + h - cut);
  g.lineTo(x, y + cut);
  g.closePath();
}
