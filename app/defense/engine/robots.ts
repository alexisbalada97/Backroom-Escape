import * as THREE from "three";
import type { Enemy } from "./world";
import type { EnemyKind } from "./config";

/**
 * Robots drawn with instancing: every part of every robot type is ONE
 * InstancedMesh, so a 60-strong horde costs ~30 draw calls instead of 400.
 * That's the difference between a playable and an unplayable Quest 2.
 *
 * A robot is a list of parts hinged at pivots; per frame each part's
 * matrix = robot root × pivot × animated rotation × offset.
 */

type Anim = "none" | "legL" | "legR" | "armL" | "armR" | "head" | "rotor" | "legFL" | "legFR" | "legBL" | "legBR";

interface PartDef {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  pivot: [number, number, number];
  offset: [number, number, number];
  anim: Anim;
  /** tinted white on hit */
  flash?: boolean;
}

interface KindDef {
  max: number;
  parts: PartDef[];
}

const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

function metal(color: number) {
  return new THREE.MeshStandardMaterial({ color, metalness: 0.55, roughness: 0.42 });
}
const JOINT = new THREE.MeshStandardMaterial({ color: 0x24272c, metalness: 0.6, roughness: 0.5 });
function eyeMat(r = 1, g = 0.08, b = 0.05) {
  return new THREE.MeshStandardMaterial({
    color: 0x000000,
    emissive: new THREE.Color(r, g, b),
    emissiveIntensity: 2,
  });
}

function humanoid(scale: number, body: THREE.Material, eye: THREE.Material, bulk: number): PartDef[] {
  const s = scale;
  return [
    { geo: box(0.7 * bulk * s, 0.8 * s, 0.45 * bulk * s), mat: body, pivot: [0, 1.25 * s, 0], offset: [0, 0, 0], anim: "none", flash: true },
    { geo: box(0.5 * bulk * s, 0.22 * s, 0.38 * bulk * s), mat: JOINT, pivot: [0, 0.86 * s, 0], offset: [0, 0, 0], anim: "none" },
    { geo: box(0.36 * s, 0.32 * s, 0.34 * s), mat: body, pivot: [0, 1.66 * s, 0], offset: [0, 0.18 * s, 0], anim: "head", flash: true },
    { geo: box(0.3 * s, 0.06 * s, 0.05 * s), mat: eye, pivot: [0, 1.66 * s, 0], offset: [0, 0.2 * s, 0.175 * s], anim: "head" },
    { geo: box(0.2 * bulk * s, 0.86 * s, 0.22 * bulk * s), mat: JOINT, pivot: [-0.17 * bulk * s, 0.86 * s, 0], offset: [0, -0.43 * s, 0], anim: "legL" },
    { geo: box(0.2 * bulk * s, 0.86 * s, 0.22 * bulk * s), mat: JOINT, pivot: [0.17 * bulk * s, 0.86 * s, 0], offset: [0, -0.43 * s, 0], anim: "legR" },
    { geo: box(0.17 * bulk * s, 0.78 * s, 0.17 * bulk * s), mat: body, pivot: [-(0.35 * bulk + 0.12) * s, 1.55 * s, 0], offset: [0, -0.36 * s, 0], anim: "armL", flash: true },
    { geo: box(0.17 * bulk * s, 0.78 * s, 0.17 * bulk * s), mat: body, pivot: [(0.35 * bulk + 0.12) * s, 1.55 * s, 0], offset: [0, -0.36 * s, 0], anim: "armR", flash: true },
  ];
}

function buildKinds(): Record<EnemyKind, KindDef> {
  const crawlerBody = metal(0xb39a3c);
  const crawlerLeg = (pivot: [number, number, number], anim: Anim): PartDef => ({
    geo: box(0.08, 0.08, 0.62),
    mat: JOINT,
    pivot,
    offset: [pivot[0] > 0 ? 0.22 : -0.22, -0.15, 0],
    anim,
  });
  return {
    crawler: {
      max: 70,
      parts: [
        { geo: box(0.7, 0.28, 0.85), mat: crawlerBody, pivot: [0, 0.45, 0], offset: [0, 0, 0], anim: "none", flash: true },
        { geo: box(0.5, 0.06, 0.05), mat: eyeMat(1, 0.5, 0.05), pivot: [0, 0.48, 0.43], offset: [0, 0, 0], anim: "none" },
        crawlerLeg([0.32, 0.45, 0.25], "legFR"),
        crawlerLeg([-0.32, 0.45, 0.25], "legFL"),
        crawlerLeg([0.32, 0.45, -0.25], "legBR"),
        crawlerLeg([-0.32, 0.45, -0.25], "legBL"),
      ],
    },
    walker: { max: 50, parts: humanoid(1, metal(0x8c9299), eyeMat(), 1) },
    drone: {
      max: 30,
      parts: [
        { geo: new THREE.OctahedronGeometry(0.42, 0), mat: metal(0xc5ccd4), pivot: [0, 0, 0], offset: [0, 0, 0], anim: "none", flash: true },
        { geo: new THREE.TorusGeometry(0.58, 0.05, 6, 20), mat: JOINT, pivot: [0, 0.05, 0], offset: [0, 0, 0], anim: "rotor" },
        { geo: box(0.2, 0.08, 0.08), mat: eyeMat(), pivot: [0, -0.05, 0.36], offset: [0, 0, 0], anim: "none" },
      ],
    },
    brute: { max: 16, parts: humanoid(1.35, metal(0x8a4e26), eyeMat(1, 0.25, 0.05), 1.6) },
    titan: { max: 2, parts: humanoid(2.3, metal(0x2c2c33), eyeMat(1.4, 0.05, 0.05), 1.7) },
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
    const counts: Record<EnemyKind, number> = { crawler: 0, walker: 0, drone: 0, brute: 0, titan: 0 };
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
          case "head": ry = Math.sin(time * 1.3 + e.id) * 0.25; break;
          case "rotor": ry = time * 14; break;
          case "legFL": case "legBR": rz = Math.sin(e.phase * 1.6) * 0.45; break;
          case "legFR": case "legBL": rz = -Math.sin(e.phase * 1.6) * 0.45; break;
        }
        this.e.set(rx, ry, rz, "YXZ");
        this.q.setFromEuler(this.e);
        this.m.compose(this.v.set(p.pivot[0], p.pivot[1], p.pivot[2]), this.q, this.one);
        this.tmp.makeTranslation(p.offset[0], p.offset[1], p.offset[2]);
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
