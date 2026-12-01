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
    const bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#081923");
    bg.addColorStop(1, "#040b10");
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "rgba(80,200,255,0.035)";
    for (let y = 0; y < H; y += 4) g.fillRect(0, y, W, 1);

    // header
    g.textBaseline = "middle";
    g.fillStyle = "#e8c040";
    g.fillRect(40, 84, 220, 4);
    g.font = "bold 44px monospace";
    g.textAlign = "left";
    g.shadowColor = "rgba(232,192,64,0.6)";
    g.shadowBlur = 12;
    g.fillText("SUPPLY TERMINAL", 40, 50);
    g.textAlign = "right";
    g.fillStyle = "#ffd76a";
    g.fillText(`◆ ${v.scrap}`, W - 40, 50);
    g.shadowBlur = 0;

    for (const r of ROWS) {
      const def = STRUCTURES[r.kind];
      const afford = v.scrap >= def.cost;
      const hot = hk === r.kind;
      clipped(g, r.x, r.y, r.w, r.h, 16);
      g.fillStyle = hot ? "rgba(232,192,64,0.22)" : "rgba(120,200,255,0.05)";
      g.fill();
      g.strokeStyle = hot ? "#e8c040" : "rgba(120,200,255,0.25)";
      g.lineWidth = hot ? 4 : 2;
      g.stroke();
      // icon tile
      clipped(g, r.x + 14, r.y + 12, 72, 72, 10);
      g.fillStyle = afford ? "rgba(64,224,255,0.12)" : "rgba(255,255,255,0.04)";
      g.fill();
      drawIcon(g, r.kind, r.x + 50, r.y + 48, afford ? "#bfe9ff" : "#4c5d66");
      g.textAlign = "left";
      g.fillStyle = afford ? "#e8f8ff" : "#5d7380";
      g.font = "bold 38px monospace";
      g.fillText(def.name, r.x + 108, r.y + 32);
      g.font = "26px monospace";
      g.fillStyle = afford ? "rgba(191,233,255,0.65)" : "#4c5d66";
      g.fillText(def.blurb, r.x + 108, r.y + 70);
      g.textAlign = "right";
      g.font = "bold 40px monospace";
      g.fillStyle = afford ? "#ffd76a" : "#8a4040";
      g.fillText(`${def.cost}`, r.x + r.w - 24, r.y + 32);
      g.font = "22px monospace";
      g.fillStyle = "rgba(191,233,255,0.6)";
      g.fillText(v.inventory[r.kind] ? `IN BAG ×${v.inventory[r.kind]}` : afford ? "" : "NEED SCRAP", r.x + r.w - 24, r.y + 70);
    }

    const canStart = v.phase === "ready" || v.phase === "build";
    const hot = hk === "wave";
    clipped(g, WAVE_BTN.x, WAVE_BTN.y, WAVE_BTN.w, WAVE_BTN.h, 18);
    g.fillStyle = canStart ? (hot ? "rgba(255,80,60,0.42)" : "rgba(255,80,60,0.16)") : "rgba(255,255,255,0.04)";
    g.fill();
    g.strokeStyle = canStart ? (hot ? "#ff7060" : "rgba(255,112,96,0.55)") : "rgba(255,255,255,0.1)";
    g.lineWidth = hot ? 4 : 2;
    g.stroke();
    g.textAlign = "center";
    g.font = "bold 40px monospace";
    g.fillStyle = canStart ? "#ffc0b0" : "#556";
    if (canStart) {
      g.shadowColor = "rgba(255,80,60,0.7)";
      g.shadowBlur = hot ? 16 : 6;
    }
    g.fillText(
      canStart ? (v.phase === "ready" ? "▶ START WAVE 1" : `▶ START WAVE ${v.wave + 1} NOW`) : "WAVE IN PROGRESS",
      W / 2,
      WAVE_BTN.y + WAVE_BTN.h / 2,
    );
    g.shadowBlur = 0;

    if (!v.near) {
      g.fillStyle = "rgba(0,0,0,0.65)";
      g.fillRect(0, 96, W, ROWS[3].y + ROWS[3].h - 96);
      g.fillStyle = "#e8c040";
      g.font = "bold 40px monospace";
      g.fillText("STEP INTO THE YELLOW RING", W / 2, 330);
    }
    this.tex.needsUpdate = true;
  }
}

function clipped(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: number) {
  g.beginPath();
  g.moveTo(x + c, y);
  g.lineTo(x + w, y);
  g.lineTo(x + w, y + h - c);
  g.lineTo(x + w - c, y + h);
  g.lineTo(x, y + h);
  g.lineTo(x, y + c);
  g.closePath();
}

/** tiny vector pictograms of each defense */
function drawIcon(g: CanvasRenderingContext2D, kind: StructureKind, cx: number, cy: number, col: string) {
  g.save();
  g.translate(cx, cy);
  g.strokeStyle = col;
  g.fillStyle = col;
  g.lineWidth = 4;
  g.lineJoin = "round";
  if (kind === "barricade") {
    g.strokeRect(-24, -6, 48, 22);
    for (let i = 0; i < 4; i++) {
      g.beginPath();
      g.moveTo(-18 + i * 12, -6); g.lineTo(-15 + i * 12, -22); g.lineTo(-12 + i * 12, -6);
      g.fill();
    }
  } else if (kind === "turret") {
    g.strokeRect(-14, -14, 28, 20);
    g.fillRect(14, -10, 16, 4);
    g.fillRect(14, -2, 16, 4);
    g.beginPath(); g.moveTo(-18, 22); g.lineTo(0, 6); g.lineTo(18, 22); g.stroke();
  } else if (kind === "tesla") {
    g.beginPath(); g.ellipse(0, -18, 16, 6, 0, 0, Math.PI * 2); g.stroke();
    g.strokeRect(-5, -12, 10, 30);
    g.beginPath(); g.moveTo(-26, -24); g.lineTo(-16, -14); g.lineTo(-22, -10); g.lineTo(-12, 0); g.stroke();
    g.beginPath(); g.moveTo(26, -24); g.lineTo(16, -14); g.lineTo(22, -10); g.lineTo(12, 0); g.stroke();
  } else {
    g.beginPath(); g.arc(0, 14, 26, Math.PI, 0); g.stroke();
    g.beginPath(); g.moveTo(0, -8); g.lineTo(8, 4); g.lineTo(0, 16); g.lineTo(-8, 4); g.closePath(); g.fill();
  }
  g.restore();
}

function inRect(x: number, y: number, r: { x: number; y: number; w: number; h: number }) {
  return x >= r.x && y >= r.y && x <= r.x + r.w && y <= r.y + r.h;
}
