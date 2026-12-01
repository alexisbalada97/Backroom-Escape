import * as THREE from "three";

/**
 * Comfort / fit settings, per headset (saved in this browser). Everyone's
 * body, room and stomach are different — these are the knobs that matter.
 */
export interface Settings {
  /** snap (30°) or smooth turning on the right stick */
  smoothTurn: boolean;
  /** playing seated: lifts your view so you stand as tall as a standing player */
  seated: boolean;
  /** swap hands: blaster in the left, baton + grenades + shield in the right */
  leftHanded: boolean;
  /** holster height as a fraction of your eye height */
  holsterHeight: number;
  /** grenade throw multiplier on your real hand speed */
  throwPower: number;
}

export const DEFAULTS: Settings = {
  smoothTurn: false,
  seated: false,
  leftHanded: false,
  holsterHeight: 0.56,
  throwPower: 1.35,
};

const KEY = "reactor-siege:settings";

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    /* storage blocked */
  }
  return { ...DEFAULTS };
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked */
  }
}

export function tutorialDone(): boolean {
  try {
    return localStorage.getItem("reactor-siege:tutorial") === "done";
  } catch {
    return false;
  }
}

export function markTutorialDone() {
  try {
    localStorage.setItem("reactor-siege:tutorial", "done");
  } catch {
    /* storage blocked */
  }
}

/* --------------------------------- panel --------------------------------- */

export type SettingsAction =
  | { t: "toggle"; key: "smoothTurn" | "seated" | "leftHanded" }
  | { t: "step"; key: "holsterHeight" | "throwPower"; dir: 1 | -1 }
  | { t: "tutorial" };

const W = 640, H = 560;
const PW = 0.72, PH = (PW * H) / W;

interface Row { label: string; action: SettingsAction | null; minus?: SettingsAction; plus?: SettingsAction; y: number }

const ROWS: Row[] = [
  { label: "TURNING", action: { t: "toggle", key: "smoothTurn" }, y: 90 },
  { label: "SEATED MODE", action: { t: "toggle", key: "seated" }, y: 160 },
  { label: "LEFT-HANDED", action: { t: "toggle", key: "leftHanded" }, y: 230 },
  { label: "HOLSTER HEIGHT", action: null, minus: { t: "step", key: "holsterHeight", dir: -1 }, plus: { t: "step", key: "holsterHeight", dir: 1 }, y: 300 },
  { label: "THROW POWER", action: null, minus: { t: "step", key: "throwPower", dir: -1 }, plus: { t: "step", key: "throwPower", dir: 1 }, y: 370 },
  { label: "REPLAY TUTORIAL", action: { t: "tutorial" }, y: 450 },
];

/** a second screen on the terminal's side: point + trigger, like the shop */
export class SettingsPanel {
  private canvas = document.createElement("canvas");
  private tex: THREE.CanvasTexture;
  readonly mesh: THREE.Mesh;
  private raycaster = new THREE.Raycaster();
  private key = "";
  hoverDist = 0;

  constructor(parent: THREE.Object3D) {
    this.canvas.width = W;
    this.canvas.height = H;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false }));
    // on the kiosk's right flank, angled toward the player
    this.mesh.position.set(1.05, 1.45, 0.05);
    this.mesh.rotation.y = -0.45;
    parent.add(this.mesh);
    // a dark bezel + a post down to the kiosk, so it reads as hardware
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(PW + 0.06, PH + 0.06, 0.04),
      new THREE.MeshStandardMaterial({ color: 0x23262b, metalness: 0.6, roughness: 0.4 }),
    );
    frame.position.z = -0.025;
    const post = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.9, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.6, roughness: 0.5 }),
    );
    post.position.set(0, -PH / 2 - 0.45, -0.04);
    this.mesh.add(frame, post);
    this.raycaster.far = 6;
  }

  hover(origin: THREE.Vector3, dir: THREE.Vector3): SettingsAction | null {
    this.raycaster.set(origin, dir);
    const hit = this.raycaster.intersectObject(this.mesh, false)[0];
    if (!hit || !hit.uv) return null;
    this.hoverDist = hit.distance;
    const px = hit.uv.x * W, py = (1 - hit.uv.y) * H;
    for (const r of ROWS) {
      if (py < r.y - 28 || py > r.y + 28) continue;
      if (r.action && px > 30 && px < W - 30) return r.action;
      if (r.minus && px > W - 230 && px < W - 160) return r.minus;
      if (r.plus && px > W - 100 && px < W - 30) return r.plus;
    }
    return null;
  }

  draw(s: Settings, hover: SettingsAction | null) {
    const hk = hover ? JSON.stringify(hover) : "";
    const key = JSON.stringify(s) + hk;
    if (key === this.key) return;
    this.key = key;
    const g = this.canvas.getContext("2d")!;
    g.fillStyle = "#06121a";
    g.fillRect(0, 0, W, H);
    g.strokeStyle = "rgba(120,220,255,0.35)";
    g.lineWidth = 3;
    g.strokeRect(4, 4, W - 8, H - 8);
    g.fillStyle = "#9fe8ff";
    g.font = "bold 34px monospace";
    g.textBaseline = "middle";
    g.textAlign = "left";
    g.fillText("COMFORT & FIT", 30, 40);
    for (const r of ROWS) {
      const hot = (a?: SettingsAction) => !!a && hk === JSON.stringify(a);
      if (hot(r.action ?? undefined)) {
        g.fillStyle = "rgba(232,192,64,0.2)";
        g.fillRect(24, r.y - 28, W - 48, 56);
      }
      g.textAlign = "left";
      g.fillStyle = "#e8f8ff";
      g.font = "26px monospace";
      g.fillText(r.label, 34, r.y);
      g.textAlign = "right";
      g.font = "bold 26px monospace";
      if (r.action?.t === "toggle") {
        const k = r.action.key;
        const val = k === "smoothTurn" ? (s.smoothTurn ? "SMOOTH" : "SNAP 30°") : s[k] ? "ON" : "OFF";
        g.fillStyle = s[k] ? "#7fffb0" : "#ffd76a";
        g.fillText(val, W - 34, r.y);
      } else if (r.action?.t === "tutorial") {
        g.fillStyle = "#ffd76a";
        g.fillText("▶", W - 34, r.y);
      } else if (r.minus && r.plus) {
        const k = r.minus.t === "step" ? r.minus.key : "throwPower";
        const val = k === "holsterHeight" ? `${Math.round(s.holsterHeight * 100)}%` : `×${s.throwPower.toFixed(2)}`;
        for (const [a, x, lbl] of [[r.minus, W - 195, "−"], [r.plus, W - 65, "+"]] as const) {
          g.fillStyle = hot(a) ? "rgba(232,192,64,0.45)" : "rgba(120,200,255,0.12)";
          g.fillRect(x - 35, r.y - 24, 70, 48);
          g.textAlign = "center";
          g.fillStyle = "#e8f8ff";
          g.fillText(lbl, x, r.y);
        }
        g.textAlign = "center";
        g.fillStyle = "#ffd76a";
        g.fillText(val, W - 130, r.y);
      }
    }
    g.textAlign = "left";
    g.font = "18px monospace";
    g.fillStyle = "rgba(200,230,255,0.5)";
    g.fillText("saved on this headset", 34, H - 30);
    this.tex.needsUpdate = true;
  }
}

export function applyAction(s: Settings, a: SettingsAction): Settings {
  const n = { ...s };
  if (a.t === "toggle") n[a.key] = !n[a.key];
  else if (a.t === "step") {
    if (a.key === "holsterHeight") n.holsterHeight = Math.min(0.72, Math.max(0.4, +(n.holsterHeight + a.dir * 0.03).toFixed(2)));
    else n.throwPower = Math.min(2.2, Math.max(0.8, +(n.throwPower + a.dir * 0.15).toFixed(2)));
  }
  return n;
}
