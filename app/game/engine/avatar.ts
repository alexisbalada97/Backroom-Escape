import * as THREE from "three";
import type { PlayerSnap } from "../../shared/net";

/**
 * Another survivor, as everyone else sees them: a plain articulated body in
 * their room color, a head that turns where they look, a torch that throws
 * a real (shadowless) beam, and a name tag. Poses arrive ~15×/s and are
 * smoothed here so they glide instead of teleporting between packets.
 */
export class RemoteAvatar {
  readonly root = new THREE.Group();
  st = "idle";

  private head = new THREE.Group();
  private torch = new THREE.Group();
  private legL = new THREE.Group();
  private legR = new THREE.Group();
  private lensMat: THREE.MeshStandardMaterial;
  private tag: THREE.Sprite;

  private tgt = { x: 0, y: 0, z: 0, hy: 1.62, yaw: 0, pitch: 0, ty: 0, tp: 0, v: 0, f: 1, s: 0 };
  private cur = { x: 0, y: 0, z: 0, hy: 1.62, yaw: 0, pitch: 0, ty: 0, tp: 0, v: 0 };
  private has = false;
  private phase = 0;
  private vDir = new THREE.Vector3();
  private vFwd = new THREE.Vector3();

  constructor(
    name: string,
    color: number,
    readonly spot: THREE.SpotLight,
  ) {
    // room color, knocked down so it reads as a dyed jacket under a torch
    // rather than a glowing team marker
    const jacket = new THREE.MeshStandardMaterial({
      color: new THREE.Color(color).multiplyScalar(0.45),
      roughness: 0.95,
    });
    const denim = new THREE.MeshStandardMaterial({ color: 0x232931, roughness: 0.97 });
    const skin = new THREE.MeshStandardMaterial({ color: 0xe6d8c4, roughness: 0.7 });
    const black = new THREE.MeshStandardMaterial({ color: 0x111114, roughness: 0.45, metalness: 0.3 });

    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.42, 6, 12), jacket);
    torso.position.y = 1.16;
    const hips = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.16, 0.18, 12), denim);
    hips.position.y = 0.88;
    this.root.add(torso, hips);

    for (const [leg, side] of [[this.legL, -1], [this.legR, 1]] as const) {
      leg.position.set(0.09 * side, 0.84, 0);
      const l = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.055, 0.82, 8), denim);
      l.position.y = -0.41;
      leg.add(l);
      this.root.add(leg);
    }

    // Head: skull + a dark band across the eyes so facing reads at a glance.
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), skin);
    skull.scale.set(0.92, 1.08, 1);
    const eyes = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.04, 0.05), black);
    eyes.position.set(0, 0.02, -0.1);
    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.125, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.5),
      new THREE.MeshStandardMaterial({ color: 0x2a2018, roughness: 1 }),
    );
    hair.position.y = 0.015;
    this.head.add(skull, eyes, hair);
    this.root.add(this.head);

    // Arm + torch, hinged at the right shoulder, aimed by (ty, tp).
    this.torch.position.set(0.2, 1.38, -0.05);
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.045, 0.5, 8), jacket);
    arm.rotation.x = Math.PI / 2;
    arm.position.z = -0.22;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.034, 0.24, 10), black);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.z = -0.52;
    this.lensMat = new THREE.MeshStandardMaterial({
      color: 0x111111, emissive: 0xfff3d6, emissiveIntensity: 2.2,
    });
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.036, 12), this.lensMat);
    lens.position.z = -0.641;
    lens.rotation.y = Math.PI;
    this.torch.add(arm, barrel, lens);
    this.root.add(this.torch);

    // Name tag — always faces the viewer (sprite), small enough not to
    // break the mood, readable at a corridor's length.
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 64;
    const g = c.getContext("2d")!;
    g.font = "bold 34px monospace";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineWidth = 6;
    g.strokeStyle = "rgba(0,0,0,0.85)";
    g.strokeText(name, 128, 34);
    g.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
    g.fillText(name, 128, 34);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.tag = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }),
    );
    this.tag.scale.set(0.6, 0.15, 1);
    this.tag.position.y = 2.05;
    this.root.add(this.tag);

    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = false;
    });
    this.root.visible = false;
  }

  apply(s: PlayerSnap) {
    const t = this.tgt;
    t.x = s.x; t.y = s.y; t.z = s.z; t.hy = s.hy;
    t.yaw = s.yaw; t.pitch = s.pitch; t.ty = s.ty; t.tp = s.tp;
    t.v = s.v; t.f = s.f; t.s = s.s;
    this.st = s.st;
    if (!this.has) {
      this.has = true;
      Object.assign(this.cur, { x: s.x, y: s.y, z: s.z, hy: s.hy, yaw: s.yaw, pitch: s.pitch, ty: s.ty, tp: s.tp });
    }
  }

  /** world position (feet) — read by the host's entity AI and the fixtures */
  get x() { return this.cur.x; }
  get z() { return this.cur.z; }
  get y() { return this.cur.y; }

  /** Taken or escaped players vanish; everyone else (even in the menu) is there. */
  get present() {
    return this.has && this.st !== "dead" && this.st !== "won";
  }

  /** `viewerY`: the local player's feet height — storeys apart are hidden */
  update(dt: number, viewerY: number) {
    // Another storey isn't in the scene at all (residency); don't leave a
    // figure floating in the void where it was. The stairwell spans about
    // one storey either way, so that much stays visible.
    const show = this.present && Math.abs(this.tgt.y - viewerY) < 3.5;
    this.root.visible = show;
    if (!show) {
      this.spot.intensity = 0;
      return;
    }
    const c = this.cur, t = this.tgt;
    const k = Math.min(1, dt * 12);
    // a teleport (respawn, cheat) — snap rather than glide across the maze
    if (Math.hypot(t.x - c.x, t.y - c.y, t.z - c.z) > 5) { c.x = t.x; c.y = t.y; c.z = t.z; }
    c.x += (t.x - c.x) * k;
    c.y += (t.y - c.y) * k;
    c.z += (t.z - c.z) * k;
    c.hy += (t.hy - c.hy) * k;
    c.v += (t.v - c.v) * k;
    c.yaw = lerpAngle(c.yaw, t.yaw, k);
    c.ty = lerpAngle(c.ty, t.ty, k);
    c.pitch += (t.pitch - c.pitch) * k;
    c.tp += (t.tp - c.tp) * k;

    // Body faces where the head looks; height follows a crouch / real squat.
    const crouch = Math.max(0, Math.min(0.6, 1.62 - c.hy));
    this.root.position.set(c.x, c.y - crouch * 0.5, c.z);
    this.root.rotation.y = c.yaw;
    this.head.position.set(0, c.hy + crouch * 0.5 - 0.06, 0);
    this.head.rotation.set(c.pitch, 0, 0, "YXZ");
    // torch aim relative to the body yaw
    this.torch.rotation.set(c.tp, c.ty - c.yaw, 0, "YXZ");

    this.phase += dt * (3 + c.v * 1.8);
    const amp = Math.min(0.55, c.v * 0.16);
    this.legL.rotation.x = Math.sin(this.phase) * amp;
    this.legR.rotation.x = -Math.sin(this.phase) * amp;

    // Beam: from the lens, along the torch direction.
    const on = t.f === 1;
    this.lensMat.emissiveIntensity = on ? 2.2 : 0;
    this.torch.updateWorldMatrix(true, false);
    const lensWorld = this.vDir.set(0, 0, -0.66).applyMatrix4(this.torch.matrixWorld);
    this.spot.position.copy(lensWorld);
    const fwd = this.vFwd.set(0, 0, -1).transformDirection(this.torch.matrixWorld);
    this.spot.target.position.copy(lensWorld).addScaledVector(fwd, 8);
    // no shadows: a beam from another landing would shine through the slab
    this.spot.intensity = on && Math.abs(c.y - viewerY) < 1.5 ? 30 : 0;
  }

  dispose() {
    this.spot.intensity = 0;
    this.root.removeFromParent();
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh || (o as THREE.Sprite).isSprite) {
        m.geometry?.dispose();
        const mat = m.material as THREE.Material & { map?: THREE.Texture };
        mat.map?.dispose();
        mat.dispose();
      }
    });
  }
}

function lerpAngle(a: number, b: number, k: number) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}
