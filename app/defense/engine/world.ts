import * as THREE from "three";
import {
  CELL, GRID, HALF, CORE_HP, START_SCRAP, BUILD_TIME, WAVE_BONUS_BASE, WAVE_BONUS_PER,
  ENEMIES, EnemyDef, EnemyKind, HP_SCALE_PER_WAVE, WAVES, STRUCTURES, StructureKind,
  TURRET, TESLA, SHIELD, PLAYER_HP, PLAYER_REGEN, PLAYER_REGEN_DELAY, RESPAWN_TIME,
  teamScale,
} from "./config";

/**
 * The rules of REACTOR SIEGE with no rendering in sight: grid, flow field,
 * robots, defenses, the reactor core, waves and the scrap economy.
 * `step(dt)` advances everything; what happened is reported as events the
 * renderer and audio pick up. Keeping it pure means a whole 10-wave game
 * can be simulated in a second to check the balance.
 */

export const EMPTY = 0;
export const ROCK = 1; // permanent obstacle
export const CORE = 2;
export const SHOP = 3;

export type Phase = "ready" | "build" | "wave" | "won" | "lost";

export interface Enemy {
  id: number;
  def: EnemyDef;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  hp: number;
  maxHp: number;
  attackCd: number;
  yaw: number;
  /** walk-cycle phase (renderer) */
  phase: number;
  /** 0..1 white hit flash (renderer) */
  flash: number;
  attacking: boolean;
  alive: boolean;
}

export interface Structure {
  id: number;
  kind: StructureKind;
  gx: number;
  gz: number;
  pos: THREE.Vector3;
  hp: number;
  maxHp: number;
  cd: number;
  /** which way it faces: always outward, away from the core (front = toward the robots) */
  yaw: number;
  /** turret head yaw, world space (renderer) */
  aim: number;
  /** shield pool */
  pool: number;
  lastHit: number;
  alive: boolean;
}

export type WorldEvent =
  | { t: "tracer"; from: THREE.Vector3; to: THREE.Vector3; kind: "turret" | "drone" | "player" }
  | { t: "zap"; points: THREE.Vector3[] }
  | { t: "explode"; at: THREE.Vector3; size: number }
  | { t: "hit"; at: THREE.Vector3 }
  | { t: "coreHit"; amount: number }
  | { t: "shieldHit"; at: THREE.Vector3 }
  | { t: "structureHit"; s: Structure }
  | { t: "structureLost"; s: Structure }
  | { t: "playerHit"; id: number; amount: number }
  | { t: "playerDown"; id: number }
  | { t: "playerUp"; id: number }
  | { t: "reward"; amount: number; at: THREE.Vector3 }
  | { t: "waveStart"; wave: number }
  | { t: "waveClear"; wave: number; bonus: number }
  | { t: "won" }
  | { t: "lost" };

export const GATES: { gx: number; gz: number }[] = [
  { gx: 19, gz: 0 },
  { gx: 20, gz: 0 },
  { gx: 0, gz: 19 },
  { gx: 0, gz: 20 },
  { gx: GRID - 1, gz: 19 },
  { gx: GRID - 1, gz: 20 },
];

/** fixed layout: cover blocks that shape three approaches (x, z, w, d in cells) */
export const ROCKS: [number, number, number, number][] = [
  // north approach: a staggered chicane
  [14, 7, 5, 1], [21, 7, 5, 1], [17, 11, 6, 1],
  // west approach
  [7, 14, 1, 5], [7, 21, 1, 5], [11, 17, 1, 6],
  // east approach
  [32, 14, 1, 5], [32, 21, 1, 5], [28, 17, 1, 6],
  // southern quarter: scattered cover, nothing comes from here
  [12, 29, 3, 2], [25, 29, 3, 2], [18, 33, 4, 1],
  // corner pillars
  [4, 4, 2, 2], [34, 4, 2, 2], [4, 34, 2, 2], [34, 34, 2, 2],
];

export const SHOP_CELL = { gx: 23, gz: 23 };
export const RESPAWN_POS = new THREE.Vector3(3, 0, 6);

/** One survivor. Online, the host's World holds everyone; positions come from each client. */
export interface PlayerState {
  id: number;
  pos: THREE.Vector3;
  hp: number;
  alive: boolean;
  respawnT: number;
  lastHit: number;
  /** in the run right now (not still in the menu) — robots ignore absent players */
  present: boolean;
  /** personal wallet; fractional because kill rewards are split */
  scrap: number;
  /** bought, carried, not yet placed */
  inventory: Record<StructureKind, number>;
  /** a placed defense picked up to be moved — keeps its damage */
  carrying: { kind: StructureKind; hp: number; maxHp: number } | null;
}

export function newPlayer(id: number): PlayerState {
  return {
    id,
    pos: RESPAWN_POS.clone().add(new THREE.Vector3((id % 2) * 0.8, 0, Math.floor(id / 2) * 0.8)),
    hp: PLAYER_HP,
    alive: true,
    respawnT: 0,
    lastHit: -100,
    present: true,
    scrap: START_SCRAP,
    inventory: { barricade: 0, turret: 0, tesla: 0, shield: 0 },
    carrying: null,
  };
}
export const CORE_RADIUS = 1.7;

/** defenses face away from the core */
export function facingAt(x: number, z: number) {
  return Math.atan2(x, z);
}

/** where the grab handle on a defense's back is (world space) */
export function handlePos(s: Structure, out = new THREE.Vector3()) {
  return out.set(s.pos.x - Math.sin(s.yaw) * 0.62, 0.95, s.pos.z - Math.cos(s.yaw) * 0.62);
}

/** is (x, z) on the back (core-facing) side of the defense? */
export function isBehind(s: Structure, x: number, z: number) {
  const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
  return (x - s.pos.x) * fx + (z - s.pos.z) * fz < -0.15;
}

export function cellX(gx: number) {
  return -HALF + (gx + 0.5) * CELL;
}
export function cellZ(gz: number) {
  return -HALF + (gz + 0.5) * CELL;
}
export function toCell(x: number, z: number) {
  return {
    gx: Math.floor((x + HALF) / CELL),
    gz: Math.floor((z + HALF) / CELL),
  };
}
function inside(gx: number, gz: number) {
  return gx >= 0 && gz >= 0 && gx < GRID && gz < GRID;
}

/** where on a robot its hit sphere sits (height, radius) */
export function hitSphere(e: Enemy): { y: number; r: number } {
  switch (e.def.kind) {
    case "crawler": return { y: 0.45, r: 0.55 };
    case "walker": return { y: 1.15, r: 0.7 };
    case "drone": return { y: e.pos.y, r: 0.65 };
    case "brute": return { y: 1.45, r: 1.1 };
    case "titan": return { y: 2.7, r: 1.9 };
  }
}

const NEIGH: [number, number, number][] = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];
/** extra cost to path through a structure: they'll walk around unless it's much shorter */
const STRUCTURE_COST = 16;

export class World {
  readonly tiles = new Uint8Array(GRID * GRID);
  /** structure index per cell (-1 = none) */
  private occ = new Int32Array(GRID * GRID).fill(-1);
  readonly flow = new Float64Array(GRID * GRID);
  private flowDirty = true;

  enemies: Enemy[] = [];
  structures: Structure[] = [];
  events: WorldEvent[] = [];

  phase: Phase = "ready";
  wave = 0; // 1-based once started
  buildTimer = 0;
  coreHp = CORE_HP;
  time = 0;
  kills = 0;
  scrapEarned = 0;

  /** everyone in the run, by player id (solo: just 0) */
  players = new Map<number, PlayerState>();

  /** pending spawns for the current wave */
  private spawnQueue: { kind: EnemyKind; at: number }[] = [];
  private waveT = 0;
  private nextId = 1;
  private gateRot = 0;
  // scratch
  private vA = new THREE.Vector3();

  constructor() {
    this.players.set(0, newPlayer(0));
    for (const [x, z, w, d] of ROCKS) {
      for (let gx = x; gx < x + w; gx++) {
        for (let gz = z; gz < z + d; gz++) if (inside(gx, gz)) this.tiles[gz * GRID + gx] = ROCK;
      }
    }
    for (let gx = 19; gx <= 20; gx++) for (let gz = 19; gz <= 20; gz++) this.tiles[gz * GRID + gx] = CORE;
    this.tiles[SHOP_CELL.gz * GRID + SHOP_CELL.gx] = SHOP;
    this.computeFlow();
  }

  /* ------------------------------ queries ------------------------------ */

  tile(gx: number, gz: number) {
    return inside(gx, gz) ? this.tiles[gz * GRID + gx] : ROCK;
  }

  structureAt(gx: number, gz: number): Structure | null {
    if (!inside(gx, gz)) return null;
    const i = this.occ[gz * GRID + gx];
    return i >= 0 ? this.structures[i] : null;
  }

  /** solid for walking (player and ground robots) */
  solid(gx: number, gz: number) {
    const t = this.tile(gx, gz);
    return t !== EMPTY || this.structureAt(gx, gz) !== null;
  }

  /** Can a structure go here? (and why not, for the ghost) */
  canPlace(gx: number, gz: number): boolean {
    if (!inside(gx, gz) || gx === 0 || gz === 0 || gx === GRID - 1 || gz === GRID - 1) return false;
    if (this.tile(gx, gz) !== EMPTY || this.structureAt(gx, gz)) return false;
    const x = cellX(gx), z = cellZ(gz);
    if (Math.hypot(x, z) < CORE_RADIUS + 1.6) return false; // keep the core reachable for repairs
    for (const g of GATES) if (Math.abs(g.gx - gx) <= 2 && Math.abs(g.gz - gz) <= 2) return false;
    for (const e of this.enemies) {
      if (!e.alive || e.def.air) continue;
      if (Math.abs(e.pos.x - x) < CELL / 2 + e.def.radius && Math.abs(e.pos.z - z) < CELL / 2 + e.def.radius) return false;
    }
    return true;
  }

  player(id: number): PlayerState {
    let p = this.players.get(id);
    if (!p) {
      p = newPlayer(id);
      this.players.set(id, p);
    }
    return p;
  }

  removePlayer(id: number) {
    this.players.delete(id);
  }

  /** how many survivors the difficulty and the loot are sized for */
  get headcount() {
    return Math.max(1, this.players.size);
  }

  get aliveEnemies() {
    let n = 0;
    for (const e of this.enemies) if (e.alive) n++;
    return n + this.spawnQueue.length;
  }

  /** Is the line from a to b blocked by a rock (for the player's shots)? */
  blocked(a: THREE.Vector3, b: THREE.Vector3): boolean {
    const d = a.distanceTo(b);
    const steps = Math.ceil(d / 0.3);
    for (let i = 1; i < steps; i++) {
      const k = i / steps;
      const x = a.x + (b.x - a.x) * k, y = a.y + (b.y - a.y) * k, z = a.z + (b.z - a.z) * k;
      if (y > 2.4) continue;
      const c = toCell(x, z);
      if (this.tile(c.gx, c.gz) === ROCK) return true;
    }
    return false;
  }

  /** nearest robot hit by a ray (player blaster) */
  raycastEnemy(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): { e: Enemy; dist: number } | null {
    let best: Enemy | null = null;
    let bestT = maxDist;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const hs = hitSphere(e);
      const cx = e.pos.x - origin.x, cy = hs.y - origin.y, cz = e.pos.z - origin.z;
      const tca = cx * dir.x + cy * dir.y + cz * dir.z;
      if (tca < 0) continue;
      const d2 = cx * cx + cy * cy + cz * cz - tca * tca;
      if (d2 > hs.r * hs.r) continue;
      const t = tca - Math.sqrt(hs.r * hs.r - d2);
      if (t < bestT) {
        bestT = t;
        best = e;
      }
    }
    if (!best) return null;
    const hitPt = this.vA.copy(dir).multiplyScalar(bestT).add(origin);
    if (this.blocked(origin, hitPt)) return null;
    return { e: best, dist: bestT };
  }

  /* ------------------------------ actions ------------------------------ */

  startWaves() {
    if (this.phase === "ready" || this.phase === "build") this.beginWave();
  }

  /** spend from `who`'s wallet; the item goes into their bag */
  buy(who: number, kind: StructureKind): boolean {
    const p = this.player(who);
    const def = STRUCTURES[kind];
    if (p.scrap < def.cost) return false;
    p.scrap -= def.cost;
    p.inventory[kind]++;
    return true;
  }

  /** place one item from `who`'s bag */
  /**
   * Place a defense for `who`: the one they're moving if it matches,
   * otherwise one from their bag.
   */
  place(who: number, kind: StructureKind, gx: number, gz: number): Structure | null {
    const p = this.player(who);
    const moving = p.carrying && p.carrying.kind === kind ? p.carrying : null;
    if ((!moving && p.inventory[kind] <= 0) || !this.canPlace(gx, gz)) return null;
    if (moving) p.carrying = null;
    else p.inventory[kind]--;
    const def = STRUCTURES[kind];
    const x = cellX(gx), z = cellZ(gz);
    const s: Structure = {
      id: this.nextId++,
      kind,
      gx,
      gz,
      pos: new THREE.Vector3(x, 0, z),
      hp: moving ? moving.hp : def.hp,
      maxHp: def.hp,
      cd: 0,
      yaw: facingAt(x, z),
      aim: facingAt(x, z),
      pool: kind === "shield" ? SHIELD.pool : 0,
      lastHit: -100,
      alive: true,
    };
    this.structures.push(s);
    this.occ[gz * GRID + gx] = this.structures.length - 1;
    this.flowDirty = true;
    return s;
  }

  /**
   * Pick a placed defense up to move it (grabbed by the handle on its back).
   * It keeps its damage — moving is not a free repair.
   */
  pickUp(who: number, id: number): boolean {
    const p = this.player(who);
    if (p.carrying || !p.alive) return false;
    const s = this.structures.find((x) => x.id === id && x.alive);
    if (!s) return false;
    p.carrying = { kind: s.kind, hp: s.hp, maxHp: s.maxHp };
    s.alive = false;
    this.rebuildOcc();
    return true;
  }

  /** pay every survivor their share: the team total grows with headcount */
  private payout(amount: number): number {
    const each = (amount * teamScale(this.headcount)) / this.headcount;
    for (const p of this.players.values()) p.scrap += each;
    this.scrapEarned += each;
    return each;
  }

  enemyById(id: number): Enemy | null {
    for (const e of this.enemies) if (e.id === id) return e;
    return null;
  }

  damageEnemy(e: Enemy, amount: number, knock?: THREE.Vector3) {
    if (!e.alive) return;
    e.hp -= amount;
    e.flash = 1;
    if (knock && !e.def.air && e.def.kind !== "titan") {
      const mass = e.def.kind === "brute" ? 0.25 : 1;
      e.vel.addScaledVector(knock, mass);
    }
    if (e.hp <= 0) this.killEnemy(e);
  }

  /* ------------------------------ the tick ------------------------------ */

  step(dt: number) {
    this.time += dt;
    if (this.phase === "won" || this.phase === "lost") {
      this.updateEnemies(dt, true);
      return;
    }
    if (this.flowDirty) this.computeFlow();

    if (this.phase === "build") {
      this.buildTimer -= dt;
      if (this.buildTimer <= 0) this.beginWave();
    } else if (this.phase === "wave") {
      this.waveT += dt;
      while (this.spawnQueue.length && this.spawnQueue[0].at <= this.waveT) {
        this.spawn(this.spawnQueue.shift()!.kind);
      }
      if (this.spawnQueue.length === 0 && !this.enemies.some((e) => e.alive)) this.clearWave();
    }

    this.updatePlayers(dt);
    this.updateEnemies(dt, false);
    this.updateStructures(dt);
    // drop the dead (keep arrays small; structures keep their slots via occ rebuild)
    if (this.enemies.length > 80) this.enemies = this.enemies.filter((e) => e.alive);
  }

  private beginWave() {
    this.wave++;
    this.phase = "wave";
    this.waveT = 0;
    const groups = WAVES[this.wave - 1];
    const q: { kind: EnemyKind; at: number }[] = [];
    for (const g of groups) for (let i = 0; i < g.count; i++) q.push({ kind: g.kind, at: g.delay + i * g.every });
    q.sort((a, b) => a.at - b.at);
    this.spawnQueue = q;
    this.events.push({ t: "waveStart", wave: this.wave });
  }

  private clearWave() {
    // what each survivor actually receives
    const bonus = Math.round(this.payout(WAVE_BONUS_BASE + WAVE_BONUS_PER * this.wave));
    this.events.push({ t: "waveClear", wave: this.wave, bonus });
    if (this.wave >= WAVES.length) {
      this.phase = "won";
      this.events.push({ t: "won" });
    } else {
      this.phase = "build";
      this.buildTimer = BUILD_TIME;
    }
  }

  private spawn(kind: EnemyKind) {
    const def = ENEMIES[kind];
    // rotate through the three approaches, a little scatter on the gate
    const gate = GATES[(this.gateRot++ * 2 + (Math.random() < 0.5 ? 0 : 1)) % GATES.length];
    const x = cellX(gate.gx) + (Math.random() - 0.5) * 0.8;
    const z = cellZ(gate.gz) + (Math.random() - 0.5) * 0.8;
    const scale = (1 + HP_SCALE_PER_WAVE * (this.wave - 1)) * teamScale(this.headcount);
    const hp = def.hp * scale;
    this.enemies.push({
      id: this.nextId++,
      def,
      pos: new THREE.Vector3(x, def.air ? 3.4 : 0, z),
      vel: new THREE.Vector3(),
      hp,
      maxHp: hp,
      attackCd: def.attackEvery * Math.random(),
      yaw: Math.atan2(-x, -z),
      phase: Math.random() * 6,
      flash: 0,
      attacking: false,
      alive: true,
    });
  }

  private killEnemy(e: Enemy) {
    e.alive = false;
    this.kills++;
    this.payout(e.def.reward);
    const at = new THREE.Vector3(e.pos.x, hitSphere(e).y, e.pos.z);
    this.events.push({ t: "explode", at, size: e.def.radius });
    this.events.push({ t: "reward", amount: e.def.reward, at });
  }

  /* ------------------------------ damage ------------------------------ */

  /** a shield covering this point with charge left, if any */
  private shieldOver(x: number, z: number): Structure | null {
    for (const s of this.structures) {
      if (!s.alive || s.kind !== "shield" || s.pool <= 0) continue;
      if (Math.hypot(s.pos.x - x, s.pos.z - z) <= SHIELD.radius) return s;
    }
    return null;
  }

  private hitCore(amount: number) {
    const sh = this.shieldOver(0, 0);
    if (sh) {
      this.absorb(sh, amount, new THREE.Vector3(0, 2, 0));
      return;
    }
    this.coreHp = Math.max(0, this.coreHp - amount);
    this.events.push({ t: "coreHit", amount });
    if (this.coreHp <= 0 && this.phase !== "lost") {
      this.phase = "lost";
      this.events.push({ t: "explode", at: new THREE.Vector3(0, 2, 0), size: 4 });
      this.events.push({ t: "lost" });
    }
  }

  private hitStructure(s: Structure, amount: number) {
    const sh = this.shieldOver(s.pos.x, s.pos.z);
    if (sh) {
      this.absorb(sh, amount, s.pos.clone().setY(1.2));
      return;
    }
    s.hp -= amount;
    s.lastHit = this.time;
    this.events.push({ t: "structureHit", s });
    if (s.hp <= 0) {
      s.alive = false;
      this.events.push({ t: "structureLost", s });
      this.events.push({ t: "explode", at: s.pos.clone().setY(0.8), size: 1 });
      this.rebuildOcc();
    }
  }

  private absorb(sh: Structure, amount: number, at: THREE.Vector3) {
    sh.pool = Math.max(0, sh.pool - amount);
    sh.lastHit = this.time;
    this.events.push({ t: "shieldHit", at });
  }

  private hitPlayer(p: PlayerState, amount: number) {
    if (!p.alive) return;
    p.hp -= amount;
    p.lastHit = this.time;
    this.events.push({ t: "playerHit", id: p.id, amount });
    if (p.hp <= 0) {
      p.alive = false;
      p.hp = 0;
      p.respawnT = RESPAWN_TIME;
      this.events.push({ t: "playerDown", id: p.id });
    }
  }

  /** replica worlds (online guests) take the host's structure list as-is */
  setStructures(list: Structure[]) {
    this.structures = list;
    this.occ.fill(-1);
    list.forEach((st, i) => (this.occ[st.gz * GRID + st.gx] = i));
  }

  private rebuildOcc() {
    this.structures = this.structures.filter((s) => s.alive);
    this.occ.fill(-1);
    this.structures.forEach((s, i) => (this.occ[s.gz * GRID + s.gx] = i));
    this.flowDirty = true;
  }

  /* ------------------------------ player ------------------------------ */

  private updatePlayers(dt: number) {
    for (const p of this.players.values()) {
      if (!p.alive) {
        p.respawnT -= dt;
        if (p.respawnT <= 0) {
          p.alive = true;
          p.hp = PLAYER_HP;
          p.pos.copy(RESPAWN_POS);
          this.events.push({ t: "playerUp", id: p.id });
        }
        continue;
      }
      if (this.time - p.lastHit > PLAYER_REGEN_DELAY) p.hp = Math.min(PLAYER_HP, p.hp + PLAYER_REGEN * dt);
    }
  }

  /* ------------------------------ robots ------------------------------ */

  private updateEnemies(dt: number, idle: boolean) {
    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.flash = Math.max(0, e.flash - dt * 6);
      e.attackCd -= dt;
      // knockback decays
      e.vel.multiplyScalar(Math.max(0, 1 - dt * 6));
      if (idle) {
        e.attacking = false;
        continue;
      }
      if (e.def.air) this.updateDrone(e, dt);
      else this.updateGround(e, dt);
    }
    this.separate(dt);
  }

  private updateDrone(e: Enemy, dt: number) {
    const d = Math.hypot(e.pos.x, e.pos.z);
    const range = e.def.attackRange;
    let mx = 0, mz = 0;
    if (d > range) {
      mx = -e.pos.x / d;
      mz = -e.pos.z / d;
    } else {
      // orbit the core while shooting
      mx = -e.pos.z / d * 0.5;
      mz = e.pos.x / d * 0.5;
    }
    e.pos.x += (mx * e.def.speed + e.vel.x) * dt;
    e.pos.z += (mz * e.def.speed + e.vel.z) * dt;
    e.pos.y = 3.4 + Math.sin(this.time * 2 + e.id) * 0.25;
    e.yaw = Math.atan2(-e.pos.x, -e.pos.z);
    e.phase += dt * 10;
    e.attacking = d <= range + 0.5;
    if (e.attacking && e.attackCd <= 0) {
      e.attackCd = e.def.attackEvery;
      this.events.push({
        t: "tracer",
        from: e.pos.clone(),
        to: new THREE.Vector3((Math.random() - 0.5) * 1.5, 1.5 + Math.random(), (Math.random() - 0.5) * 1.5),
        kind: "drone",
      });
      this.hitCore(e.def.damage);
    }
  }

  /** nearest survivor who is actually in the yard */
  private nearestPlayer(x: number, z: number): { p: PlayerState | null; d: number } {
    let best: PlayerState | null = null;
    let bd = Infinity;
    for (const p of this.players.values()) {
      if (!p.alive || !p.present) continue;
      const d = Math.hypot(p.pos.x - x, p.pos.z - z);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return { p: best, d: bd };
  }

  private updateGround(e: Enemy, dt: number) {
    const def = e.def;
    let tx = 0, tz = 0; // where to walk
    let attack: (() => void) | null = null;
    const toCore = Math.hypot(e.pos.x, e.pos.z);

    // A player standing in the way gets hit (and crawlers go for them).
    const near = this.nearestPlayer(e.pos.x, e.pos.z);
    const p = near.p;
    const pd = near.d;
    const playerAggro = p !== null && (pd < def.radius + 1.0 || (def.kind === "crawler" && pd < 6));

    if (toCore <= CORE_RADIUS + def.attackRange) {
      attack = () => this.hitCore(def.damage);
      tx = 0; tz = 0;
    } else if (playerAggro && p && pd < def.radius + 1.0) {
      attack = () => this.hitPlayer(p, def.damage);
      tx = p.pos.x; tz = p.pos.z;
    } else if (playerAggro && p) {
      tx = p.pos.x; tz = p.pos.z;
    } else {
      // follow the flow field downhill
      const c = toCell(e.pos.x, e.pos.z);
      let best = this.flow[c.gz * GRID + c.gx];
      let bx = c.gx, bz = c.gz;
      if (!inside(c.gx, c.gz)) best = Infinity;
      for (const [dx, dz] of NEIGH) {
        const nx = c.gx + dx, nz = c.gz + dz;
        if (!inside(nx, nz)) continue;
        if (dx && dz && (this.tile(c.gx + dx, c.gz) === ROCK || this.tile(c.gx, c.gz + dz) === ROCK)) continue;
        const f = this.flow[nz * GRID + nx];
        if (f < best) {
          best = f;
          bx = nx;
          bz = nz;
        }
      }
      tx = cellX(bx);
      tz = cellZ(bz);
      const s = this.structureAt(bx, bz);
      if (s) {
        // something's built in the way — break it
        const sd = Math.max(Math.abs(s.pos.x - e.pos.x), Math.abs(s.pos.z - e.pos.z));
        if (sd <= CELL / 2 + def.radius + 0.35) attack = () => this.hitStructure(s, def.damage * def.structureMult);
      }
    }

    e.attacking = attack !== null;
    if (attack) {
      if (e.attackCd <= 0) {
        e.attackCd = def.attackEvery;
        attack();
      }
      // face what it's hitting
      e.yaw = turnTo(e.yaw, Math.atan2(tx - e.pos.x, tz - e.pos.z), dt * 8);
    } else {
      const dx = tx - e.pos.x, dz = tz - e.pos.z;
      const d = Math.hypot(dx, dz) || 1;
      const want = Math.atan2(dx, dz);
      e.yaw = turnTo(e.yaw, want, dt * 7);
      e.pos.x += ((dx / d) * def.speed + e.vel.x) * dt;
      e.pos.z += ((dz / d) * def.speed + e.vel.z) * dt;
      e.phase += dt * def.speed * 2.6;
    }
    this.collide(e.pos, def.radius * 0.8);
  }

  /** soft push-apart so a horde reads as a crowd, not one blob */
  private separate(dt: number) {
    const list = this.enemies;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a.alive || a.def.air) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (!b.alive || b.def.air) continue;
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const min = (a.def.radius + b.def.radius) * 0.85;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        const push = ((min - d) / d) * Math.min(1, dt * 8) * 0.5;
        // heavier robots shove lighter ones
        const wa = b.def.radius / (a.def.radius + b.def.radius);
        a.pos.x -= dx * push * wa * 2;
        a.pos.z -= dz * push * wa * 2;
        b.pos.x += dx * push * (1 - wa) * 2;
        b.pos.z += dz * push * (1 - wa) * 2;
      }
    }
  }

  /** Circle vs solid cells + arena bounds. Shared with the player. */
  collide(p: THREE.Vector3, r: number) {
    const lim = HALF - r - 0.05;
    p.x = Math.max(-lim, Math.min(lim, p.x));
    p.z = Math.max(-lim, Math.min(lim, p.z));
    const c = toCell(p.x, p.z);
    for (let gz = c.gz - 1; gz <= c.gz + 1; gz++) {
      for (let gx = c.gx - 1; gx <= c.gx + 1; gx++) {
        if (!this.solid(gx, gz)) continue;
        if (this.tile(gx, gz) === CORE) continue; // the core is round — below
        const minX = -HALF + gx * CELL, minZ = -HALF + gz * CELL;
        const nx = Math.max(minX, Math.min(p.x, minX + CELL));
        const nz = Math.max(minZ, Math.min(p.z, minZ + CELL));
        const dx = p.x - nx, dz = p.z - nz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          p.x = nx + (dx / d) * r;
          p.z = nz + (dz / d) * r;
        } else {
          // center inside the box: push out the shortest way
          const cx = minX + CELL / 2, cz = minZ + CELL / 2;
          if (Math.abs(p.x - cx) > Math.abs(p.z - cz)) p.x = cx + Math.sign(p.x - cx || 1) * (CELL / 2 + r);
          else p.z = cz + Math.sign(p.z - cz || 1) * (CELL / 2 + r);
        }
      }
    }
    const cd = Math.hypot(p.x, p.z);
    const min = CORE_RADIUS + r;
    if (cd < min) {
      const k = cd > 1e-6 ? min / cd : 0;
      if (k) { p.x *= k; p.z *= k; } else p.x = min;
    }
  }

  /* ------------------------------ defenses ------------------------------ */

  private updateStructures(dt: number) {
    for (const s of this.structures) {
      if (!s.alive) continue;
      s.cd -= dt;
      if (s.kind === "turret") this.updateTurret(s, dt);
      else if (s.kind === "tesla") this.updateTesla(s);
      else if (s.kind === "shield") {
        if (this.time - s.lastHit > SHIELD.regenDelay) s.pool = Math.min(SHIELD.pool, s.pool + SHIELD.regen * dt);
      }
    }
  }

  /** Target: in range, whoever is closest to the core. */
  private pickTarget(from: THREE.Vector3, range: number, exclude?: Set<Enemy>): Enemy | null {
    let best: Enemy | null = null;
    let bestScore = Infinity;
    for (const e of this.enemies) {
      if (!e.alive || exclude?.has(e)) continue;
      const d = Math.hypot(e.pos.x - from.x, e.pos.z - from.z);
      if (d > range) continue;
      const score = Math.hypot(e.pos.x, e.pos.z);
      if (score < bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  private updateTurret(s: Structure, dt: number) {
    const t = this.pickTarget(s.pos, TURRET.range);
    if (!t) return;
    const want = Math.atan2(t.pos.x - s.pos.x, t.pos.z - s.pos.z);
    s.aim = turnTo(s.aim, want, dt * 10);
    if (s.cd > 0) return;
    s.cd = 1 / TURRET.rate;
    const muzzle = new THREE.Vector3(s.pos.x + Math.sin(s.aim) * 0.7, 1.35, s.pos.z + Math.cos(s.aim) * 0.7);
    const hs = hitSphere(t);
    this.events.push({ t: "tracer", from: muzzle, to: new THREE.Vector3(t.pos.x, hs.y, t.pos.z), kind: "turret" });
    this.damageEnemy(t, TURRET.damage);
  }

  private updateTesla(s: Structure) {
    if (s.cd > 0) return;
    const first = this.pickTarget(s.pos, TESLA.range);
    if (!first) return;
    s.cd = TESLA.interval;
    const hit = new Set<Enemy>([first]);
    const points = [new THREE.Vector3(s.pos.x, 2.3, s.pos.z)];
    let cur = first;
    for (let i = 0; i < TESLA.chains; i++) {
      points.push(new THREE.Vector3(cur.pos.x, hitSphere(cur).y, cur.pos.z));
      const next = this.pickTarget(cur.pos, TESLA.chainRange, hit);
      this.damageEnemy(cur, TESLA.damage);
      if (!next) break;
      hit.add(next);
      cur = next;
    }
    this.events.push({ t: "zap", points });
  }

  /* ------------------------------ flow field ------------------------------ */

  /** Dijkstra from the core outward. Rocks are walls, structures are "expensive". */
  private computeFlow() {
    this.flowDirty = false;
    const N = GRID * GRID;
    const dist = this.flow;
    dist.fill(Infinity);
    const heap = new MinHeap();
    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const t = this.tiles[gz * GRID + gx];
        if (t === CORE) {
          dist[gz * GRID + gx] = 0;
          heap.push(gz * GRID + gx, 0);
        }
      }
    }
    while (heap.size) {
      const [i, d] = heap.pop();
      if (d > dist[i]) continue;
      const gx = i % GRID, gz = (i / GRID) | 0;
      for (const [dx, dz, w] of NEIGH) {
        const nx = gx + dx, nz = gz + dz;
        if (!inside(nx, nz)) continue;
        const ni = nz * GRID + nx;
        const t = this.tiles[ni];
        if (t === ROCK || t === SHOP || t === CORE) continue;
        if (dx && dz && (this.tile(gx + dx, gz) === ROCK || this.tile(gx, gz + dz) === ROCK)) continue;
        const cost = w + (this.occ[ni] >= 0 ? STRUCTURE_COST : 0);
        const nd = d + cost;
        if (nd < dist[ni]) {
          dist[ni] = nd;
          heap.push(ni, nd);
        }
      }
    }
    void N;
  }
}

function turnTo(a: number, b: number, k: number) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * Math.min(1, k);
}

class MinHeap {
  private ids: number[] = [];
  private ks: number[] = [];
  get size() {
    return this.ids.length;
  }
  push(id: number, k: number) {
    const ids = this.ids, ks = this.ks;
    let i = ids.length;
    ids.push(id);
    ks.push(k);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (ks[p] <= k) break;
      ids[i] = ids[p];
      ks[i] = ks[p];
      i = p;
    }
    ids[i] = id;
    ks[i] = k;
  }
  pop(): [number, number] {
    const ids = this.ids, ks = this.ks;
    const topId = ids[0], topK = ks[0];
    const lastId = ids.pop()!, lastK = ks.pop()!;
    const n = ids.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        let mk = lastK;
        if (l < n && ks[l] < mk) { m = l; mk = ks[l]; }
        if (r < n && ks[r] < mk) { m = r; }
        if (m === i) break;
        ids[i] = ids[m];
        ks[i] = ks[m];
        i = m;
      }
      ids[i] = lastId;
      ks[i] = lastK;
    }
    return [topId, topK];
  }
}
