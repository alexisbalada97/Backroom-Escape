import * as THREE from "three";
import { CELL, GeoBuilder, WALL_H } from "./level";
import { makeCeilingMaps, makeMarbleMaps } from "./textures";

/**
 * The stairwell — the one part of the building that is not a maze.
 *
 * It is modelled on the reference photographs: a dog-leg (half-turn) stair in
 * a plain rendered shaft. You climb a flight, meet a half landing with a
 * window on it, turn 180 degrees and climb a second flight to arrive on the
 * floor above, directly over where you started. Cream travertine treads,
 * white walls, a dark tubular steel balustrade around the well.
 *
 * Two things fall out of that shape, and both matter:
 *
 *  - The geometry is *periodic*. One flight pair spans exactly one floor, so
 *    the same construction repeats at every level and the shaft is a single
 *    continuous space rather than a set of disconnected rooms.
 *  - Standing anywhere in it you can never see two corridors at once — the
 *    landing walls are in the way. That is what lets the building keep only
 *    the floors around you resident without any visible seam.
 */

/** Slab-to-slab spacing: the ceiling height plus the structural slab. */
export const FLOOR_H = WALL_H + 0.42;

/** The shaft is this many cells on each axis — 2 cells is 6.4m. */
export const STAIR_CELLS = 2;

/* Shaft-local geometry. Origin at the centre of the footprint, +Z toward the
 * half landing, -Z toward the corridor door. */

/** Half-extent of the shaft on both axes. */
const H = CELL; // 3.2
/** Where the floor-level landing ends and the flights begin. */
const Z_LOW = -1.28;
/** Where the flights end and the half landing begins. */
const Z_HIGH = 1.28;
/** Flights run between these, 2.56m of going each. */
const RUN = Z_HIGH - Z_LOW;

/** The two flights, either side of the open well. */
const FLIGHT_A_MIN = -3.0, FLIGHT_A_MAX = -0.5;
const FLIGHT_B_MIN = 0.5, FLIGHT_B_MAX = 3.0;
/** The well between them, closed off by the balustrade. */
const WELL_MIN = FLIGHT_A_MAX, WELL_MAX = FLIGHT_B_MIN;

/** Steps per flight — 9 risers of ~175mm over half a floor. */
const STEPS = 9;
const RISE = FLOOR_H / 2 / STEPS;
const GOING = RUN / STEPS;

/**
 * The doorway onto each floor's landing. It sits over the centre of the
 * shaft's west cell rather than the middle of the footprint, so it lines up
 * with a single maze cell and the corridor outside meets it square. It also
 * puts flight A straight ahead as you walk in.
 */
const DOOR_CX = -CELL / 2;
const DOOR_HALF = 0.62;
const DOOR_H = 2.05;

const WALL_T = 0.14; // shaft wall half-thickness

export interface StairPlacement {
  /** South-west cell of the 2x2 footprint, in level grid coordinates. */
  cellX: number;
  cellZ: number;
  /** World centre of the footprint. */
  centreX: number;
  centreZ: number;
}

export class Stairwell {
  readonly group = new THREE.Group();
  /** Local -> world offset of the shaft centre. */
  private ox: number;
  private oz: number;

  constructor(
    placement: StairPlacement,
    private floorCount: number,
    seed: number,
  ) {
    this.ox = placement.centreX;
    this.oz = placement.centreZ;
    this.build(seed);
  }

  /* ------------------------------ queries ------------------------------ */

  /** Is this world XZ inside the shaft footprint at all? */
  contains(x: number, z: number): boolean {
    const lx = x - this.ox;
    const lz = z - this.oz;
    return lx > -H && lx < H && lz > -H && lz < H;
  }

  /**
   * As `contains`, but with slack. Collision has to start applying just
   * before you cross the threshold, or you would sink a body radius into the
   * shaft wall before anything pushed back.
   */
  near(x: number, z: number, margin: number): boolean {
    const lx = x - this.ox;
    const lz = z - this.oz;
    const m = H + margin;
    return lx > -m && lx < m && lz > -m && lz < m;
  }

  /**
   * Height of the walking surface within one floor gap, for shaft-local XZ.
   * Returns a value in [0, FLOOR_H]: 0 on a floor landing, FLOOR_H/2 on a
   * half landing, and the tread height in between.
   */
  private localHeight(lx: number, lz: number): number {
    if (lz <= Z_LOW) return 0;
    if (lz >= Z_HIGH) return FLOOR_H / 2;
    if (lx < WELL_MIN) {
      // Flight A climbs with +Z. Snap to the tread, not the ramp — you want
      // to feel the steps under you, and it keeps the camera off a slope.
      const step = Math.floor((lz - Z_LOW) / GOING) + 1;
      return Math.min(STEPS, step) * RISE;
    }
    if (lx > WELL_MAX) {
      // Flight B climbs with -Z, starting where flight A left off.
      const step = Math.floor((Z_HIGH - lz) / GOING) + 1;
      return FLOOR_H / 2 + Math.min(STEPS, step) * RISE;
    }
    // Over the well — the balustrade keeps you out, but answer sanely.
    return FLOOR_H / 2;
  }

  /**
   * World height of the surface under (x, z), picking the storey whose
   * surface sits closest to `nearY`. The shaft repeats every FLOOR_H, so a
   * given XZ has a valid surface on every floor; the current height is what
   * disambiguates going up from coming down.
   */
  surfaceY(x: number, z: number, nearY: number): number {
    const local = this.localHeight(x - this.ox, z - this.oz);
    const n = Math.round((nearY - local) / FLOOR_H);
    const clamped = Math.max(0, Math.min(this.floorCount - 1, n));
    return local + clamped * FLOOR_H;
  }

  /**
   * World position of the doorway onto a given floor — the point just
   * outside the shaft, in the corridor. Agents path to this, then hand over
   * to the stair walk.
   */
  doorwayWorld(): { x: number; z: number } {
    return { x: this.ox + DOOR_CX, z: this.oz - H - 0.9 };
  }

  /** Squared XZ distance from a point to the doorway. */
  doorwayDistanceSq(x: number, z: number): number {
    const d = this.doorwayWorld();
    const dx = x - d.x;
    const dz = z - d.z;
    return dx * dx + dz * dz;
  }

  /**
   * The walk from one storey's landing to the next, as world XZ waypoints.
   * Something following you up cannot cut the corner — the balustrade is in
   * the way — so the route is the route a person takes: onto the landing, up
   * the west flight, across the half landing, up the east flight, out.
   *
   * Only ever called for adjacent storeys; `up` decides which way the flights
   * are walked.
   */
  transitPath(up: boolean): { x: number; z: number }[] {
    const aX = this.ox + (FLIGHT_A_MIN + FLIGHT_A_MAX) / 2;
    const bX = this.ox + (FLIGHT_B_MIN + FLIGHT_B_MAX) / 2;
    const zLanding = this.oz - H + 1.0;
    const zLow = this.oz + Z_LOW;
    const zHigh = this.oz + Z_HIGH;
    const zHalf = this.oz + H - 1.0;

    const upward = [
      { x: this.ox + DOOR_CX, z: zLanding },
      { x: aX, z: zLow },
      { x: aX, z: zHigh },
      { x: aX, z: zHalf },
      { x: bX, z: zHalf },
      { x: bX, z: zHigh },
      { x: bX, z: zLow },
      { x: this.ox + DOOR_CX, z: zLanding },
    ];
    return up ? upward : upward.slice().reverse();
  }

  /**
   * Slide a mover out of the shaft's solid parts. Mirrors Level.collide:
   * XZ only, called after the move has been applied.
   */
  collide(p: THREE.Vector3, radius: number) {
    const lx = p.x - this.ox;
    const lz = p.z - this.oz;

    const push = (minX: number, maxX: number, minZ: number, maxZ: number) => {
      const nx = Math.max(minX, Math.min(lx, maxX));
      const nz = Math.max(minZ, Math.min(lz, maxZ));
      const dx = lx - nx;
      const dz = lz - nz;
      const dSq = dx * dx + dz * dz;
      if (dSq >= radius * radius) return;
      if (dSq > 1e-9) {
        const d = Math.sqrt(dSq);
        p.x = this.ox + nx + (dx / d) * radius;
        p.z = this.oz + nz + (dz / d) * radius;
      } else {
        const l = lx - minX, r = maxX - lx, b = lz - minZ, f = maxZ - lz;
        const m = Math.min(l, r, b, f);
        if (m === l) p.x = this.ox + minX - radius;
        else if (m === r) p.x = this.ox + maxX + radius;
        else if (m === b) p.z = this.oz + minZ - radius;
        else p.z = this.oz + maxZ + radius;
      }
    };

    // Shaft walls. The -Z wall is split around the doorway.
    push(-H - WALL_T, -H + WALL_T, -H, H); // west
    push(H - WALL_T, H + WALL_T, -H, H); // east
    push(-H, H, H - WALL_T, H + WALL_T); // north (the landing window wall)
    push(-H, DOOR_CX - DOOR_HALF, -H - WALL_T, -H + WALL_T); // south, west of the door
    push(DOOR_CX + DOOR_HALF, H, -H - WALL_T, -H + WALL_T); // south, east of the door

    // The balustrade around the open well — this is what stops you walking
    // off the side of a flight into the shaft.
    push(WELL_MIN, WELL_MAX, Z_LOW, Z_HIGH);
  }

  /* ----------------------------- geometry ----------------------------- */

  private build(seed: number) {
    const marble = makeMarbleMaps(seed);
    const marbleMat = new THREE.MeshStandardMaterial({
      map: marble.map,
      normalMap: marble.normalMap,
      roughnessMap: marble.roughnessMap,
      normalScale: new THREE.Vector2(0.3, 0.3),
      metalness: 0.05,
    });
    const plaster = makeCeilingMaps(seed + 909);
    const wallMat = new THREE.MeshStandardMaterial({
      map: plaster.map,
      normalMap: plaster.normalMap,
      roughnessMap: plaster.roughnessMap,
      normalScale: new THREE.Vector2(0.35, 0.35),
    });

    const stone = new GeoBuilder();
    const walls = new GeoBuilder();

    const top = (this.floorCount - 1) * FLOOR_H;

    // The ground floor is solid right across the footprint: the well and the
    // space under the first flight are open to the storey below on every
    // level except this one, where what is below is the ground.
    stone.box(0, -0.06, 0, H, 0.06, H, 0.5);

    for (let f = 0; f < this.floorCount; f++) {
      const base = f * FLOOR_H;
      // Floor landing: the slab you step onto through the door.
      stone.box(0, base - 0.06, (Z_LOW - H) / 2, H, 0.06, (Z_LOW + H) / 2, 0.5);
      if (f < this.floorCount - 1) {
        this.buildFlights(stone, base);
        // Half landing, one storey up the shaft.
        stone.box(
          0, base + FLOOR_H / 2 - 0.06, (H + Z_HIGH) / 2,
          H, 0.06, (H - Z_HIGH) / 2, 0.5,
        );
      }
    }

    // Shaft walls, full height of the building. Doorways are punched per
    // floor, so the wall is built as bands around them.
    this.buildShaftWalls(walls, top);

    this.group.add(new THREE.Mesh(stone.build(), marbleMat));
    this.group.add(new THREE.Mesh(walls.build(), wallMat));
    this.buildBalustrades();
    this.buildWindows();
    this.buildLights();

    this.group.position.set(this.ox, 0, this.oz);
    this.group.updateMatrixWorld(true);
    this.group.traverse((o) => {
      o.matrixAutoUpdate = false;
    });
  }

  /** The two raking flights of one floor gap. */
  private buildFlights(g: GeoBuilder, base: number) {
    for (let i = 0; i < STEPS; i++) {
      // Flight A: climbs toward +Z on the west side.
      const az0 = Z_LOW + i * GOING;
      const ay = base + (i + 1) * RISE;
      g.box(
        (FLIGHT_A_MIN + FLIGHT_A_MAX) / 2, (base + ay) / 2, az0 + GOING / 2,
        (FLIGHT_A_MAX - FLIGHT_A_MIN) / 2, (ay - base) / 2, GOING / 2,
        0.5,
      );
      // Flight B: climbs toward -Z on the east side, starting a half storey up.
      const bz1 = Z_HIGH - i * GOING;
      const bBase = base + FLOOR_H / 2;
      const by = bBase + (i + 1) * RISE;
      g.box(
        (FLIGHT_B_MIN + FLIGHT_B_MAX) / 2, (bBase + by) / 2, bz1 - GOING / 2,
        (FLIGHT_B_MAX - FLIGHT_B_MIN) / 2, (by - bBase) / 2, GOING / 2,
        0.5,
      );
    }
  }

  /**
   * The four rendered walls of the shaft. Everything is a plain quad facing
   * inward — nobody ever sees the outside of these.
   */
  private buildShaftWalls(g: GeoBuilder, top: number) {
    const y0 = -0.4;
    const y1 = top + WALL_H;
    // Winding is derived from the normal rather than passed alongside it.
    // Getting the two out of step makes a wall that renders perfectly from
    // the corridor and vanishes from inside the shaft, which is exactly the
    // kind of bug that is invisible until you are standing in the room.
    const quadYZ = (x: number, nx: 1 | -1, zMin: number, zMax: number, ya: number, yb: number) => {
      const za = nx > 0 ? zMax : zMin;
      const zb = nx > 0 ? zMin : zMax;
      g.quad(
        [x, ya, za], [x, ya, zb], [x, yb, zb], [x, yb, za],
        [nx, 0, 0],
        [[za / 2, ya / 2], [zb / 2, ya / 2], [zb / 2, yb / 2], [za / 2, yb / 2]],
      );
    };
    const quadXY = (z: number, nz: 1 | -1, xMin: number, xMax: number, ya: number, yb: number) => {
      const xa = nz > 0 ? xMin : xMax;
      const xb = nz > 0 ? xMax : xMin;
      g.quad(
        [xa, ya, z], [xb, ya, z], [xb, yb, z], [xa, yb, z],
        [0, 0, nz],
        [[xa / 2, ya / 2], [xb / 2, ya / 2], [xb / 2, yb / 2], [xa / 2, yb / 2]],
      );
    };

    // All four face inward — the corridor side is closed off by the storey's
    // own geometry, and you are never outside the shaft looking at it.
    quadYZ(-H, 1, -H, H, y0, y1); // west
    quadYZ(H, -1, -H, H, y0, y1); // east
    quadXY(H, -1, -H, H, y0, y1); // north (behind the half landings)

    // South wall, with a doorway punched at every storey.
    quadXY(-H, 1, -H, DOOR_CX - DOOR_HALF, y0, y1);
    quadXY(-H, 1, DOOR_CX + DOOR_HALF, H, y0, y1);
    for (let f = 0; f < this.floorCount; f++) {
      const base = f * FLOOR_H;
      quadXY(-H, 1, DOOR_CX - DOOR_HALF, DOOR_CX + DOOR_HALF, base + DOOR_H, base + FLOOR_H);
      if (f > 0) quadXY(-H, 1, DOOR_CX - DOOR_HALF, DOOR_CX + DOOR_HALF, base - 0.4, base);
    }
  }

  /**
   * The balustrade: a dark tubular steel rail around the well and along the
   * outer edge of each flight, with a stainless top rail. It is the one piece
   * of character in the shaft, so it is real geometry rather than a texture.
   */
  private buildBalustrades() {
    const steel = new THREE.MeshStandardMaterial({
      color: 0x5a2b26, // oxide red-brown, the colour of old painted tube
      roughness: 0.52,
      metalness: 0.65,
    });
    const chrome = new THREE.MeshStandardMaterial({
      color: 0xb9bcbb,
      roughness: 0.28,
      metalness: 0.9,
    });

    const postGeo = new THREE.CylinderGeometry(0.018, 0.018, 1, 6);
    const railGeo = new THREE.CylinderGeometry(0.024, 0.024, 1, 6);
    const posts: THREE.Matrix4[] = [];
    const rails: { m: THREE.Matrix4; chrome: boolean }[] = [];
    const dummy = new THREE.Object3D();

    const RAIL_H = 0.98;

    /** A post standing at (x,z) from surface height y. */
    const post = (x: number, y: number, z: number) => {
      dummy.position.set(x, y + RAIL_H / 2, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, RAIL_H, 1);
      dummy.updateMatrix();
      posts.push(dummy.matrix.clone());
    };
    /** A rail spanning two points. */
    const rail = (
      x0: number, y0: number, z0: number,
      x1: number, y1: number, z1: number,
      isChrome: boolean,
    ) => {
      const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-4) return;
      dummy.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      dummy.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(dx / len, dy / len, dz / len),
      );
      dummy.scale.set(1, len, 1);
      dummy.updateMatrix();
      rails.push({ m: dummy.matrix.clone(), chrome: isChrome });
    };

    for (let f = 0; f < this.floorCount - 1; f++) {
      const base = f * FLOOR_H;
      const half = base + FLOOR_H / 2;

      // Along the well, both flights: a raking rail following the treads.
      for (const side of [-1, 1] as const) {
        const x = side < 0 ? WELL_MIN : WELL_MAX;
        const yA = side < 0 ? base : half;
        const zStart = side < 0 ? Z_LOW : Z_HIGH;
        const dir = side < 0 ? 1 : -1;
        const yEnd = yA + FLOOR_H / 2;
        const zEnd = zStart + dir * RUN;
        rail(x, yA + RAIL_H, zStart, x, yEnd + RAIL_H, zEnd, true);
        rail(x, yA + RAIL_H * 0.45, zStart, x, yEnd + RAIL_H * 0.45, zEnd, false);
        for (let i = 0; i <= STEPS; i += 2) {
          const t = i / STEPS;
          post(x, yA + t * (FLOOR_H / 2), zStart + dir * t * RUN);
        }
      }

      // Around the head of the well on the half landing.
      rail(WELL_MIN, half + RAIL_H, Z_HIGH, WELL_MAX, half + RAIL_H, Z_HIGH, true);
      post(WELL_MIN, half, Z_HIGH);
      post(WELL_MAX, half, Z_HIGH);

      // And around the opening in the floor landing above, where flight B
      // arrives — otherwise you could walk straight back down the void.
      rail(WELL_MIN, base + FLOOR_H + RAIL_H, Z_LOW, WELL_MAX, base + FLOOR_H + RAIL_H, Z_LOW, true);
      post(WELL_MIN, base + FLOOR_H, Z_LOW);
      post(WELL_MAX, base + FLOOR_H, Z_LOW);
    }

    if (posts.length > 0) {
      const pm = new THREE.InstancedMesh(postGeo, steel, posts.length);
      posts.forEach((m, i) => pm.setMatrixAt(i, m));
      pm.instanceMatrix.needsUpdate = true;
      pm.computeBoundingSphere();
      this.group.add(pm);
    }
    const chromeRails = rails.filter((r) => r.chrome);
    const steelRails = rails.filter((r) => !r.chrome);
    for (const [list, mat] of [
      [chromeRails, chrome],
      [steelRails, steel],
    ] as const) {
      if (list.length === 0) continue;
      const im = new THREE.InstancedMesh(railGeo, mat, list.length);
      list.forEach((r, i) => im.setMatrixAt(i, r.m));
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      this.group.add(im);
    }
  }

  /**
   * A window on every half landing, in the north wall. It is half past eleven
   * at night out there, so what comes through is a cold sodium wash off the
   * block opposite — the only daylight-shaped light in the game.
   */
  private buildWindows() {
    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x8a7a54,
      roughness: 0.6,
      metalness: 0.35,
    });
    const glassMat = new THREE.MeshBasicMaterial({ color: 0x2b3038 });

    const W = 0.72, GH = 0.62;
    const glassGeo = new THREE.PlaneGeometry(W * 2, GH * 2);
    const frames = new GeoBuilder();

    for (let f = 0; f < this.floorCount - 1; f++) {
      const y = f * FLOOR_H + FLOOR_H / 2 + 1.5;
      const glass = new THREE.Mesh(glassGeo, glassMat);
      glass.position.set(0, y, H - 0.03);
      glass.rotation.y = Math.PI;
      glass.updateMatrix();
      glass.matrixAutoUpdate = false;
      this.group.add(glass);

      // Frame: four boards around the opening plus a centre mullion.
      frames.box(0, y + GH + 0.05, H - 0.05, W + 0.1, 0.05, 0.05, 1);
      frames.box(0, y - GH - 0.05, H - 0.05, W + 0.1, 0.05, 0.05, 1);
      frames.box(-W - 0.05, y, H - 0.05, 0.05, GH, 0.05, 1);
      frames.box(W + 0.05, y, H - 0.05, 0.05, GH, 0.05, 1);
      frames.box(0, y, H - 0.05, 0.035, GH, 0.04, 1);
      // Sill, standing proud into the room.
      frames.box(0, y - GH - 0.1, H - 0.14, W + 0.14, 0.04, 0.14, 1);
    }

    this.group.add(new THREE.Mesh(frames.build(), frameMat));
  }

  /**
   * A bulkhead over every landing. Emissive geometry only — the real point
   * lights are pooled by the engine, which picks the nearest couple when you
   * are actually in the shaft.
   */
  private buildLights() {
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.3, 1.2, 0.95) });
    const geo = new THREE.SphereGeometry(0.11, 8, 6);
    const housingMat = new THREE.MeshStandardMaterial({
      color: 0xd8d3c4,
      roughness: 0.7,
    });
    const housingGeo = new THREE.CylinderGeometry(0.15, 0.13, 0.06, 10);
    for (const p of this.lightPositions()) {
      const bulb = new THREE.Mesh(geo, mat);
      bulb.position.set(p.x - this.ox, p.y, p.z - this.oz);
      bulb.updateMatrix();
      bulb.matrixAutoUpdate = false;
      const housing = new THREE.Mesh(housingGeo, housingMat);
      housing.position.set(p.x - this.ox, p.y + 0.1, p.z - this.oz);
      housing.updateMatrix();
      housing.matrixAutoUpdate = false;
      this.group.add(bulb, housing);
    }
  }

  /** Where the shaft's own lights hang — one over each landing. */
  lightPositions(): THREE.Vector3[] {
    const out: THREE.Vector3[] = [];
    for (let f = 0; f < this.floorCount; f++) {
      const base = f * FLOOR_H;
      out.push(new THREE.Vector3(this.ox, base + WALL_H - 0.3, this.oz + (Z_LOW - H) / 2));
      if (f < this.floorCount - 1) {
        out.push(
          new THREE.Vector3(this.ox, base + FLOOR_H / 2 + WALL_H - 0.3, this.oz + (H + Z_HIGH) / 2),
        );
      }
    }
    return out;
  }
}
