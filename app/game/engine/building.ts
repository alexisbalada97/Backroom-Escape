import * as THREE from "three";
import { CELL, ExitInfo, Fixture, Level } from "./level";
import { FLOOR_H, STAIR_CELLS, Stairwell } from "./stairs";

/**
 * The building: several storeys of maze stacked on one stairwell.
 *
 * Splitting the old single 48x48 plate into four 24x24 storeys is not only a
 * fidelity change. A storey you are not standing on is not in the scene at
 * all, so it costs nothing — no traversal, no culling, no draw calls. That is
 * a stronger saving than any amount of frustum work on one huge floor, and it
 * is why the whole level is a quarter of the size it was without losing any
 * ground to walk.
 *
 * Residency: normally just the storey you are on. Inside the shaft you can
 * see up and down the well and through the doorways above and below, so the
 * neighbours come in too — which is exactly when you are in the smallest,
 * cheapest room in the game, so the extra pair is free in practice.
 */

export const FLOOR_COUNT = 4;
export const FLOOR_SIZE = 24;
/** Eight pages over four storeys — every floor is worth walking. */
export const PAGES_PER_FLOOR = 2;

export class Building {
  readonly floors: Level[] = [];
  readonly stair: Stairwell;
  /** Every batten in the building, renumbered so indices are unique. */
  readonly fixtures: Fixture[] = [];

  private resident = new Set<number>();
  private stairAdded = false;

  constructor(
    readonly seed: number,
    private scene: THREE.Scene,
    readonly floorCount = FLOOR_COUNT,
  ) {
    // The shaft sits at the same cells on every storey — that is what makes
    // it a shaft. Kept off the outer ring so there is corridor on all sides.
    const margin = 3;
    const span = FLOOR_SIZE - STAIR_CELLS - margin * 2;
    const rnd = mulberryish(seed);
    const cellX = margin + Math.floor(rnd() * span);
    const cellZ = margin + Math.floor(rnd() * span);

    const centreX = (cellX + STAIR_CELLS / 2 - FLOOR_SIZE / 2) * CELL;
    const centreZ = (cellZ + STAIR_CELLS / 2 - FLOOR_SIZE / 2) * CELL;

    for (let f = 0; f < floorCount; f++) {
      this.floors.push(
        new Level(seed + f * 7919, {
          size: FLOOR_SIZE,
          floor: f,
          baseY: f * FLOOR_H,
          stair: { cellX, cellZ, cells: STAIR_CELLS },
          withExit: f === 0,
          pageCount: PAGES_PER_FLOOR,
        }),
      );
    }

    this.stair = new Stairwell(
      { cellX, cellZ, centreX, centreZ },
      floorCount,
      seed + 4441,
    );

    // Global fixture numbering: the engine keeps one array of per-fixture
    // state for the whole building, so two storeys must never share an index.
    let next = 0;
    for (const level of this.floors) {
      for (const f of level.fixtures) {
        f.index = next++;
        this.fixtures.push(f);
      }
    }
  }

  /** Build every storey's geometry once; residency is handled separately. */
  build() {
    for (const level of this.floors) level.buildDetached();
  }

  get exit(): ExitInfo {
    return this.floors[0].exit!;
  }

  /** Ground floor spawn — where a run begins. */
  get spawn(): THREE.Vector3 {
    return this.floors[0].spawn;
  }

  floorOf(y: number): number {
    return Math.max(0, Math.min(this.floorCount - 1, Math.round(y / FLOOR_H)));
  }

  /**
   * Decide what is in the scene. Called every frame; only touches the graph
   * when the set actually changes.
   */
  updateResidency(x: number, z: number, y: number) {
    const inShaft = this.stair.contains(x, z);
    const here = this.floorOf(y);
    const want = new Set<number>([here]);
    if (inShaft) {
      if (here > 0) want.add(here - 1);
      if (here < this.floorCount - 1) want.add(here + 1);
    }

    for (const f of this.resident) {
      if (!want.has(f)) {
        this.scene.remove(this.floors[f].group);
        this.resident.delete(f);
      }
    }
    for (const f of want) {
      if (!this.resident.has(f)) {
        this.scene.add(this.floors[f].group);
        this.resident.add(f);
      }
    }
    if (!this.stairAdded) {
      this.scene.add(this.stair.group);
      this.stairAdded = true;
    }
  }

  /**
   * Height of the floor under a point. Flat storeys are exact multiples of
   * FLOOR_H; inside the shaft the treads take over.
   */
  groundY(x: number, z: number, currentY: number): number {
    if (this.stair.contains(x, z)) {
      return this.stair.surfaceY(x, z, currentY);
    }
    return this.floorOf(currentY) * FLOOR_H;
  }

  /**
   * Slide a mover out of whatever is solid around it — the storey's own
   * partitions, plus the shaft walls when it is in there.
   */
  collide(p: THREE.Vector3, radius: number, floor: number) {
    this.floors[Math.max(0, Math.min(this.floorCount - 1, floor))].collide(p, radius);
    // The shaft has no partition walls of its own in the maze grid, so its
    // enclosure is applied on top — and from slightly outside the footprint,
    // so you meet the wall rather than sinking into it.
    if (this.stair.near(p.x, p.z, radius + 0.35)) {
      this.stair.collide(p, radius);
    }
  }

  /** Is this world XZ inside something solid on the given storey? */
  solidAtWorld(x: number, z: number, floor: number): boolean {
    if (this.stair.contains(x, z)) return false;
    return this.floors[Math.max(0, Math.min(this.floorCount - 1, floor))]
      .solidAtWorld(x, z);
  }

  dispose() {
    for (const level of this.floors) this.scene.remove(level.group);
    this.scene.remove(this.stair.group);
    this.resident.clear();
  }
}

/** Tiny local PRNG so shaft placement doesn't disturb any level's stream. */
function mulberryish(seed: number) {
  let a = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
