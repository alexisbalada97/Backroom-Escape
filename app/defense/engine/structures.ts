import * as THREE from "three";
import { facingAt, type Structure } from "./world";
import { SHIELD, StructureKind } from "./config";

/** Meshes for placed defenses, plus the placement ghost. */

const steel = new THREE.MeshStandardMaterial({ color: 0x7a828b, metalness: 0.55, roughness: 0.4 });
const dark = new THREE.MeshStandardMaterial({ color: 0x34383e, metalness: 0.5, roughness: 0.5 });
const concrete = new THREE.MeshStandardMaterial({ color: 0x8a8780, roughness: 0.9 });
const hazard = new THREE.MeshStandardMaterial({ color: 0xc9a227, roughness: 0.6 });

/**
 * The yellow grab bar on every defense's back (local -z, the core side).
 * Grab it with a free hand (VR grip / E on desktop) to move the defense.
 */
function addHandle(root: THREE.Group): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xe8c040, emissive: 0xe8c040, emissiveIntensity: 0.15, roughness: 0.5 });
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.42, 8).rotateZ(Math.PI / 2), mat);
  bar.position.set(0, 0.95, -0.62);
  root.add(bar);
  for (const sx of [-0.21, 0.21]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.18), mat);
    post.position.set(sx, 0.95, -0.54);
    root.add(post);
  }
  const strut = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.75, 0.05), dark);
  strut.position.set(0, 0.55, -0.5);
  root.add(strut);
  return mat;
}

function shadowed<T extends THREE.Object3D>(o: T, on: boolean): T {
  o.traverse((c) => {
    if (c instanceof THREE.Mesh) c.castShadow = c.receiveShadow = on;
  });
  return o;
}

export function buildModel(kind: StructureKind): { root: THREE.Group; head?: THREE.Object3D; glow?: THREE.MeshStandardMaterial; dome?: THREE.Mesh } {
  const root = new THREE.Group();
  if (kind === "barricade") {
    // jersey barrier + a rack of steel spikes
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.35, 1.0), concrete);
    base.position.y = 0.175;
    const mid = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.75, 0.55), concrete);
    mid.position.y = 0.72;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.12, 0.57), hazard);
    stripe.position.y = 0.95;
    root.add(base, mid, stripe);
    for (let i = 0; i < 4; i++) {
      const spike = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.55, 5), steel);
      spike.position.set(-0.5 + i * 0.33, 1.3, 0);
      root.add(spike);
    }
    return { root };
  }
  if (kind === "turret") {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 0.5, 8), dark);
    base.position.y = 0.25;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.7, 8), steel);
    post.position.y = 0.85;
    root.add(base, post);
    const head = new THREE.Group();
    head.position.y = 1.35;
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.42, 0.7), steel);
    const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x30e0ff, emissiveIntensity: 1.4 });
    const sensor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.07, 0.04), glow);
    sensor.position.set(0, 0.08, 0.36);
    head.add(housing, sensor);
    for (const sx of [-0.13, 0.13]) {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.75, 8), dark);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(sx, -0.05, 0.62);
      head.add(barrel);
    }
    root.add(head);
    return { root, head, glow };
  }
  if (kind === "tesla") {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.65, 0.4, 8), dark);
    base.position.y = 0.2;
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 1.6, 8), steel);
    col.position.y = 1.2;
    root.add(base, col);
    for (let i = 0; i < 4; i++) {
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.32 - i * 0.04, 0.045, 6, 20), steel);
      coil.rotation.x = Math.PI / 2;
      coil.position.y = 0.7 + i * 0.32;
      root.add(coil);
    }
    const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x7fb6ff, emissiveIntensity: 1.4 });
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 10), glow);
    orb.position.y = 2.3;
    root.add(orb);
    return { root, glow };
  }
  // shield
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.6, 0.45, 6), dark);
  base.position.y = 0.225;
  const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x50ffb0, emissiveIntensity: 1.4 });
  const emitter = new THREE.Mesh(new THREE.OctahedronGeometry(0.3, 0), glow);
  emitter.position.y = 1.0;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.05, 6, 20), steel);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.6;
  root.add(base, emitter, ring);
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(SHIELD.radius, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: 0x50ffb0, transparent: true, opacity: 0.08, side: THREE.DoubleSide,
      depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }),
  );
  root.add(dome);
  return { root, glow, dome };
}

class StructureView {
  readonly root: THREE.Group;
  private handleMat: THREE.MeshStandardMaterial;
  private head?: THREE.Object3D;
  private glow?: THREE.MeshStandardMaterial;
  private dome?: THREE.Mesh;
  private domeFlash = 0;
  private bar: THREE.Mesh;
  private barBg: THREE.Mesh;
  private pulse = Math.random() * 10;

  constructor(public s: Structure, scene: THREE.Scene, shadows: boolean) {
    const m = buildModel(s.kind);
    this.handleMat = addHandle(m.root);
    this.root = shadowed(m.root, shadows);
    if (m.dome) { m.dome.castShadow = false; m.dome.receiveShadow = false; }
    this.head = m.head;
    this.glow = m.glow;
    this.dome = m.dome;
    this.root.position.copy(s.pos);
    this.root.rotation.y = s.yaw;
    // little health bar, shown only when hurt
    this.barBg = new THREE.Mesh(
      new THREE.PlaneGeometry(1.0, 0.1),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.6, depthWrite: false }),
    );
    this.bar = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 0.06), new THREE.MeshBasicMaterial({ color: 0x60e070 }));
    this.barBg.position.y = this.bar.position.y = s.kind === "tesla" ? 2.8 : 2.0;
    this.bar.position.z = 0.002;
    this.root.add(this.barBg, this.bar);
    scene.add(this.root);
  }

  hitShield() {
    this.domeFlash = 1;
  }

  /** light the handle up when it can be grabbed right now */
  setGrabbable(on: boolean, time: number) {
    this.handleMat.emissiveIntensity = on ? 0.9 + Math.sin(time * 8) * 0.4 : 0.15;
  }

  update(dt: number, camPos: THREE.Vector3, time: number) {
    const s = this.s;
    if (this.head) this.head.rotation.y = s.aim - s.yaw; // aim is world space
    if (this.glow) {
      this.pulse += dt;
      const base = s.kind === "tesla" ? 1.2 + Math.sin(this.pulse * 9) * 0.4 : 1.4;
      this.glow.emissiveIntensity = base;
    }
    if (this.dome) {
      this.domeFlash = Math.max(0, this.domeFlash - dt * 3);
      const charge = s.pool / SHIELD.pool;
      const mat = this.dome.material as THREE.MeshBasicMaterial;
      this.dome.visible = charge > 0.01;
      mat.opacity = 0.035 + charge * 0.05 + this.domeFlash * 0.18 + Math.sin(time * 3) * 0.008;
    }
    const f = s.hp / s.maxHp;
    const hurt = f < 0.999;
    this.bar.visible = this.barBg.visible = hurt;
    if (hurt) {
      this.bar.scale.x = Math.max(0.001, f);
      (this.bar.material as THREE.MeshBasicMaterial).color.setHex(f > 0.5 ? 0x60e070 : f > 0.25 ? 0xe0c040 : 0xe04040);
      // billboard toward the viewer (yaw only, in the root's frame)
      const yaw = Math.atan2(camPos.x - s.pos.x, camPos.z - s.pos.z) - s.yaw;
      this.barBg.rotation.y = this.bar.rotation.y = yaw;
    }
  }

  dispose() {
    this.root.removeFromParent();
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const m = o.material as THREE.Material;
        if (m !== steel && m !== dark && m !== concrete && m !== hazard) m.dispose();
      }
    });
  }
}

export class StructureRenderer {
  private views = new Map<number, StructureView>();
  constructor(private scene: THREE.Scene, private shadows: boolean) {}

  setShadows(on: boolean) {
    this.shadows = on;
    for (const v of this.views.values()) shadowed(v.root, on);
  }

  sync(list: Structure[], dt: number, camPos: THREE.Vector3, time: number) {
    for (const s of list) {
      if (!s.alive) continue;
      if (!this.views.has(s.id)) this.views.set(s.id, new StructureView(s, this.scene, this.shadows));
    }
    for (const [id, v] of this.views) {
      if (!v.s.alive) {
        v.dispose();
        this.views.delete(id);
      } else v.update(dt, camPos, time);
    }
  }

  /** highlight the handle of the structure with this id (or none) */
  highlight(id: number | null, time: number) {
    for (const v of this.views.values()) v.setGrabbable(v.s.id === id, time);
  }

  shieldHit(at: THREE.Vector3) {
    let best: StructureView | null = null;
    let bd = Infinity;
    for (const v of this.views.values()) {
      if (v.s.kind !== "shield") continue;
      const d = v.s.pos.distanceTo(at);
      if (d < bd) { bd = d; best = v; }
    }
    best?.hitShield();
  }
}

/** Translucent preview of what you're about to build, green/red. */
export class Ghost {
  readonly root = new THREE.Group();
  private kind: StructureKind | null = null;
  private model: THREE.Group | null = null;
  private okMat = new THREE.MeshBasicMaterial({ color: 0x50ff90, transparent: true, opacity: 0.35, depthWrite: false });
  private badMat = new THREE.MeshBasicMaterial({ color: 0xff4040, transparent: true, opacity: 0.35, depthWrite: false });
  private cell: THREE.Mesh;
  private ok = true;

  constructor(scene: THREE.Scene) {
    this.cell = new THREE.Mesh(new THREE.PlaneGeometry(1.45, 1.45), this.okMat);
    this.cell.rotation.x = -Math.PI / 2;
    this.cell.position.y = 0.03;
    this.root.add(this.cell);
    this.root.visible = false;
    scene.add(this.root);
  }

  show(kind: StructureKind | null, x: number, z: number, ok: boolean) {
    if (!kind) {
      this.root.visible = false;
      return;
    }
    if (kind !== this.kind) {
      this.model?.removeFromParent();
      const m = buildModel(kind);
      m.dome?.removeFromParent(); // the dome would wash out the whole view
      addHandle(m.root);
      this.model = m.root;
      this.root.add(this.model);
      this.kind = kind;
      this.ok = !ok; // force material refresh
    }
    if (ok !== this.ok) {
      this.ok = ok;
      const mat = ok ? this.okMat : this.badMat;
      this.root.traverse((o) => {
        if (o instanceof THREE.Mesh) o.material = mat;
      });
    }
    this.root.position.set(x, 0, z);
    this.root.rotation.y = facingAt(x, z);
    this.root.visible = true;
  }
}
