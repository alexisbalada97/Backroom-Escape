import * as THREE from "three";
import { facingAt, type Structure } from "./world";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const rbox = (w: number, h: number, d: number, r = 0.04) =>
  new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2));
import { SHIELD, SENTRY, RAILGUN, CRYO, StructureKind } from "./config";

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

/**
 * Energy dome: nearly invisible face-on, bright at the rim (fresnel), with a
 * faint hex lattice and a scan line sweeping up. Standing inside it no
 * longer paints the whole screen green.
 */
function shieldMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms: { uTime: { value: 0 }, uCharge: { value: 1 }, uFlash: { value: 0 }, uInside: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vView; varying vec3 vLocal; varying float vDist;
      void main() {
        vLocal = position;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vDist = distance(cameraPosition, wp.xyz);
        vN = normalize(mat3(modelMatrix) * normal);
        vView = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uCharge; uniform float uFlash; uniform float uInside;
      varying vec3 vN; varying vec3 vView; varying vec3 vLocal; varying float vDist;
      float hexEdge(vec2 p) {
        p *= 1.6;
        vec2 r = vec2(1.0, 1.732);
        vec2 h = r * 0.5;
        vec2 a = mod(p, r) - h;
        vec2 b = mod(p - h, r) - h;
        vec2 g = dot(a, a) < dot(b, b) ? a : b;
        vec2 q = abs(g);
        float d = max(q.x * 0.866 + q.y * 0.5, q.y);
        return smoothstep(0.42, 0.5, d);
      }
      void main() {
        float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vView))), 3.0);
        vec2 uv = vec2(atan(vLocal.x, vLocal.z) * 2.5, vLocal.y);
        float hex = hexEdge(uv);
        float scan = smoothstep(0.25, 0.0, abs(fract(vLocal.y * 0.18 - uTime * 0.25) - 0.5) - 0.2);
        float a = (rim * 0.26 + hex * 0.035 + scan * 0.04) * (0.25 + 0.75 * uCharge) + uFlash * (0.25 + rim);
        // don't sear the view when you're standing right at the membrane
        a *= smoothstep(0.6, 3.5, vDist);
        // from inside you see the whole membrane at once: keep it to a whisper
        a *= mix(1.0, 0.3, uInside);
        gl_FragColor = vec4(vec3(0.3, 1.0, 0.7) * a, 1.0);
      }`,
  });
}

export function buildModel(kind: StructureKind): { root: THREE.Group; head?: THREE.Object3D; glow?: THREE.MeshStandardMaterial; dome?: THREE.Mesh } {
  const root = new THREE.Group();
  if (kind === "barricade") {
    // jersey barrier + a rack of steel spikes
    const base = new THREE.Mesh(rbox(1.4, 0.35, 1.0, 0.06), concrete);
    base.position.y = 0.175;
    const mid = new THREE.Mesh(rbox(1.4, 0.75, 0.55, 0.06), concrete);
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
    // tripod-style base on a hex plinth
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.72, 0.22, 6), dark);
    plinth.position.y = 0.11;
    root.add(plinth);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + Math.PI / 6;
      const leg = new THREE.Mesh(rbox(0.12, 0.55, 0.5, 0.04), steel);
      leg.position.set(Math.sin(a) * 0.38, 0.45, Math.cos(a) * 0.38);
      leg.rotation.set(0, a, 0);
      leg.rotateX(-0.35);
      root.add(leg);
    }
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.05, 8, 20), hazard);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.95;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.6, 12), dark);
    post.position.y = 0.85;
    root.add(ring, post);

    const head = new THREE.Group();
    head.position.y = 1.32;
    const housing = new THREE.Mesh(rbox(0.66, 0.4, 0.72, 0.1), steel);
    const cheekL = new THREE.Mesh(rbox(0.14, 0.34, 0.5, 0.05), dark);
    cheekL.position.set(-0.38, -0.02, 0.02);
    const cheekR = cheekL.clone();
    cheekR.position.x = 0.38;
    const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x30e0ff, emissiveIntensity: 1.8 });
    const sensor = new THREE.Mesh(rbox(0.34, 0.08, 0.05, 0.02), glow);
    sensor.position.set(0, 0.1, 0.37);
    const ammo = new THREE.Mesh(rbox(0.22, 0.2, 0.36, 0.04), hazard);
    ammo.position.set(0.4, -0.12, -0.12);
    head.add(housing, cheekL, cheekR, sensor, ammo);
    for (const sx of [-0.13, 0.13]) {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.8, 10).rotateX(Math.PI / 2), dark);
      barrel.position.set(sx, -0.05, 0.66);
      const shroud = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.28, 10).rotateX(Math.PI / 2), steel);
      shroud.position.set(sx, -0.05, 0.42);
      const tip = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.015, 6, 12), glow);
      tip.position.set(sx, -0.05, 1.06);
      head.add(barrel, shroud, tip);
    }
    root.add(head);
    return { root, head, glow };
  }
  if (kind === "sentry") {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.62, 0.35, 6), dark);
    base.position.y = 0.175;
    root.add(base);
    const head = new THREE.Group();
    head.position.y = 0.85;
    const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xff8a30, emissiveIntensity: 1.6 });
    const body = new THREE.Mesh(rbox(0.5, 0.36, 0.5, 0.08), steel);
    // armored front plate — it's built to face one way
    const plate = new THREE.Mesh(rbox(0.86, 0.6, 0.08, 0.03), hazard);
    plate.position.set(0, 0.05, 0.3);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.8, 10).rotateX(Math.PI / 2), dark);
    barrel.position.set(0, 0.02, 0.62);
    const eye = new THREE.Mesh(rbox(0.3, 0.06, 0.03, 0.01), glow);
    eye.position.set(0, 0.2, 0.35);
    head.add(body, plate, barrel, eye);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 0.5, 10), dark);
    post.position.y = 0.55;
    root.add(post, head);
    // its 180° field of fire, painted on the floor
    const fan = new THREE.Mesh(
      new THREE.CircleGeometry(SENTRY.range, 40, -Math.PI / 2, Math.PI).rotateX(-Math.PI / 2).rotateY(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xff8a30, transparent: true, opacity: 0.05, depthWrite: false, fog: false }),
    );
    fan.position.y = 0.02;
    fan.name = "arc";
    root.add(fan);
    return { root, head, glow };
  }
  if (kind === "railgun") {
    const base = new THREE.Mesh(rbox(0.9, 0.3, 1.1, 0.06), dark);
    base.position.y = 0.15;
    root.add(base);
    const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x60a0ff, emissiveIntensity: 0.3 });
    for (const sx of [-0.13, 0.13]) {
      const rail = new THREE.Mesh(rbox(0.07, 0.12, 1.7, 0.02), steel);
      rail.position.set(sx, 1.05, 0.35);
      root.add(rail);
    }
    for (let i = 0; i < 5; i++) {
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.035, 6, 16), i % 2 ? steel : glow);
      coil.position.set(0, 1.05, -0.1 + i * 0.28);
      root.add(coil);
    }
    const capacitor = new THREE.Mesh(rbox(0.5, 0.5, 0.5, 0.08), steel);
    capacitor.position.set(0, 0.6, -0.25);
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.5, 10).rotateX(Math.PI / 2), glow);
    core.position.set(0, 1.05, 0.3);
    root.add(capacitor, core);
    // its line of fire on the floor — nothing off this line will ever be hit
    const line = new THREE.Mesh(
      new THREE.PlaneGeometry(RAILGUN.width, RAILGUN.range).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x60a0ff, transparent: true, opacity: 0.07, depthWrite: false, fog: false }),
    );
    line.position.set(0, 0.02, RAILGUN.range / 2 + 0.5);
    root.add(line);
    return { root, glow };
  }
  if (kind === "cryo") {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.58, 0.3, 8), dark);
    base.position.y = 0.15;
    const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x9fe8ff, emissiveIntensity: 1.6 });
    const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.16, 1.3, 8), steel);
    pylon.position.y = 0.95;
    root.add(base, pylon);
    // ice crystals around the pylon
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const shard = new THREE.Mesh(new THREE.OctahedronGeometry(0.13, 0), glow);
      shard.position.set(Math.sin(a) * 0.28, 0.6 + (i % 2) * 0.45, Math.cos(a) * 0.28);
      shard.scale.set(0.6, 1.8, 0.6);
      root.add(shard);
    }
    const top = new THREE.Mesh(new THREE.IcosahedronGeometry(0.18, 0), glow);
    top.position.y = 1.72;
    root.add(top);
    // frost field on the floor
    const field = new THREE.Mesh(
      new THREE.RingGeometry(CRYO.radius - 0.15, CRYO.radius, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x9fe8ff, transparent: true, opacity: 0.25, depthWrite: false, fog: false }),
    );
    field.position.y = 0.03;
    const fill = new THREE.Mesh(
      new THREE.CircleGeometry(CRYO.radius, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x9fe8ff, transparent: true, opacity: 0.04, depthWrite: false, fog: false }),
    );
    fill.position.y = 0.025;
    root.add(field, fill);
    return { root, glow };
  }
  if (kind === "mine") {
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 0.12, 16), dark);
    disc.position.y = 0.06;
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 0.08, 16), hazard);
    top.position.y = 0.15;
    const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xff2010, emissiveIntensity: 2 });
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), glow);
    led.position.y = 0.21;
    root.add(disc, top, led);
    return { root, glow };
  }
  if (kind === "tesla") {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.68, 0.32, 6), dark);
    base.position.y = 0.16;
    const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.56, 0.06, 6), hazard);
    stripe.position.y = 0.3;
    root.add(base, stripe);
    // ceramic insulator stack
    const ceramic = new THREE.MeshStandardMaterial({ color: 0xe8e4da, roughness: 0.35 });
    for (let i = 0; i < 4; i++) {
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.05, 16), ceramic);
      disc.position.y = 0.42 + i * 0.09;
      root.add(disc);
    }
    // copper secondary winding
    const copper = new THREE.MeshStandardMaterial({ color: 0xb8673a, metalness: 0.9, roughness: 0.3 });
    const winding = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 1.1, 16), copper);
    winding.position.y = 1.32;
    root.add(winding);
    for (let i = 0; i < 9; i++) {
      const turn = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.012, 6, 18), copper);
      turn.rotation.x = Math.PI / 2;
      turn.position.y = 0.82 + i * 0.12;
      root.add(turn);
    }
    // top toroid + the arcing orb inside it
    const toroid = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.11, 12, 28), steel);
    toroid.rotation.x = Math.PI / 2;
    toroid.position.y = 2.0;
    const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x7fb6ff, emissiveIntensity: 1.4 });
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 12), glow);
    orb.position.y = 2.18;
    root.add(toroid, orb);
    return { root, glow };
  }
  // shield: hex base, three prongs, a crystal hovering between them
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.62, 0.35, 6), dark);
  base.position.y = 0.175;
  const glow = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x50ffb0, emissiveIntensity: 1.4 });
  const emitter = new THREE.Mesh(new THREE.OctahedronGeometry(0.22, 0), glow);
  emitter.position.y = 1.15;
  emitter.name = "crystal";
  root.add(base, emitter);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const prong = new THREE.Mesh(rbox(0.08, 0.9, 0.08, 0.03), steel);
    prong.position.set(Math.sin(a) * 0.32, 0.75, Math.cos(a) * 0.32);
    prong.rotation.set(0, a, 0);
    prong.rotateX(0.22);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 6), glow);
    tip.position.set(Math.sin(a) * 0.22, 1.2, Math.cos(a) * 0.22);
    root.add(prong, tip);
  }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.04, 6, 24), hazard);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.37;
  root.add(ring);
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(SHIELD.radius, 28, 14, 0, Math.PI * 2, 0, Math.PI / 2),
    shieldMaterial(),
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
  private crystal: THREE.Object3D | null = null;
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
    this.crystal = this.root.getObjectByName("crystal") ?? null;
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
      const base =
        s.kind === "tesla" ? 1.2 + Math.sin(this.pulse * 9) * 0.4
        : s.kind === "railgun" ? 0.2 + 2.4 * Math.max(0, 1 - Math.max(0, s.cd) / RAILGUN.interval) // charge
        : s.kind === "mine" ? (Math.sin(this.pulse * 6) > 0.6 ? 3 : 0.2) // blink
        : 1.4;
      this.glow.emissiveIntensity = base;
    }
    if (this.crystal) {
      this.crystal.rotation.y = time * 1.6;
      this.crystal.position.y = 1.15 + Math.sin(time * 2.2) * 0.06;
    }
    if (this.dome) {
      this.domeFlash = Math.max(0, this.domeFlash - dt * 3);
      const charge = s.pool / SHIELD.pool;
      const u = (this.dome.material as THREE.ShaderMaterial).uniforms;
      this.dome.visible = charge > 0.01;
      u.uTime.value = time;
      u.uCharge.value = charge;
      u.uFlash.value = this.domeFlash;
      u.uInside.value = Math.hypot(camPos.x - s.pos.x, camPos.z - s.pos.z) < SHIELD.radius ? 1 : 0;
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

/** placement hologram: rim glow, rising scanlines, a little flicker */
function hologram(color: number) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(color) } },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vView; varying float vY;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vY = wp.y;
        vN = normalize(mat3(modelMatrix) * normal);
        vView = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform vec3 uColor;
      varying vec3 vN; varying vec3 vView; varying float vY;
      void main() {
        float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vView))), 2.0);
        float lines = step(0.5, fract(vY * 18.0 - uTime * 2.0)) * 0.07;
        float flicker = 0.85 + 0.15 * sin(uTime * 37.0) * sin(uTime * 13.0);
        // additive and overlapping parts add up — keep each one faint
        float a = (0.025 + rim * 0.3 + lines) * flicker;
        gl_FragColor = vec4(uColor * a, 1.0);
      }`,
  });
}

/** Translucent preview of what you're about to build, cyan/red hologram. */
export class Ghost {
  readonly root = new THREE.Group();
  private kind: StructureKind | null = null;
  private model: THREE.Group | null = null;
  private okMat = hologram(0x40e8ff);
  private badMat = hologram(0xff4030);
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

  show(kind: StructureKind | null, x: number, z: number, ok: boolean, yaw?: number) {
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
    this.root.rotation.y = yaw ?? facingAt(x, z);
    this.root.visible = true;
    const t = performance.now() / 1000;
    this.okMat.uniforms.uTime.value = t;
    this.badMat.uniforms.uTime.value = t;
  }
}
