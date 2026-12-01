import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CELL, GRID, HALF } from "./config";
import { World, ROCK, GATES, SHOP_CELL, CORE_RADIUS, cellX, cellZ } from "./world";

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

function blockTexture() {
  return canvasTex(256, (g, s) => {
    g.fillStyle = "#6d6a64";
    g.fillRect(0, 0, s, s);
    noise(g, s, 104, 30, 4000);
    g.strokeStyle = "rgba(0,0,0,0.3)";
    g.lineWidth = 3;
    g.strokeRect(4, 4, s - 8, s - 8);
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
}

export function buildArena(scene: THREE.Scene, world: World): ArenaHandles {
  scene.background = new THREE.Color(0x0b1220);
  scene.fog = new THREE.Fog(0x0b1220, 34, 95);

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
  const walls = new THREE.Mesh(mergeGeometries(wallGeos), wallMat);
  walls.castShadow = walls.receiveShadow = true;
  scene.add(walls);

  // gate frames: red warning lights, the only red in the yard
  const gateMat = new THREE.MeshStandardMaterial({ color: 0x15161a, emissive: 0xff2010, emissiveIntensity: 1.5 });
  const gatePos: [number, number, number][] = [[0, -HALF, 0], [-HALF, 0, Math.PI / 2], [HALF, 0, Math.PI / 2]];
  for (const [x, z, r] of gatePos) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(gateHalf * 2 + 0.6, 0.25, 0.7), gateMat);
    beam.position.set(x, WALL_H - 0.2, z);
    beam.rotation.y = r;
    scene.add(beam);
    const l = new THREE.PointLight(0xff3020, 6, 12, 1.6);
    l.position.set(x * 0.95, 3, z * 0.95);
    scene.add(l);
  }
  void GATES;

  // cover blocks (merged, one draw call)
  const blockMat = new THREE.MeshStandardMaterial({ map: blockTexture(), roughness: 0.9 });
  const blockGeos: THREE.BufferGeometry[] = [];
  for (let gz = 0; gz < GRID; gz++) {
    for (let gx = 0; gx < GRID; gx++) {
      if (world.tile(gx, gz) !== ROCK) continue;
      const h = 2.1 + ((gx * 7 + gz * 13) % 5) * 0.08;
      const g = new THREE.BoxGeometry(CELL, h, CELL);
      g.translate(cellX(gx), h / 2, cellZ(gz));
      blockGeos.push(g);
    }
  }
  const blocks = new THREE.Mesh(mergeGeometries(blockGeos), blockMat);
  blocks.castShadow = blocks.receiveShadow = true;
  scene.add(blocks);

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
  const kBody = new THREE.Mesh(
    new THREE.BoxGeometry(1.2, 1.15, 0.7),
    new THREE.MeshStandardMaterial({ color: 0xc9a227, metalness: 0.3, roughness: 0.55 }),
  );
  kBody.position.y = 0.575;
  kBody.castShadow = true;
  const kPost = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.4, 0.12), mastMat);
  kPost.position.set(0, 1.85, -0.25);
  kiosk.add(kBody, kPost);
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

  return { coreGlow, coreRings: rings, coreLight, coreBar, coreBarBg, shopPanelAnchor, shopZone, sun };
}

export const SHOP_POS = new THREE.Vector3(cellX(SHOP_CELL.gx), 0, cellZ(SHOP_CELL.gz));
export const SHOP_RADIUS = 3;
