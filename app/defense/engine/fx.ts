import * as THREE from "three";

/**
 * Pooled, instanced effects: tracer beams (also used for tesla arcs),
 * sparks/debris and explosion flashes. Fixed pools, no allocation per shot.
 * Beams are thin boxes rather than GL lines because lines are 1px wide —
 * invisible in a headset.
 */

const BEAMS = 160;
const SPARKS = 360;
const BLASTS = 10;
const SCORCHES = 80;

export class Effects {
  private beams: THREE.InstancedMesh;
  private beamLife = new Float32Array(BEAMS);
  private beamMax = new Float32Array(BEAMS);
  private beamColor: THREE.Color[] = [];
  private beamMat: THREE.Matrix4[] = [];
  private beamNext = 0;

  private sparks: THREE.InstancedMesh;
  private sp = Array.from({ length: SPARKS }, () => ({
    p: new THREE.Vector3(), v: new THREE.Vector3(), life: 0, max: 1, size: 0.05, color: new THREE.Color(),
    /** chunky metal debris (tumbles as a box) vs a glowing spark (thin streak) */
    debris: false,
  }));
  private spNext = 0;

  private blasts: THREE.Mesh[] = [];
  private blastLife = new Float32Array(BLASTS);
  private blastSize = new Float32Array(BLASTS);
  private blastNext = 0;

  /** burnt patches left where machines died — the yard keeps the fight's history */
  private scorch: THREE.InstancedMesh;
  private scorchNext = 0;

  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  private c = new THREE.Color();
  private zAxis = new THREE.Vector3(0, 0, 1);

  constructor(scene: THREE.Scene) {
    const beamGeo = new THREE.BoxGeometry(1, 1, 1);
    beamGeo.translate(0, 0, 0.5); // grows from its start point along +z
    this.beams = new THREE.InstancedMesh(
      beamGeo,
      new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false }),
      BEAMS,
    );
    this.beams.frustumCulled = false;
    this.beams.count = BEAMS;
    for (let i = 0; i < BEAMS; i++) {
      this.beamColor.push(new THREE.Color());
      this.beamMat.push(new THREE.Matrix4().makeScale(0, 0, 0));
      this.beams.setMatrixAt(i, this.beamMat[i]);
      this.beams.setColorAt(i, this.c.setRGB(0, 0, 0));
    }
    scene.add(this.beams);

    this.sparks = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ toneMapped: false }),
      SPARKS,
    );
    this.sparks.frustumCulled = false;
    this.sparks.count = SPARKS;
    for (let i = 0; i < SPARKS; i++) {
      this.sparks.setMatrixAt(i, this.m.makeScale(0, 0, 0));
      this.sparks.setColorAt(i, this.c.setRGB(0, 0, 0));
    }
    scene.add(this.sparks);

    const sc = document.createElement("canvas");
    sc.width = sc.height = 128;
    const sg = sc.getContext("2d")!;
    const gr = sg.createRadialGradient(64, 64, 4, 64, 64, 62);
    gr.addColorStop(0, "rgba(10,8,6,0.85)");
    gr.addColorStop(0.5, "rgba(20,14,8,0.55)");
    gr.addColorStop(1, "rgba(20,14,8,0)");
    sg.fillStyle = gr;
    sg.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 14; i++) {
      sg.strokeStyle = "rgba(10,8,6,0.5)";
      sg.lineWidth = 2;
      const a = Math.random() * Math.PI * 2;
      sg.beginPath(); sg.moveTo(64, 64); sg.lineTo(64 + Math.cos(a) * 60, 64 + Math.sin(a) * 60); sg.stroke();
    }
    this.scorch = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
      SCORCHES,
    );
    this.scorch.frustumCulled = false;
    for (let i = 0; i < SCORCHES; i++) this.scorch.setMatrixAt(i, this.m.makeScale(0, 0, 0));
    scene.add(this.scorch);

    for (let i = 0; i < BLASTS; i++) {
      const b = new THREE.Mesh(
        new THREE.SphereGeometry(1, 16, 10),
        new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false }),
      );
      b.visible = false;
      scene.add(b);
      this.blasts.push(b);
    }
  }

  /** a straight glowing segment that fades out */
  beam(from: THREE.Vector3, to: THREE.Vector3, color: THREE.ColorRepresentation, width: number, life: number) {
    const i = this.beamNext++ % BEAMS;
    const len = from.distanceTo(to);
    if (len < 1e-3) return;
    this.v.subVectors(to, from).divideScalar(len);
    this.q.setFromUnitVectors(this.zAxis, this.v);
    this.s.set(width, width, len);
    this.beamMat[i].compose(from, this.q, this.s);
    this.beamColor[i].set(color);
    this.beamLife[i] = life;
    this.beamMax[i] = life;
  }

  tracer(from: THREE.Vector3, to: THREE.Vector3, kind: "turret" | "drone" | "player") {
    if (kind === "player") this.beam(from, to, 0x60f0ff, 0.035, 0.09);
    else if (kind === "turret") {
      this.beam(from, to, 0xffd070, 0.03, 0.06);
      this.burst(from, 2, 0xffe0a0, 1.2, 0.08, 0.09); // muzzle flash
    }
    else this.beam(from, to, 0xff4030, 0.04, 0.12);
    this.burst(to, 3, kind === "drone" ? 0xff5030 : 0xffd080, 2.5, 0.25);
  }

  /** jagged arc through a list of points (tesla) */
  zap(points: THREE.Vector3[]) {
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[i], p1 = points[i + 1];
      const segs = 5;
      a.copy(p0);
      for (let k = 1; k <= segs; k++) {
        b.lerpVectors(p0, p1, k / segs);
        if (k < segs) b.add(this.v.set((Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.5));
        this.beam(a, b, 0x9fd0ff, 0.05, 0.16);
        a.copy(b);
      }
      this.burst(p1, 4, 0xa0d8ff, 3, 0.3);
    }
  }

  burst(at: THREE.Vector3, n: number, color: THREE.ColorRepresentation, speed: number, life: number, size = 0.05) {
    for (let k = 0; k < n; k++) {
      const s = this.sp[this.spNext++ % SPARKS];
      s.p.copy(at);
      s.v.set(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).normalize().multiplyScalar(speed * (0.4 + Math.random()));
      s.life = s.max = life * (0.6 + Math.random() * 0.6);
      s.size = size * (0.6 + Math.random() * 0.8);
      s.color.set(color);
      s.debris = size >= 0.1 && s.color.r < 0.5;
    }
  }

  explode(at: THREE.Vector3, size: number) {
    // leave a burn on the ground
    const si = this.scorchNext++ % SCORCHES;
    const sz = 1.4 + size * 1.8;
    this.q.setFromAxisAngle(this.v.set(0, 1, 0), Math.random() * Math.PI * 2);
    this.m.compose(this.s.set(at.x, 0.012 + (si % 7) * 0.0005, at.z), this.q, this.v.set(sz, 1, sz));
    this.scorch.setMatrixAt(si, this.m);
    this.scorch.instanceMatrix.needsUpdate = true;
    const i = this.blastNext++ % BLASTS;
    this.blastLife[i] = 1;
    this.blastSize[i] = 0.8 + size * 1.6;
    this.blasts[i].position.copy(at);
    this.blasts[i].visible = true;
    this.burst(at, 14 + Math.round(size * 10), 0xffb050, 5 + size * 2, 0.6, 0.07);
    this.burst(at, 10 + Math.round(size * 8), 0x6a7078, 4.5, 1.6, 0.16 + size * 0.06); // metal debris
  }

  update(dt: number) {
    for (let i = 0; i < BEAMS; i++) {
      if (this.beamLife[i] <= 0) continue;
      this.beamLife[i] -= dt;
      const k = Math.max(0, this.beamLife[i] / this.beamMax[i]);
      if (k <= 0) this.beams.setMatrixAt(i, this.m.makeScale(0, 0, 0));
      else this.beams.setMatrixAt(i, this.beamMat[i]);
      this.beams.setColorAt(i, this.c.copy(this.beamColor[i]).multiplyScalar(k * 2.2));
    }
    this.beams.instanceMatrix.needsUpdate = true;
    this.beams.instanceColor!.needsUpdate = true;

    for (let i = 0; i < SPARKS; i++) {
      const s = this.sp[i];
      if (s.life <= 0) continue;
      s.life -= dt;
      s.v.y -= 9 * dt;
      s.p.addScaledVector(s.v, dt);
      if (s.p.y < 0.02) { s.p.y = 0.02; s.v.multiplyScalar(0.4); s.v.y = Math.abs(s.v.y) * 0.3; }
      const k = Math.max(0, s.life / s.max);
      const sz = k > 0 ? s.size : 0;
      const sp = s.v.length();
      if (!s.debris && sp > 0.2) {
        // sparks are streaks along their motion, not little cubes
        this.q.setFromUnitVectors(this.zAxis, this.v.copy(s.v).divideScalar(sp));
        this.m.compose(s.p, this.q, this.s.set(sz * 0.3, sz * 0.3, sz * (1.5 + sp * 0.5)));
      } else {
        this.q.setFromAxisAngle(this.zAxis, s.life * 7);
        this.m.compose(s.p, this.q, this.s.set(sz, sz, sz));
      }
      this.sparks.setMatrixAt(i, this.m);
      this.sparks.setColorAt(i, this.c.copy(s.color).multiplyScalar(0.4 + k * 1.6));
    }
    this.sparks.instanceMatrix.needsUpdate = true;
    this.sparks.instanceColor!.needsUpdate = true;

    for (let i = 0; i < BLASTS; i++) {
      if (this.blastLife[i] <= 0) continue;
      this.blastLife[i] -= dt * 2.6;
      const k = Math.max(0, this.blastLife[i]);
      const b = this.blasts[i];
      b.scale.setScalar(this.blastSize[i] * (1.2 - k));
      (b.material as THREE.MeshBasicMaterial).opacity = k * 0.8;
      if (k <= 0) b.visible = false;
    }
  }
}
