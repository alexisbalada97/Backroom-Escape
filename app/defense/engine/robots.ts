import * as THREE from "three";
import type { Enemy } from "./world";
import type { EnemyKind } from "./config";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

/**
 * Robots drawn with instancing: every part of every robot type is ONE
 * InstancedMesh, so a 60-strong horde costs ~30 draw calls instead of 400.
 * That's the difference between a playable and an unplayable Quest 2.
 *
 * A robot is a list of parts hinged at pivots; per frame each part's
 * matrix = robot root × pivot × animated rotation × offset.
 */

type Anim = "none" | "legL" | "legR" | "armL" | "armR" | "aimR" | "head" | "rotor" | "legFL" | "legFR" | "legBL" | "legBR";

interface PartDef {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  pivot: [number, number, number];
  offset: [number, number, number];
  anim: Anim;
  /** tinted white on hit */
  flash?: boolean;
  /** below-the-knee parts: distance from the hip pivot down to the knee hinge */
  knee?: number;
}

interface KindDef {
  max: number;
  parts: PartDef[];
}

/** bevelled box: edges catch the light, which is most of what "not cheap" means */
const rbox = (w: number, h: number, d: number, r = 0.04) =>
  new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2));

/** panel seams + scratches, shared by every robot body (tinted per material) */
let panelTex: THREE.CanvasTexture | null = null;
function panels() {
  if (panelTex) return panelTex;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#d8d8d8";
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2600; i++) {
    const v = 190 + Math.random() * 60;
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }
  g.strokeStyle = "rgba(40,40,40,0.55)";
  g.lineWidth = 3;
  g.strokeRect(6, 6, 244, 244);
  g.beginPath();
  g.moveTo(6, 128); g.lineTo(250, 128);
  g.moveTo(128, 6); g.lineTo(128, 128);
  g.stroke();
  // rivets
  g.fillStyle = "rgba(60,60,60,0.8)";
  for (const [x, y] of [[18, 18], [238, 18], [18, 238], [238, 238], [18, 116], [238, 116]]) {
    g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill();
  }
  // scratches and grime
  g.strokeStyle = "rgba(255,255,255,0.35)";
  g.lineWidth = 1;
  for (let i = 0; i < 40; i++) {
    const x = Math.random() * 256, y = Math.random() * 256;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + (Math.random() - 0.5) * 40, y + (Math.random() - 0.5) * 12); g.stroke();
  }
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, "rgba(0,0,0,0)");
  gr.addColorStop(1, "rgba(40,25,10,0.35)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 256, 256);
  panelTex = new THREE.CanvasTexture(c);
  panelTex.colorSpace = THREE.SRGBColorSpace;
  return panelTex;
}

function metal(color: number, rough = 0.42) {
  return new THREE.MeshStandardMaterial({ color, metalness: 0.6, roughness: rough, map: panels() });
}
const JOINT = new THREE.MeshStandardMaterial({ color: 0x1d2024, metalness: 0.75, roughness: 0.38 });
function eyeMat(r = 1, g = 0.08, b = 0.05) {
  return new THREE.MeshStandardMaterial({
    color: 0x000000,
    emissive: new THREE.Color(r, g, b),
    emissiveIntensity: 2.6,
  });
}

/**
 * A bipedal machine: armored shins and forearms over dark joints, a chest
 * plate with a glowing core, a visor, shoulder pads, an antenna.
 */
function humanoid(scale: number, body: THREE.Material, plate: THREE.Material, eye: THREE.Material, bulk: number): PartDef[] {
  const s = scale, b = bulk;
  const hipX = 0.17 * b * s, shX = (0.35 * b + 0.12) * s;
  const P = (x: number, y: number, z: number): [number, number, number] => [x, y, z];
  const leg = (side: -1 | 1, anim: Anim): PartDef[] => [
    // thigh (dark joint)
    { geo: rbox(0.17 * b * s, 0.48 * s, 0.19 * b * s, 0.05 * s), mat: JOINT, pivot: P(side * hipX, 0.86 * s, 0), offset: P(0, -0.24 * s, 0), anim },
    // armored shin (hinged at the knee)
    { geo: rbox(0.22 * b * s, 0.46 * s, 0.26 * b * s, 0.06 * s), mat: body, pivot: P(side * hipX, 0.86 * s, 0), offset: P(0, -0.62 * s, 0.02 * s), anim, flash: true, knee: 0.44 * s },
    // foot
    { geo: rbox(0.22 * b * s, 0.09 * s, 0.36 * b * s, 0.03 * s), mat: JOINT, pivot: P(side * hipX, 0.86 * s, 0), offset: P(0, -0.82 * s, 0.07 * s), anim, knee: 0.44 * s },
  ];
  const arm = (side: -1 | 1, anim: Anim): PartDef[] => [
    // shoulder pad
    { geo: rbox(0.3 * b * s, 0.2 * s, 0.32 * b * s, 0.07 * s), mat: plate, pivot: P(side * shX, 1.55 * s, 0), offset: P(side * 0.03 * s, 0.04 * s, 0), anim, flash: true },
    // upper arm
    { geo: rbox(0.13 * b * s, 0.38 * s, 0.13 * b * s, 0.04 * s), mat: JOINT, pivot: P(side * shX, 1.55 * s, 0), offset: P(0, -0.22 * s, 0), anim },
    // armored forearm / fist
    { geo: rbox(0.2 * b * s, 0.44 * s, 0.2 * b * s, 0.06 * s), mat: body, pivot: P(side * shX, 1.55 * s, 0), offset: P(0, -0.58 * s, 0.03 * s), anim, flash: true },
  ];
  return [
    // pelvis + spine
    { geo: rbox(0.5 * b * s, 0.2 * s, 0.34 * b * s, 0.06 * s), mat: JOINT, pivot: P(0, 0.88 * s, 0), offset: P(0, 0, 0), anim: "none" },
    { geo: new THREE.CylinderGeometry(0.09 * s, 0.11 * s, 0.3 * s, 8), mat: JOINT, pivot: P(0, 1.03 * s, 0), offset: P(0, 0, 0), anim: "none" },
    // torso + chest plate + glowing core
    { geo: rbox(0.66 * b * s, 0.62 * s, 0.42 * b * s, 0.09 * s), mat: body, pivot: P(0, 1.38 * s, 0), offset: P(0, 0, 0), anim: "none", flash: true },
    { geo: rbox(0.5 * b * s, 0.36 * s, 0.1 * s, 0.04 * s), mat: plate, pivot: P(0, 1.44 * s, 0.21 * b * s), offset: P(0, 0, 0), anim: "none", flash: true },
    { geo: new THREE.CylinderGeometry(0.06 * s, 0.06 * s, 0.04 * s, 12).rotateX(Math.PI / 2), mat: eye, pivot: P(0, 1.42 * s, 0.27 * b * s), offset: P(0, 0, 0), anim: "none" },
    // head, visor, antenna
    { geo: rbox(0.34 * s, 0.3 * s, 0.34 * s, 0.08 * s), mat: body, pivot: P(0, 1.7 * s, 0), offset: P(0, 0.16 * s, 0), anim: "head", flash: true },
    { geo: rbox(0.3 * s, 0.07 * s, 0.06 * s, 0.025 * s), mat: eye, pivot: P(0, 1.7 * s, 0), offset: P(0, 0.18 * s, 0.16 * s), anim: "head" },
    { geo: new THREE.CylinderGeometry(0.008 * s, 0.012 * s, 0.26 * s, 5), mat: JOINT, pivot: P(0, 1.7 * s, 0), offset: P(0.11 * s, 0.42 * s, -0.06 * s), anim: "head" },
    ...leg(-1, "legL"),
    ...leg(1, "legR"),
    ...arm(-1, "armL"),
    ...arm(1, "armR"),
  ];
}

/** a crawler hauling a glowing red charge on its back */
function bomberParts(): PartDef[] {
  const shell = metal(0x7a1e18, 0.4);
  const charge = eyeMat(2.2, 0.25, 0.05);
  const leg = (pivot: [number, number, number], anim: Anim): PartDef => ({
    geo: rbox(0.07, 0.5, 0.07, 0.03), mat: JOINT, pivot, offset: [pivot[0] > 0 ? 0.25 : -0.25, -0.18, 0], anim,
  });
  return [
    { geo: rbox(0.55, 0.24, 0.66, 0.09), mat: shell, pivot: [0, 0.42, 0], offset: [0, 0, 0], anim: "none", flash: true },
    { geo: new THREE.SphereGeometry(0.24, 14, 10), mat: charge, pivot: [0, 0.68, -0.05], offset: [0, 0, 0], anim: "none" },
    { geo: new THREE.TorusGeometry(0.26, 0.03, 6, 18).rotateX(Math.PI / 2), mat: JOINT, pivot: [0, 0.66, -0.05], offset: [0, 0, 0], anim: "rotor" },
    leg([0.28, 0.42, 0.22], "legFR"),
    leg([-0.28, 0.42, 0.22], "legFL"),
    leg([0.28, 0.42, -0.22], "legBR"),
    leg([-0.28, 0.42, -0.22], "legBL"),
  ];
}

/** a walker chassis in olive with an arm cannon it raises to aim */
function gunnerParts(): PartDef[] {
  const parts = humanoid(1, metal(0x5d6b3e), metal(0x2c3326, 0.5), eyeMat(0.3, 1.4, 0.3), 1);
  for (const p of parts) if (p.anim === "armR") p.anim = "aimR";
  const shX = (0.35 + 0.12);
  parts.push(
    { geo: new THREE.CylinderGeometry(0.085, 0.1, 0.5, 12), mat: JOINT, pivot: [shX, 1.55, 0], offset: [0, -0.86, 0.03], anim: "aimR" },
    { geo: new THREE.TorusGeometry(0.075, 0.02, 6, 14).rotateX(Math.PI / 2), mat: eyeMat(0.3, 1.6, 0.3), pivot: [shX, 1.55, 0], offset: [0, -1.12, 0.03], anim: "aimR" },
  );
  return parts;
}

function buildKinds(): Record<EnemyKind, KindDef> {
  const crawlerBody = metal(0xc4a23a, 0.4);
  const crawlerShell = metal(0x2a2a2e, 0.35);
  // two-segment legs: a thigh reaching out and a shin stabbing down
  const crawlerLeg = (pivot: [number, number, number], anim: Anim): PartDef[] => {
    const sx = pivot[0] > 0 ? 1 : -1;
    return [
      { geo: rbox(0.36, 0.07, 0.07, 0.03), mat: JOINT, pivot, offset: [sx * 0.2, 0.06, 0], anim },
      { geo: rbox(0.07, 0.42, 0.07, 0.03), mat: crawlerBody, pivot, offset: [sx * 0.38, -0.14, 0], anim },
    ];
  };
  const drone = metal(0xd5dbe2, 0.3);
  return {
    crawler: {
      max: 70,
      parts: [
        { geo: rbox(0.62, 0.26, 0.78, 0.1), mat: crawlerBody, pivot: [0, 0.45, 0], offset: [0, 0, 0], anim: "none", flash: true },
        { geo: rbox(0.5, 0.14, 0.6, 0.07), mat: crawlerShell, pivot: [0, 0.6, -0.04], offset: [0, 0, 0], anim: "none", flash: true },
        { geo: rbox(0.36, 0.18, 0.22, 0.06), mat: crawlerShell, pivot: [0, 0.47, 0.42], offset: [0, 0, 0], anim: "none" },
        { geo: rbox(0.28, 0.05, 0.04, 0.02), mat: eyeMat(1.2, 0.55, 0.05), pivot: [0, 0.5, 0.535], offset: [0, 0, 0], anim: "none" },
        ...crawlerLeg([0.3, 0.45, 0.25], "legFR"),
        ...crawlerLeg([-0.3, 0.45, 0.25], "legFL"),
        ...crawlerLeg([0.3, 0.45, -0.25], "legBR"),
        ...crawlerLeg([-0.3, 0.45, -0.25], "legBL"),
      ],
    },
    walker: { max: 50, parts: humanoid(1, metal(0x9aa1a8), metal(0x3c4a58, 0.5), eyeMat(), 1) },
    drone: {
      max: 30,
      parts: [
        { geo: new THREE.SphereGeometry(0.34, 16, 12), mat: drone, pivot: [0, 0, 0], offset: [0, 0, 0], anim: "none", flash: true },
        { geo: new THREE.CylinderGeometry(0.42, 0.3, 0.12, 16), mat: JOINT, pivot: [0, 0, 0], offset: [0, -0.05, 0], anim: "none" },
        { geo: new THREE.TorusGeometry(0.62, 0.04, 6, 28), mat: JOINT, pivot: [0, 0.05, 0], offset: [0, 0, 0], anim: "rotor" },
        // four rotor blades on arms
        { geo: rbox(1.5, 0.03, 0.12, 0.015), mat: drone, pivot: [0, 0.12, 0], offset: [0, 0, 0], anim: "rotor" },
        { geo: rbox(0.12, 0.03, 1.5, 0.015), mat: drone, pivot: [0, 0.12, 0], offset: [0, 0, 0], anim: "rotor" },
        { geo: new THREE.SphereGeometry(0.11, 12, 8), mat: eyeMat(1.4, 0.06, 0.04), pivot: [0, -0.08, 0.3], offset: [0, 0, 0], anim: "none" },
        { geo: new THREE.CylinderGeometry(0.03, 0.03, 0.34, 6).rotateX(Math.PI / 2), mat: JOINT, pivot: [0, -0.2, 0.18], offset: [0, 0, 0], anim: "none" },
        // red searchlight cone under each drone (additive, one draw call for all of them)
        {
          geo: new THREE.ConeGeometry(0.9, 3.3, 20, 1, true),
          mat: new THREE.MeshBasicMaterial({
            color: 0xff2a18, transparent: true, opacity: 0.09, blending: THREE.AdditiveBlending,
            depthWrite: false, side: THREE.DoubleSide, fog: false,
          }),
          pivot: [0, -0.15, 0.1],
          offset: [0, -1.65, 0],
          anim: "none",
        },
      ],
    },
    brute: { max: 16, parts: humanoid(1.35, metal(0xb06a30), metal(0x2c2a28, 0.55), eyeMat(1, 0.3, 0.05), 1.6) },
    gunner: { max: 30, parts: gunnerParts() },
    bomber: { max: 30, parts: bomberParts() },
    titan: { max: 2, parts: humanoid(2.3, metal(0x3a3a44, 0.35), metal(0x8a1a1a, 0.4), eyeMat(1.6, 0.05, 0.05), 1.7) },
  };
}

export class RobotRenderer {
  private kinds: Record<EnemyKind, { def: KindDef; meshes: THREE.InstancedMesh[] }>;
  private m = new THREE.Matrix4();
  private root = new THREE.Matrix4();
  private tmp = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private v = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);
  private white = new THREE.Color();
  private base = new THREE.Color(1, 1, 1);

  constructor(scene: THREE.Scene, shadows: boolean) {
    const defs = buildKinds();
    this.kinds = {} as typeof this.kinds;
    for (const kind of Object.keys(defs) as EnemyKind[]) {
      const def = defs[kind];
      const meshes = def.parts.map((p) => {
        const im = new THREE.InstancedMesh(p.geo, p.mat, def.max);
        im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.count = 0;
        im.castShadow = shadows;
        im.frustumCulled = false; // instances span the arena
        if (p.flash) {
          for (let i = 0; i < def.max; i++) im.setColorAt(i, this.base);
        }
        scene.add(im);
        return im;
      });
      this.kinds[kind] = { def, meshes };
    }
  }

  setShadows(on: boolean) {
    for (const k of Object.values(this.kinds)) for (const m of k.meshes) m.castShadow = on;
  }

  update(enemies: Enemy[], time: number) {
    const counts: Record<EnemyKind, number> = { crawler: 0, walker: 0, drone: 0, brute: 0, titan: 0, gunner: 0, bomber: 0 };
    for (const e of enemies) {
      if (!e.alive) continue;
      const kind = e.def.kind;
      const K = this.kinds[kind];
      const idx = counts[kind];
      if (idx >= K.def.max) continue;
      counts[kind]++;

      // root: position + facing (+ a forward lunge while attacking)
      const atk = e.attacking ? Math.max(0, e.attackCd / e.def.attackEvery) : 0;
      const lunge = e.attacking ? Math.sin((1 - atk) * Math.PI) * 0.12 : 0;
      this.q.setFromAxisAngle(this.v.set(0, 1, 0), e.yaw);
      const bob = kind === "drone" ? 0 : Math.abs(Math.sin(e.phase)) * 0.04;
      this.root.compose(
        this.v.set(e.pos.x + Math.sin(e.yaw) * lunge, e.pos.y + bob, e.pos.z + Math.cos(e.yaw) * lunge),
        this.q,
        this.one,
      );

      const swing = Math.sin(e.phase) * 0.6;
      const flash = e.flash;
      this.white.setRGB(1 + flash * 4, 1 + flash * 4, 1 + flash * 4);

      K.def.parts.forEach((p, pi) => {
        let rx = 0, ry = 0, rz = 0;
        switch (p.anim) {
          case "legL": rx = swing; break;
          case "legR": rx = -swing; break;
          case "armL":
          case "armR":
            if (e.attacking) {
              // hammer down on the beat of the attack cooldown
              const side = p.anim === "armL" ? 0 : 0.5;
              rx = -1.9 + Math.sin(((1 - atk) + side) * Math.PI * 2) * 0.9;
            } else rx = (p.anim === "armL" ? -swing : swing) * 0.7;
            break;
          case "aimR": rx = e.attacking ? -1.5 : swing * 0.7; break;
          case "head": ry = Math.sin(time * 1.3 + e.id) * 0.25; break;
          case "rotor": ry = time * 14; break;
          case "legFL": case "legBR": rz = Math.sin(e.phase * 1.6) * 0.45; break;
          case "legFR": case "legBL": rz = -Math.sin(e.phase * 1.6) * 0.45; break;
        }
        this.e.set(rx, ry, rz, "YXZ");
        this.q.setFromEuler(this.e);
        this.m.compose(this.v.set(p.pivot[0], p.pivot[1], p.pivot[2]), this.q, this.one);
        if (p.knee) {
          // fold the shin back as the leg recovers forward
          const side = p.anim === "legL" ? 1 : -1;
          const bend = Math.max(0, side * Math.cos(e.phase)) * 0.95 * Math.min(1, e.def.speed / 2);
          this.tmp.makeTranslation(0, -p.knee, 0);
          this.m.multiply(this.tmp);
          this.m.multiply(this.tmp.makeRotationX(-bend));
          this.tmp.makeTranslation(p.offset[0], p.offset[1] + p.knee, p.offset[2]);
        } else {
          this.tmp.makeTranslation(p.offset[0], p.offset[1], p.offset[2]);
        }
        this.m.multiply(this.tmp).premultiply(this.root);
        const mesh = K.meshes[pi];
        mesh.setMatrixAt(idx, this.m);
        if (p.flash) mesh.setColorAt(idx, this.white);
      });
    }
    for (const kind of Object.keys(this.kinds) as EnemyKind[]) {
      const K = this.kinds[kind];
      for (const mesh of K.meshes) {
        mesh.count = counts[kind];
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
  }
}
