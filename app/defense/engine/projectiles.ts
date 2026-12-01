import * as THREE from "three";
import type { Projectile, Pod } from "./world";
import type { Effects } from "./fx";
import { POD, MISSILE } from "./config";

/**
 * Things in the air: gunner bolts (bright green, slow enough to dodge in a
 * headset), grenades, and drop pods with a red warning ring on the ground
 * that tightens as the pod comes down. All instanced.
 */
const MAX_BOLTS = 80, MAX_NADES = 24, MAX_PODS = 12, MAX_MISSILES = 12;

export class ProjectileRenderer {
  private bolts: THREE.InstancedMesh;
  private nades: THREE.InstancedMesh;
  private pods: THREE.InstancedMesh;
  private rings: THREE.InstancedMesh;
  private missiles: THREE.InstancedMesh;
  private targets: THREE.InstancedMesh;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private trailT = 0;
  /** seconds between trail puffs — doubled in VR to save fill rate */
  trailEvery = 0.03;

  constructor(scene: THREE.Scene, private fx: Effects) {
    this.bolts = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.16, 12, 8),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 2.4, 0.8), toneMapped: false }),
      MAX_BOLTS,
    );
    this.nades = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.075, 12, 8),
      new THREE.MeshStandardMaterial({ color: 0x2a2f24, metalness: 0.5, roughness: 0.5, emissive: 0xff3010, emissiveIntensity: 0.6 }),
      MAX_NADES,
    );
    const podGeo = new THREE.CapsuleGeometry(0.75, 1.6, 6, 14);
    this.pods = new THREE.InstancedMesh(
      podGeo,
      new THREE.MeshStandardMaterial({ color: 0x3a3e44, metalness: 0.7, roughness: 0.35, emissive: 0xff3010, emissiveIntensity: 0.25 }),
      MAX_PODS,
    );
    this.rings = new THREE.InstancedMesh(
      new THREE.RingGeometry(0.85, 1, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xff3020, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
      MAX_PODS,
    );
    this.missiles = new THREE.InstancedMesh(
      new THREE.CapsuleGeometry(0.14, 0.7, 4, 10).rotateX(Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x5a5f4a, metalness: 0.6, roughness: 0.4, emissive: 0xff5010, emissiveIntensity: 0.4 }),
      MAX_MISSILES,
    );
    // where a missile will land: an orange target you can see from across the yard
    this.targets = new THREE.InstancedMesh(
      new THREE.RingGeometry(0.8, 1, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xff8020, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
      MAX_MISSILES,
    );
    for (const im of [this.bolts, this.nades, this.pods, this.rings, this.missiles, this.targets]) {
      im.frustumCulled = false;
      im.count = 0;
      scene.add(im);
    }
  }

  update(projectiles: Projectile[], pods: Pod[], dt: number, time: number) {
    this.trailT -= dt;
    const trail = this.trailT <= 0;
    if (trail) this.trailT = this.trailEvery;
    let nb = 0, nn = 0, nm = 0;
    for (const p of projectiles) {
      if (!p.alive) continue;
      if (p.kind === "bolt" && nb < MAX_BOLTS) {
        this.m.makeTranslation(p.pos.x, p.pos.y, p.pos.z);
        this.bolts.setMatrixAt(nb++, this.m);
        if (trail) {
          const back = this.v.copy(p.vel).normalize().multiplyScalar(-0.9).add(p.pos);
          // green = incoming; cyan = one you sent back
          this.fx.beam(back, p.pos, p.reflected ? 0x60e0ff : 0x50ff70, 0.07, 0.08);
        }
      } else if (p.kind === "missile" && nm < MAX_MISSILES) {
        this.q.setFromUnitVectors(this.v.set(0, 0, 1), p.vel.clone().normalize());
        this.m.compose(p.pos, this.q, this.one);
        this.missiles.setMatrixAt(nm, this.m);
        if (trail) this.fx.burst(p.pos.clone(), 2, 0xffa050, 1.5, 0.45, 0.1);
        // solve y(t) = 0 for the landing spot
        const g = 9.8, vy = p.vel.y, y = p.pos.y;
        const t = (vy + Math.sqrt(vy * vy + 2 * g * Math.max(0, y))) / g;
        const r = MISSILE.radius * (1 + Math.min(1, t / MISSILE.flight) * 0.6) * (1 + Math.sin(time * 16) * 0.05);
        this.m.makeScale(r, 1, r);
        this.m.setPosition(p.pos.x + p.vel.x * t, 0.05, p.pos.z + p.vel.z * t);
        this.targets.setMatrixAt(nm++, this.m);
      } else if (p.kind === "grenade" && nn < MAX_NADES) {
        this.m.makeTranslation(p.pos.x, p.pos.y, p.pos.z);
        this.nades.setMatrixAt(nn++, this.m);
      }
    }
    this.bolts.count = nb;
    this.nades.count = nn;
    this.missiles.count = nm;
    this.targets.count = nm;
    (this.nades.material as THREE.MeshStandardMaterial).emissiveIntensity = Math.sin(time * 18) > 0 ? 2.5 : 0.3;

    let np = 0;
    for (const pod of pods) {
      if (np >= MAX_PODS) break;
      // pod body, nose down, with a burning trail
      this.q.setFromAxisAngle(this.v.set(1, 0, 0), Math.PI);
      this.m.compose(this.v.set(pod.pos.x, pod.y + 1.4, pod.pos.z), this.q, this.one);
      this.pods.setMatrixAt(np, this.m);
      if (trail) this.fx.burst(new THREE.Vector3(pod.pos.x, pod.y + 2.6, pod.pos.z), 3, 0xff8030, 2.5, 0.5, 0.12);
      // warning ring: wide when the pod is high, tight just before impact
      const k = Math.min(1, pod.y / POD.fallFrom);
      const r = POD.impactRadius * (1 + k * 1.5);
      const pulse = 1 + Math.sin(time * 14) * 0.05;
      this.m.compose(this.v.set(pod.pos.x, 0.04, pod.pos.z), this.q.identity(), this.v.clone().set(r * pulse, 1, r * pulse));
      this.m.setPosition(pod.pos.x, 0.04, pod.pos.z);
      this.rings.setMatrixAt(np, this.m);
      np++;
    }
    this.pods.count = np;
    this.rings.count = np;
    for (const im of [this.bolts, this.nades, this.pods, this.rings, this.missiles, this.targets]) im.instanceMatrix.needsUpdate = true;
    void this.zero;
  }
}
