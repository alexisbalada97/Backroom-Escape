import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { CELL, GRID, HALF } from "./config";
import { World, ROCK, ROCKS, GATES, SHOP_CELL, CORE_RADIUS, cellX, cellZ } from "./world";

/**
 * The yard around the reactor, at night: a concrete slab with a painted
 * build grid, a perimeter wall with three breached gates, concrete cover
 * blocks, the reactor core and the supply terminal. All textures are drawn
 * on canvases at boot — like the rest of the repo, no asset files.
 */

const WALL_H = 4.2;

function canvasTex(size: number, draw: (g: CanvasRenderingContext2D, s: number) => void, repeat = 1) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  draw(c.getContext("2d")!, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 4;
  return t;
}

function noise(g: CanvasRenderingContext2D, s: number, base: number, spread: number, n: number) {
  for (let i = 0; i < n; i++) {
    const v = base + (Math.random() - 0.5) * spread;
    g.fillStyle = `rgb(${v},${v},${v * 1.02})`;
    const r = Math.random() * 3 + 0.5;
    g.fillRect(Math.random() * s, Math.random() * s, r, r);
  }
}

/** concrete slab: one texture tile = 4×4 build cells, grid lines painted on */
function groundTexture() {
  const tiles = (GRID * CELL) / (CELL * 4);
  return canvasTex(512, (g, s) => {
    g.fillStyle = "#5e6064";
    g.fillRect(0, 0, s, s);
    noise(g, s, 96, 28, 9000);
    // oil stains
    for (let i = 0; i < 5; i++) {
      const x = Math.random() * s, y = Math.random() * s, r = 20 + Math.random() * 60;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, "rgba(20,18,16,0.35)");
      gr.addColorStop(1, "rgba(20,18,16,0)");
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // build grid: faint lines every cell, a stronger seam every 4
    g.strokeStyle = "rgba(255,255,255,0.07)";
    g.lineWidth = 2;
    for (let i = 0; i <= 4; i++) {
      const p = (i / 4) * s;
      g.beginPath(); g.moveTo(p, 0); g.lineTo(p, s); g.stroke();
      g.beginPath(); g.moveTo(0, p); g.lineTo(s, p); g.stroke();
    }
    g.strokeStyle = "rgba(10,10,10,0.55)";
    g.lineWidth = 4;
    g.strokeRect(0, 0, s, s);
  }, tiles);
}

/**
 * Floor paint for the whole yard on one canvas: a hazard ring around the
 * reactor's no-build zone, lane arrows from each gate, stencils, scorch.
 */
function markingsTexture() {
  const S = 2048, px = S / (GRID * CELL); // pixels per meter
  return canvasTex(S, (g) => {
    g.clearRect(0, 0, S, S);
    const W = (x: number) => (x + HALF) * px; // world -> canvas
    // scorch marks and oil
    for (let i = 0; i < 40; i++) {
      const x = Math.random() * S, y = Math.random() * S, r = 20 + Math.random() * 90;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, "rgba(8,6,4,0.55)");
      gr.addColorStop(1, "rgba(8,6,4,0)");
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // hazard ring around the core (the no-build radius)
    const c = W(0), rIn = 3.0 * px, rOut = 3.45 * px;
    g.save();
    g.beginPath();
    g.arc(c, c, rOut, 0, Math.PI * 2);
    g.arc(c, c, rIn, 0, Math.PI * 2, true);
    g.clip();
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 24) {
      g.fillStyle = Math.round(a / (Math.PI / 24)) % 2 ? "rgba(230,190,40,0.85)" : "rgba(20,20,20,0.85)";
      g.beginPath();
      g.moveTo(c, c);
      g.arc(c, c, rOut + 4, a, a + Math.PI / 24);
      g.fill();
    }
    g.restore();
    g.strokeStyle = "rgba(64,224,255,0.35)";
    g.lineWidth = 4;
    g.beginPath();
    g.arc(c, c, 4.2 * px, 0, Math.PI * 2);
    g.stroke();
    // lane arrows: from each gate toward the core
    const lane = (fx: number, fz: number, tx: number, tz: number) => {
      const steps = 6;
      for (let i = 1; i <= steps; i++) {
        const k = i / (steps + 1);
        const x = W(fx + (tx - fx) * k), y = W(fz + (tz - fz) * k);
        const ang = Math.atan2(W(tz) - W(fz), W(tx) - W(fx));
        g.save();
        g.translate(x, y);
        g.rotate(ang);
        g.fillStyle = "rgba(255,90,60,0.45)";
        g.beginPath();
        g.moveTo(18, 0); g.lineTo(-10, -14); g.lineTo(-4, 0); g.lineTo(-10, 14);
        g.closePath();
        g.fill();
        g.restore();
      }
    };
    lane(0, -HALF + 1, 0, -6);
    lane(-HALF + 1, 0, -6, 0);
    lane(HALF - 1, 0, 6, 0);
    // stencils
    g.fillStyle = "rgba(230,230,220,0.28)";
    g.font = `bold ${Math.round(1.4 * px)}px monospace`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.save();
    g.translate(W(0), W(9));
    g.fillText("R-7 CORE", 0, 0);
    g.restore();
    g.save();
    g.translate(W(0), W(-HALF + 4));
    g.fillText("GATE N", 0, 0);
    g.restore();
    g.save();
    g.translate(W(-HALF + 4), W(0));
    g.rotate(-Math.PI / 2);
    g.fillText("GATE W", 0, 0);
    g.restore();
    g.save();
    g.translate(W(HALF - 4), W(0));
    g.rotate(Math.PI / 2);
    g.fillText("GATE E", 0, 0);
    g.restore();
  });
}

/** corrugated container side: vertical ribs, rust streaks, a stencil */
function containerTexture() {
  return canvasTex(512, (g, s) => {
    g.fillStyle = "#c8c8c8";
    g.fillRect(0, 0, s, s);
    // ribs
    for (let x = 0; x < s; x += 32) {
      const gr = g.createLinearGradient(x, 0, x + 32, 0);
      gr.addColorStop(0, "rgba(0,0,0,0.25)");
      gr.addColorStop(0.5, "rgba(255,255,255,0.18)");
      gr.addColorStop(1, "rgba(0,0,0,0.25)");
      g.fillStyle = gr;
      g.fillRect(x, 0, 32, s);
    }
    // top/bottom rails
    g.fillStyle = "rgba(20,20,20,0.5)";
    g.fillRect(0, 0, s, 18);
    g.fillRect(0, s - 22, s, 22);
    // rust streaks
    for (let i = 0; i < 40; i++) {
      const x = Math.random() * s, y = Math.random() * s * 0.6, l = 40 + Math.random() * 160;
      const gr = g.createLinearGradient(0, y, 0, y + l);
      gr.addColorStop(0, "rgba(110,50,20,0.55)");
      gr.addColorStop(1, "rgba(110,50,20,0)");
      g.fillStyle = gr;
      g.fillRect(x, y, 3 + Math.random() * 6, l);
    }
    noise(g, s, 140, 60, 3000);
    // stencil
    g.fillStyle = "rgba(240,240,230,0.55)";
    g.font = "bold 44px monospace";
    g.fillText(`RX-${Math.floor(100 + Math.random() * 899)}`, 40, 110);
  });
}

function wallTexture() {
  return canvasTex(256, (g, s) => {
    g.fillStyle = "#3b3f44";
    g.fillRect(0, 0, s, s);
    noise(g, s, 64, 22, 3000);
    g.fillStyle = "rgba(0,0,0,0.35)";
    for (let x = 0; x < s; x += s / 4) g.fillRect(x, 0, 3, s);
    g.fillRect(0, s * 0.62, s, 4);
    // hazard band near the floor
    for (let x = -s; x < s * 2; x += 32) {
      g.fillStyle = "#c9a227";
      g.beginPath();
      g.moveTo(x, s); g.lineTo(x + 16, s); g.lineTo(x + 40, s - 24); g.lineTo(x + 24, s - 24);
      g.fill();
    }
  });
}


export interface ArenaHandles {
  coreGlow: THREE.MeshStandardMaterial;
  coreRings: THREE.Object3D[];
  coreLight: THREE.PointLight;
  coreBar: THREE.Mesh;
  coreBarBg: THREE.Mesh;
  shopPanelAnchor: THREE.Object3D;
  shopZone: THREE.Mesh;
  sun: THREE.DirectionalLight;
  beamMat: THREE.ShaderMaterial;
  beacon: THREE.Mesh;
  gateMat: THREE.MeshStandardMaterial;
  gateLights: THREE.PointLight[];
}

export function buildArena(scene: THREE.Scene, world: World): ArenaHandles {
  scene.background = new THREE.Color(0x0b1220);
  scene.fog = new THREE.Fog(0x161b26, 30, 110);

  scene.add(new THREE.HemisphereLight(0x8fa4c8, 0x2a2620, 1.6));
  const sun = new THREE.DirectionalLight(0xc8d6ff, 2.4);
  sun.position.set(-18, 34, 14);
  sun.target.position.set(0, 0, 0);
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -HALF - 4;
  sc.right = sc.top = HALF + 4;
  sc.near = 5;
  sc.far = 90;
  sun.shadow.bias = -0.0015;
  scene.add(sun, sun.target);

  // ground
  const groundMat = new THREE.MeshStandardMaterial({ map: groundTexture(), roughness: 0.92 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(GRID * CELL, GRID * CELL), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
  // painted markings + scorch over the slab: one transparent decal layer
  const decal = new THREE.Mesh(
    new THREE.PlaneGeometry(GRID * CELL, GRID * CELL),
    new THREE.MeshStandardMaterial({ map: markingsTexture(), transparent: true, roughness: 0.75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 }),
  );
  decal.rotation.x = -Math.PI / 2;
  decal.position.y = 0.005;
  decal.receiveShadow = true;
  scene.add(decal);

  // rain puddles: a glossy layer only where the alpha map says so — they
  // pick up the sky, the windows and the reactor column via the env map
  const puddleAlpha = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 1024;
    const g = c.getContext("2d")!;
    g.fillStyle = "#000";
    g.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 26; i++) {
      const x = Math.random() * 1024, y = Math.random() * 1024;
      for (let k = 0; k < 6; k++) {
        const r = 10 + Math.random() * 38;
        const gr = g.createRadialGradient(x + (Math.random() - 0.5) * 50, y + (Math.random() - 0.5) * 30, 0, x, y, r);
        gr.addColorStop(0, "rgba(255,255,255,0.9)");
        gr.addColorStop(0.7, "rgba(255,255,255,0.6)");
        gr.addColorStop(1, "rgba(255,255,255,0)");
        g.fillStyle = gr;
        g.fillRect(x - r - 30, y - r - 30, r * 2 + 60, r * 2 + 60);
      }
    }
    return new THREE.CanvasTexture(c);
  })();
  const puddles = new THREE.Mesh(
    new THREE.PlaneGeometry(GRID * CELL, GRID * CELL),
    new THREE.MeshStandardMaterial({
      color: 0x3a4250,
      roughness: 0.05,
      metalness: 0.6,
      envMapIntensity: 3.2,
      alphaMap: puddleAlpha,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1.5,
    }),
  );
  puddles.rotation.x = -Math.PI / 2;
  puddles.position.y = 0.008;
  puddles.receiveShadow = true;
  puddles.name = "puddles";
  scene.add(puddles);

  // the world outside the wall: dark gravel so the horizon isn't a void
  const outside = new THREE.Mesh(
    new THREE.RingGeometry(HALF * 1.4, 160, 4, 1),
    new THREE.MeshStandardMaterial({ color: 0x14130f, roughness: 1 }),
  );
  outside.rotation.x = -Math.PI / 2;
  outside.rotation.z = Math.PI / 4;
  outside.position.y = -0.01;
  scene.add(outside);
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(HALF * 2.9, HALF * 2.9),
    new THREE.MeshStandardMaterial({ color: 0x1b1a16, roughness: 1 }),
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -0.02;
  scene.add(apron);

  // perimeter wall with three gate openings
  const wallMat = new THREE.MeshStandardMaterial({ map: wallTexture(), roughness: 0.8, metalness: 0.2 });
  const wallGeos: THREE.BufferGeometry[] = [];
  const gateHalf = CELL * 1.6;
  const seg = (x: number, z: number, w: number, d: number) => {
    const g = new THREE.BoxGeometry(w, WALL_H, d);
    g.translate(x, WALL_H / 2, z);
    wallGeos.push(g);
  };
  const T = 0.6, E = HALF + T / 2;
  // north (gate) / south (solid)
  seg(-(HALF + gateHalf) / 2, -E, HALF - gateHalf + T, T);
  seg((HALF + gateHalf) / 2, -E, HALF - gateHalf + T, T);
  seg(0, E, HALF * 2 + T * 2, T);
  // west / east (gates)
  for (const sx of [-1, 1]) {
    seg(sx * E, -(HALF + gateHalf) / 2, T, HALF - gateHalf);
    seg(sx * E, (HALF + gateHalf) / 2, T, HALF - gateHalf);
  }
  // a thin lit strip along the top of every wall segment
  const stripGeos = wallGeos.map((g) => {
    g.computeBoundingBox();
    const bb = g.boundingBox!;
    const sx = bb.max.x - bb.min.x, sz = bb.max.z - bb.min.z;
    const strip = new THREE.BoxGeometry(sx > sz ? sx : 0.08, 0.06, sx > sz ? 0.08 : sz);
    // on the inner face, just under the top
    const cx = (bb.max.x + bb.min.x) / 2, cz = (bb.max.z + bb.min.z) / 2;
    const inward = sx > sz ? -Math.sign(cz) * (sz / 2 + 0.03) : 0;
    const inwardX = sx > sz ? 0 : -Math.sign(cx) * (sx / 2 + 0.03);
    strip.translate(cx + inwardX, WALL_H - 0.35, cz + inward);
    return strip;
  });
  const strips = new THREE.Mesh(
    mergeGeometries(stripGeos),
    new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffb050, emissiveIntensity: 1.5 }),
  );
  scene.add(strips);
  const walls = new THREE.Mesh(mergeGeometries(wallGeos), wallMat);
  walls.castShadow = walls.receiveShadow = true;
  scene.add(walls);

  // gate frames: red warning lights, the only red in the yard
  const gateMat = new THREE.MeshStandardMaterial({ color: 0x15161a, emissive: 0xff2010, emissiveIntensity: 1.5 });
  const gateLights: THREE.PointLight[] = [];
  const gatePos: [number, number, number][] = [[0, -HALF, 0], [-HALF, 0, Math.PI / 2], [HALF, 0, Math.PI / 2]];
  for (const [x, z, r] of gatePos) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(gateHalf * 2 + 0.6, 0.25, 0.7), gateMat);
    beam.position.set(x, WALL_H - 0.2, z);
    beam.rotation.y = r;
    scene.add(beam);
    const l = new THREE.PointLight(0xff3020, 6, 12, 1.6);
    l.position.set(x * 0.95, 3, z * 0.95);
    scene.add(l);
    gateLights.push(l);
  }
  void GATES;

  // cover: stacks of shipping containers, one per obstacle cluster
  const ribTex = containerTexture();
  const palette = [0x8a3324, 0x2f5d7c, 0x3e6b3a, 0x9a7a2a, 0x5c5f66];
  ROCKS.forEach(([x, z, w, d], i) => {
    const sx = w * CELL, sz = d * CELL;
    const h = 2.45;
    const long = sx >= sz;
    const tex = ribTex.clone();
    tex.needsUpdate = true;
    tex.repeat.set(Math.max(1, (long ? sx : sz) / 3), 1);
    const mat = new THREE.MeshStandardMaterial({
      color: palette[i % palette.length],
      map: tex,
      metalness: 0.45,
      roughness: 0.6,
    });
    const box = new THREE.Mesh(new RoundedBoxGeometry(sx - 0.04, h, sz - 0.04, 2, 0.05), mat);
    box.position.set(-HALF + (x + w / 2) * CELL, h / 2, -HALF + (z + d / 2) * CELL);
    box.castShadow = box.receiveShadow = true;
    scene.add(box);
    // corner castings + a hazard band on top
    const cap = new THREE.Mesh(new THREE.BoxGeometry(sx + 0.02, 0.08, sz + 0.02), new THREE.MeshStandardMaterial({ color: 0x1a1c20, metalness: 0.6, roughness: 0.5 }));
    cap.position.set(box.position.x, h, box.position.z);
    scene.add(cap);
  });
  void ROCK;
  void world; // layout comes from ROCKS; kept for callers

  // floodlight masts in the corners — emissive heads only, the sun does the work
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x2b2e33, metalness: 0.6, roughness: 0.5 });
  const lampMat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xdde6ff, emissiveIntensity: 1.6 });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 9, 8), mastMat);
      mast.position.set(sx * (HALF - 1.2), 4.5, sz * (HALF - 1.2));
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.35, 0.6), lampMat);
      lamp.position.set(sx * (HALF - 1.6), 9, sz * (HALF - 1.6));
      lamp.lookAt(0, 0, 0);
      scene.add(mast, lamp);
    }
  }

  /* ------------------------------ the core ------------------------------ */
  const core = new THREE.Group();
  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(CORE_RADIUS, CORE_RADIUS + 0.25, 0.6, 6),
    new THREE.MeshStandardMaterial({ color: 0x2f3338, metalness: 0.7, roughness: 0.35 }),
  );
  plinth.position.y = 0.3;
  const column = new THREE.Mesh(
    new THREE.CylinderGeometry(0.55, 0.75, 3.4, 6),
    new THREE.MeshStandardMaterial({ color: 0x3a3f46, metalness: 0.7, roughness: 0.3 }),
  );
  column.position.y = 2.2;
  const coreGlow = new THREE.MeshStandardMaterial({
    color: 0x000000, emissive: 0x30e0ff, emissiveIntensity: 1.3,
  });
  const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.75, 2), coreGlow);
  orb.position.y = 4.4;
  const ringMat = new THREE.MeshStandardMaterial({ color: 0x777f88, metalness: 0.9, roughness: 0.25 });
  const rings: THREE.Object3D[] = [];
  for (let i = 0; i < 2; i++) {
    const r = new THREE.Mesh(new THREE.TorusGeometry(1.25 + i * 0.3, 0.06, 8, 40), ringMat);
    r.position.y = 4.4;
    rings.push(r);
    core.add(r);
  }
  // glowing slots up the column
  for (let i = 0; i < 6; i++) {
    const slot = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.6, 0.04), coreGlow);
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    slot.position.set(Math.sin(a) * 0.62, 2.2, Math.cos(a) * 0.62);
    slot.rotation.y = a;
    core.add(slot);
  }
  plinth.castShadow = column.castShadow = true;
  core.add(plinth, column, orb);
  scene.add(core);
  const coreLight = new THREE.PointLight(0x40e0ff, 26, 26, 1.5);
  coreLight.position.set(0, 4.4, 0);
  scene.add(coreLight);
  // energy column into the sky: you can find the core from anywhere
  const beamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(0.25, 0.9, 1.0) } },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying vec3 vN; varying vec3 vView;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix) * normal);
        vView = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform vec3 uColor;
      varying vec2 vUv; varying vec3 vN; varying vec3 vView;
      void main() {
        float core = pow(abs(dot(normalize(vN), normalize(vView))), 2.0);
        float fade = (1.0 - vUv.y) * smoothstep(0.0, 0.02, vUv.y);
        float pulse = 0.75 + 0.25 * sin(vUv.y * 40.0 - uTime * 6.0);
        gl_FragColor = vec4(uColor * core * fade * pulse * 0.9, 1.0);
      }`,
  });
  const skyBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.5, 70, 16, 1, true), beamMat);
  skyBeam.position.y = 4.4 + 35;
  scene.add(skyBeam);

  // health bar floating over the core, readable from anywhere in the yard
  const coreBarBg = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 0.2),
    new THREE.MeshBasicMaterial({ color: 0x101010, transparent: true, opacity: 0.7, fog: false, depthWrite: false }),
  );
  coreBarBg.position.set(0, 6, 0);
  const coreBar = new THREE.Mesh(
    new THREE.PlaneGeometry(2.5, 0.12),
    new THREE.MeshBasicMaterial({ color: 0x40e0ff, fog: false }),
  );
  coreBar.position.set(0, 6, 0.01);
  scene.add(coreBarBg, coreBar);

  /* ------------------------------ the shop ------------------------------ */
  const sx = cellX(SHOP_CELL.gx), sz = cellZ(SHOP_CELL.gz);
  const kiosk = new THREE.Group();
  kiosk.position.set(sx, 0, sz);
  // face the player's spawn side (roughly toward +z/+x quadrant center)
  kiosk.rotation.y = Math.atan2(3 - sx, 7 - sz);
  const yellow = new THREE.MeshStandardMaterial({ color: 0xd4aa2c, metalness: 0.35, roughness: 0.5 });
  const kBody = new THREE.Mesh(new RoundedBoxGeometry(1.3, 1.05, 0.75, 3, 0.08), yellow);
  kBody.position.y = 0.53;
  kBody.castShadow = true;
  const counter = new THREE.Mesh(new RoundedBoxGeometry(1.42, 0.08, 0.86, 2, 0.03), mastMat);
  counter.position.y = 1.08;
  // vents on the front
  for (let i = 0; i < 4; i++) {
    const vent = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.035, 0.02), mastMat);
    vent.position.set(0, 0.3 + i * 0.09, 0.38);
    kiosk.add(vent);
  }
  const kPost = new THREE.Mesh(new RoundedBoxGeometry(0.14, 1.5, 0.14, 2, 0.04), mastMat);
  kPost.position.set(0, 1.85, -0.25);
  // lit sign over the screen
  const signC = document.createElement("canvas");
  signC.width = 512;
  signC.height = 96;
  const sg = signC.getContext("2d")!;
  sg.fillStyle = "#120d02";
  sg.fillRect(0, 0, 512, 96);
  sg.fillStyle = "#ffcf40";
  sg.font = "bold 64px monospace";
  sg.textAlign = "center";
  sg.textBaseline = "middle";
  sg.fillText("SUPPLY", 256, 50);
  const signTex = new THREE.CanvasTexture(signC);
  signTex.colorSpace = THREE.SRGBColorSpace;
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(1.0, 0.19),
    new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: signTex, emissiveIntensity: 1.6 }),
  );
  sign.position.set(0, 2.62, 0.02);
  const signBox = new THREE.Mesh(new RoundedBoxGeometry(1.1, 0.26, 0.08, 2, 0.03), mastMat);
  signBox.position.set(0, 2.62, -0.03);
  // rotating amber beacon so you can find the shop across the yard
  const beaconMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffa020, emissiveIntensity: 2.2, transparent: true, opacity: 0.9 });
  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.18, 12), beaconMat);
  beacon.position.set(0, 2.88, -0.03);
  kiosk.add(kBody, counter, kPost, signBox, sign, beacon);
  kiosk.userData.beacon = beacon;
  scene.add(kiosk);
  // where the interactive shop panel sits (engine attaches it)
  const shopPanelAnchor = new THREE.Object3D();
  shopPanelAnchor.position.set(0, 1.75, 0.05);
  shopPanelAnchor.rotation.x = -0.12;
  kiosk.add(shopPanelAnchor);
  // yellow ring marking the shop zone
  const shopZone = new THREE.Mesh(
    new THREE.RingGeometry(2.7, 2.85, 48),
    new THREE.MeshBasicMaterial({ color: 0xe8c040, transparent: true, opacity: 0.55, depthWrite: false }),
  );
  shopZone.rotation.x = -Math.PI / 2;
  shopZone.position.set(sx, 0.02, sz);
  scene.add(shopZone);

  return { coreGlow, coreRings: rings, coreLight, coreBar, coreBarBg, shopPanelAnchor, shopZone, sun, beamMat, beacon: kiosk.userData.beacon as THREE.Mesh, gateMat, gateLights };
}

export const SHOP_POS = new THREE.Vector3(cellX(SHOP_CELL.gx), 0, cellZ(SHOP_CELL.gz));
export const SHOP_RADIUS = 3;
