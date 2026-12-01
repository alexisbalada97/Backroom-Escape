import * as THREE from "three";
import { SHOP_ORDER, STRUCTURES, StructureKind } from "./config";
import type { Phase } from "./world";

export type ShopAction = { t: "buy"; kind: StructureKind } | { t: "wave" };

interface ShopView {
  scrap: number;
  inventory: Record<StructureKind, number>;
  phase: Phase;
  near: boolean;
  hover: ShopAction | null;
  wave: number;
}

const W = 1024, H = 680;
const PANEL_W = 1.15, PANEL_H = (PANEL_W * H) / W;
/** button rects in canvas px: 4 items + the wave button */
const ROWS = SHOP_ORDER.map((kind, i) => ({ kind, x: 40, y: 110 + i * 112, w: W - 80, h: 96 }));
const WAVE_BTN = { x: 40, y: 568, w: W - 80, h: 84 };

const ICON: Record<StructureKind, string> = { barricade: "▤", turret: "◎", tesla: "ϟ", shield: "◠" };

/**
 * The supply terminal's screen: a real object in the world that you aim at
 * (crosshair on desktop, the blaster's laser in VR) and click/trigger. One
 * interaction model for both, and nothing to learn about menus in VR.
 */
export class ShopPanel {
  private canvas = document.createElement("canvas");
  private tex: THREE.CanvasTexture;
  private mesh: THREE.Mesh;
  private raycaster = new THREE.Raycaster();
  private key = "";
  hoverDist = 0;

  constructor(anchor: THREE.Object3D) {
    this.canvas.width = W;
    this.canvas.height = H;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(PANEL_W, PANEL_H),
      new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false }),
    );
    anchor.add(this.mesh);
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(PANEL_W + 0.08, PANEL_H + 0.08, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x23262b, metalness: 0.6, roughness: 0.4 }),
    );
    frame.position.z = -0.03;
    anchor.add(frame);
    this.raycaster.far = 6;
  }

  /** what (if anything) a ray from `origin` along `dir` is pointing at */
  hover(origin: THREE.Vector3, dir: THREE.Vector3): ShopAction | null {
    this.raycaster.set(origin, dir);
    const hit = this.raycaster.intersectObject(this.mesh, false)[0];
    if (!hit || !hit.uv) return null;
    this.hoverDist = hit.distance;
    const px = hit.uv.x * W, py = (1 - hit.uv.y) * H;
    for (const r of ROWS) if (inRect(px, py, r)) return { t: "buy", kind: r.kind };
    if (inRect(px, py, WAVE_BTN)) return { t: "wave" };
    return null;
  }

  setState(v: ShopView) {
    const hk = v.hover ? (v.hover.t === "buy" ? v.hover.kind : "wave") : "";
    const key = `${v.scrap}|${SHOP_ORDER.map((k) => v.inventory[k]).join(",")}|${v.phase}|${v.near}|${hk}|${v.wave}`;
    if (key === this.key) return;
    this.key = key;
    this.draw(v, hk);
  }

  private draw(v: ShopView, hk: string) {
    const g = this.canvas.getContext("2d")!;
    g.fillStyle = "#07131a";
    g.fillRect(0, 0, W, H);
    // scanlines
    g.fillStyle = "rgba(80,200,255,0.03)";
    for (let y = 0; y < H; y += 4) g.fillRect(0, y, W, 1);

    g.textBaseline = "middle";
    g.fillStyle = "#e8c040";
    g.font = "bold 44px monospace";
    g.textAlign = "left";
    g.fillText("SUPPLY TERMINAL", 40, 52);
    g.textAlign = "right";
    g.fillStyle = "#f0d070";
    g.fillText(`${v.scrap} SCRAP`, W - 40, 52);

    for (const r of ROWS) {
      const def = STRUCTURES[r.kind];
      const afford = v.scrap >= def.cost;
      const hot = hk === r.kind;
      g.fillStyle = hot ? "rgba(232,192,64,0.28)" : "rgba(255,255,255,0.05)";
      g.fillRect(r.x, r.y, r.w, r.h);
      g.strokeStyle = hot ? "#e8c040" : "rgba(120,200,255,0.25)";
      g.lineWidth = hot ? 4 : 2;
      g.strokeRect(r.x, r.y, r.w, r.h);
      g.textAlign = "left";
      g.fillStyle = afford ? "#bfe9ff" : "#5d7380";
      g.font = "bold 52px monospace";
      g.fillText(ICON[r.kind], r.x + 22, r.y + r.h / 2);
      g.font = "bold 38px monospace";
      g.fillText(def.name, r.x + 100, r.y + 32);
      g.font = "26px monospace";
      g.fillStyle = afford ? "rgba(191,233,255,0.7)" : "#4c5d66";
      g.fillText(def.blurb, r.x + 100, r.y + 70);
      g.textAlign = "right";
      g.font = "bold 38px monospace";
      g.fillStyle = afford ? "#f0d070" : "#8a4040";
      g.fillText(`${def.cost}`, r.x + r.w - 24, r.y + 32);
      g.font = "24px monospace";
      g.fillStyle = "rgba(191,233,255,0.6)";
      g.fillText(v.inventory[r.kind] ? `CARRYING ${v.inventory[r.kind]}` : "", r.x + r.w - 24, r.y + 70);
    }

    const canStart = v.phase === "ready" || v.phase === "build";
    const hot = hk === "wave";
    g.fillStyle = canStart ? (hot ? "rgba(255,80,60,0.4)" : "rgba(255,80,60,0.15)") : "rgba(255,255,255,0.04)";
    g.fillRect(WAVE_BTN.x, WAVE_BTN.y, WAVE_BTN.w, WAVE_BTN.h);
    g.strokeStyle = canStart ? (hot ? "#ff7060" : "rgba(255,112,96,0.5)") : "rgba(255,255,255,0.1)";
    g.lineWidth = hot ? 4 : 2;
    g.strokeRect(WAVE_BTN.x, WAVE_BTN.y, WAVE_BTN.w, WAVE_BTN.h);
    g.textAlign = "center";
    g.font = "bold 40px monospace";
    g.fillStyle = canStart ? "#ffb0a0" : "#556";
    g.fillText(
      canStart ? (v.phase === "ready" ? "START WAVE 1" : `START WAVE ${v.wave + 1} NOW`) : "WAVE IN PROGRESS",
      W / 2,
      WAVE_BTN.y + WAVE_BTN.h / 2,
    );

    if (!v.near) {
      g.fillStyle = "rgba(0,0,0,0.6)";
      g.fillRect(0, 90, W, ROWS[3].y + ROWS[3].h - 90);
      g.fillStyle = "#e8c040";
      g.font = "bold 40px monospace";
      g.fillText("STEP INTO THE YELLOW RING", W / 2, 330);
    }
    this.tex.needsUpdate = true;
  }
}

function inRect(x: number, y: number, r: { x: number; y: number; w: number; h: number }) {
  return x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h;
}
