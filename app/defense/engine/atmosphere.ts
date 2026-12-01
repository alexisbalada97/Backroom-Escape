import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { HALF } from "./config";

/**
 * Everything that makes the yard feel like a place at night rather than a
 * grey box: a gradient sky with stars, a dead city on the horizon with a
 * few lit windows, floodlight beams in the haze, drifting embers — and on
 * desktop a bloom + grading pass so emissive things actually glow.
 */

/**
 * Reflections for every metal surface: render the sky + city once into a
 * prefiltered environment map. Robots and turrets then pick up the orange
 * horizon and the lit windows instead of reading as flat grey plastic.
 */
export function bakeEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  const envScene = new THREE.Scene();
  buildSky(envScene);
  // a few big soft "lamps" so highlights have somewhere to come from
  const lamp = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 3.2, 3.6) });
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(6, 12, 8), lamp);
    m.position.set(x * 60, 45, z * 60);
    envScene.add(m);
  }
  const core = new THREE.Mesh(new THREE.SphereGeometry(5, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 2.4, 3) }));
  core.position.set(0, 10, 0);
  envScene.add(core);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshBasicMaterial({ color: 0x1c1f24 }));
  ground.rotation.x = -Math.PI / 2;
  envScene.add(ground);
  const pmrem = new THREE.PMREMGenerator(renderer);
  // far plane must reach the sky dome (r=180) and the city ring — the default 100 misses both
  const rt = pmrem.fromScene(envScene, 0.02, 0.1, 400);
  scene.environment = rt.texture;
  scene.environmentIntensity = 0.55;
  pmrem.dispose();
  envScene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  });
}

export function buildSky(scene: THREE.Scene) {
  // gradient dome: deep navy overhead, a sodium-orange glow at the horizon
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(180, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {},
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
        void main() {
          float h = clamp(vDir.y, -0.2, 1.0);
          vec3 zenith = vec3(0.012, 0.02, 0.05);
          vec3 mid = vec3(0.04, 0.06, 0.12);
          vec3 horizon = vec3(0.32, 0.16, 0.08);
          vec3 col = mix(horizon, mid, smoothstep(0.0, 0.18, h));
          col = mix(col, zenith, smoothstep(0.18, 0.75, h));
          // stars
          vec3 cell = floor(vDir * 260.0);
          float s = hash(cell);
          float star = step(0.9965, s) * smoothstep(0.1, 0.4, h) * (0.5 + 0.5 * hash(cell + 3.1));
          col += vec3(star) * 1.6;
          gl_FragColor = vec4(col, 1.0);
        }`,
    }),
  );
  dome.renderOrder = -10;
  scene.add(dome);

  // the dead city: dark blocks on a ring, windows lit on the facades that face the yard
  const rng = mulberry(7);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const UPV = new THREE.Vector3(0, 1, 0);
  const blocks: THREE.Matrix4[] = [];
  const wins: { m: THREE.Matrix4; c: THREE.Color }[] = [];
  for (let i = 0; i < 80; i++) {
    const a = (i / 80) * Math.PI * 2 + rng() * 0.04;
    const r = 118 + rng() * 28;
    const w = 7 + rng() * 12, d = 7 + rng() * 9, h = 10 + Math.pow(rng(), 2) * 55;
    q.setFromAxisAngle(UPV, a); // local +z points away from the yard
    const center = new THREE.Vector3(Math.sin(a) * r, h / 2 - 1, Math.cos(a) * r);
    blocks.push(new THREE.Matrix4().compose(center, q, new THREE.Vector3(w, h, d)));
    // window grid on the yard-facing side (local -z face), sparsely lit
    const face = center.clone().add(new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)).multiplyScalar(d / 2 + 0.05));
    const right = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a));
    const lit = 0.06 + rng() * 0.14;
    for (let fy = 2.5; fy < h - 2; fy += 3.2) {
      for (let fx = -w / 2 + 1.5; fx < w / 2 - 1; fx += 2.4) {
        if (rng() > lit) continue;
        const pos = face.clone().addScaledVector(right, fx);
        pos.y = fy;
        const warm = rng() < 0.8;
        wins.push({
          m: new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(UPV, a + Math.PI), new THREE.Vector3(1, 1, 1)),
          c: new THREE.Color(warm ? 1.6 : 0.7, warm ? 1.0 : 1.1, warm ? 0.45 : 1.6).multiplyScalar(0.35 + rng() * 0.5),
        });
      }
    }
  }
  const city = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x07090d, fog: false }),
    blocks.length,
  );
  blocks.forEach((b, i) => city.setMatrixAt(i, b));
  scene.add(city);
  const windows = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(1.1, 1.5),
    new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }),
    Math.max(1, wins.length),
  );
  wins.forEach((wn, i) => {
    windows.setMatrixAt(i, wn.m);
    windows.setColorAt(i, wn.c);
  });
  windows.count = wins.length;
  void m;
  scene.add(windows);
}

/** soft additive light cones under the corner floodlights */
export function buildBeams(scene: THREE.Scene) {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      varying float vY;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        vY = uv.y;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix) * normal);
        vView = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      varying float vY;
      varying vec3 vN;
      varying vec3 vView;
      void main() {
        // brightest near the lamp, fading toward the ground; soft edges
        float edge = pow(abs(dot(vN, vView)), 1.5);
        float a = pow(vY, 1.6) * edge * 0.11;
        gl_FragColor = vec4(vec3(0.75, 0.82, 1.0) * a, 1.0);
      }`,
  });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const len = 16;
      const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 7, len, 24, 1, true), mat);
      const top = new THREE.Vector3(sx * (HALF - 1.6), 9, sz * (HALF - 1.6));
      const aim = new THREE.Vector3(sx * (HALF - 14), 0, sz * (HALF - 14));
      const dir = aim.clone().sub(top).normalize();
      cone.position.copy(top).addScaledVector(dir, len / 2);
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
      cone.name = "beam";
      scene.add(cone);
    }
  }
  return mat;
}

/** slow embers / ash drifting through the yard (one Points draw call) */
export class Embers {
  private pts: THREE.Points;
  private vel: Float32Array;
  constructor(scene: THREE.Scene, count = 260) {
    const pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * HALF * 2.2;
      pos[i * 3 + 1] = Math.random() * 14;
      pos[i * 3 + 2] = (Math.random() - 0.5) * HALF * 2.2;
      this.vel[i * 3] = 0.15 + Math.random() * 0.3;
      this.vel[i * 3 + 1] = 0.05 + Math.random() * 0.25;
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * 0.2;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.pts = new THREE.Points(
      g,
      new THREE.PointsMaterial({
        color: new THREE.Color(1.6, 0.7, 0.25),
        size: 0.045,
        map: dotTexture(),
        alphaTest: 0.01,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    this.pts.frustumCulled = false;
    this.pts.name = "embers";
    scene.add(this.pts);
  }
  update(dt: number, t: number) {
    const a = this.pts.geometry.getAttribute("position") as THREE.BufferAttribute;
    const p = a.array as Float32Array;
    for (let i = 0; i < p.length; i += 3) {
      p[i] += (this.vel[i] + Math.sin(t * 0.7 + i) * 0.1) * dt;
      p[i + 1] += this.vel[i + 1] * dt;
      p[i + 2] += this.vel[i + 2] * dt;
      if (p[i + 1] > 14 || p[i] > HALF * 1.1) {
        p[i] = -HALF * 1.1 + Math.random() * HALF;
        p[i + 1] = 0.2;
        p[i + 2] = (Math.random() - 0.5) * HALF * 2.2;
      }
    }
    a.needsUpdate = true;
  }
}

/** desktop-only post: bloom, then a vignette + slight teal/orange grade */
export class PostFX {
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, w: number, h: number) {
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w / 2, h / 2), 0.75, 0.55, 0.82);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, uHurt: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform float uHurt;
        varying vec2 vUv;
        void main() {
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          float l = dot(c, vec3(0.299, 0.587, 0.114));
          // teal shadows, warm highlights
          c = mix(c, c * vec3(0.9, 1.02, 1.08), (1.0 - l) * 0.5);
          c = mix(c, c * vec3(1.06, 1.0, 0.92), l * 0.4);
          vec2 q = vUv - 0.5;
          float vig = smoothstep(0.85, 0.25, length(q));
          c *= mix(0.55, 1.0, vig);
          // damage: red edges
          c = mix(c, vec3(0.6, 0.02, 0.02), uHurt * (1.0 - vig) * 0.9);
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    this.composer.addPass(this.grade);
    this.setSize(w, h, renderer.getPixelRatio());
  }

  setSize(w: number, h: number, pr: number) {
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w / 2, h / 2);
  }

  render(hurt: number) {
    this.grade.uniforms.uHurt.value = hurt;
    this.composer.render();
  }

  dispose() {
    this.composer.dispose();
  }
}

/**
 * VR has no bloom (post-processing can't run per eye), so the brightest
 * things get a soft additive halo sprite instead. Hidden on desktop, where
 * real bloom does the job.
 */
export function buildHalos(scene: THREE.Scene): THREE.Group {
  const g = new THREE.Group();
  const tex = dotTexture();
  const add = (x: number, y: number, z: number, size: number, color: THREE.ColorRepresentation, opacity = 0.6) => {
    const sp = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: tex, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }),
    );
    sp.position.set(x, y, z);
    sp.scale.setScalar(size);
    g.add(sp);
    return sp;
  };
  add(0, 4.4, 0, 6.5, 0x40e0ff, 0.55); // reactor orb
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(sx * (HALF - 1.6), 9, sz * (HALF - 1.6), 4, 0xdde6ff, 0.5); // floodlights
  for (const [x, z] of [[0, -HALF], [-HALF, 0], [HALF, 0]]) add(x, 4, z, 5, 0xff3020, 0.45); // gates
  g.visible = false;
  scene.add(g);
  return g;
}

/** soft round dot so points aren't squares */
function dotTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  gr.addColorStop(0, "rgba(255,255,255,1)");
  gr.addColorStop(0.4, "rgba(255,255,255,0.5)");
  gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
