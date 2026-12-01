/**
 * Every number that decides how REACTOR SIEGE plays lives here, so balance
 * passes touch one file. Units: meters, seconds, hit points, scrap.
 */

/* ------------------------------- arena ------------------------------- */

/** grid cell size (m) — structures occupy exactly one cell */
export const CELL = 1.5;
/** cells per side; the arena is GRID*CELL = 60m square */
export const GRID = 40;
export const HALF = (GRID * CELL) / 2;

/* ------------------------------- economy ------------------------------ */

export const START_SCRAP = 200;
/** paid when a wave is cleared: base + per wave number */
export const WAVE_BONUS_BASE = 25;
export const WAVE_BONUS_PER = 8;
/** seconds of build time between waves (skippable) */
export const BUILD_TIME = 25;

/* ------------------------------- the core ----------------------------- */

export const CORE_HP = 2500;

/* -------------------------------- player ------------------------------ */

export const PLAYER_HP = 100;
export const PLAYER_REGEN_DELAY = 4;
export const PLAYER_REGEN = 12; // hp/s
export const RESPAWN_TIME = 5;
export const WALK_SPEED = 4.2;
export const SPRINT_SPEED = 6.4;

/** Blaster: hitscan, overheats instead of using ammo — always usable. */
export const BLASTER = {
  damage: 16,
  rate: 6, // shots/s
  range: 40,
  heatPerShot: 0.085,
  coolRate: 0.45, // heat/s while not firing
  overheatLock: 1.6, // s locked out after hitting 1.0
};

/** Shock baton: melee. In VR it hits when you actually swing it. */
export const BATON = {
  damage: 55,
  cooldown: 0.35,
  reach: 2.3, // desktop cone reach
  swingSpeed: 2.6, // VR: tip speed (m/s) that counts as a swing
  knockback: 2.2,
};

/* -------------------------------- shop -------------------------------- */

export type StructureKind = "barricade" | "turret" | "sentry" | "railgun" | "tesla" | "shield" | "mine" | "cryo";

export interface StructureDef {
  kind: StructureKind;
  name: string;
  blurb: string;
  cost: number;
  hp: number;
}

export const STRUCTURES: Record<StructureKind, StructureDef> = {
  barricade: {
    kind: "barricade",
    name: "BARRICADE",
    blurb: "blocks the way — they must break it",
    cost: 30,
    hp: 520,
  },
  turret: {
    kind: "turret",
    name: "TURRET",
    blurb: "auto-cannon, hits ground and air",
    cost: 150,
    hp: 260,
  },
  tesla: {
    kind: "tesla",
    name: "TESLA COIL",
    blurb: "short range, arcs through crowds",
    cost: 200,
    hp: 220,
  },
  sentry: {
    kind: "sentry",
    name: "SENTRY",
    blurb: "180° arc only — fast, aim it",
    cost: 120,
    hp: 300,
  },
  railgun: {
    kind: "railgun",
    name: "RAILGUN",
    blurb: "straight line only — pierces all",
    cost: 210,
    hp: 240,
  },
  cryo: {
    kind: "cryo",
    name: "CRYO",
    blurb: "slows everything within 5 m",
    cost: 130,
    hp: 220,
  },
  mine: {
    kind: "mine",
    name: "MINE",
    blurb: "walk-over trap, one big blast",
    cost: 45,
    hp: 60,
  },
  shield: {
    kind: "shield",
    name: "SHIELD",
    blurb: "dome soaks hits on everything inside",
    cost: 150,
    hp: 200,
  },
};

export const SHOP_ORDER: StructureKind[] = ["barricade", "turret", "sentry", "railgun", "tesla", "shield", "mine", "cryo"];

export const TURRET = { range: 13, rate: 4, damage: 6 };
/** sentry: can only turn ±90° from where it was placed facing */
export const SENTRY = { range: 15, rate: 7, damage: 6, arc: Math.PI / 2 };
/** railgun: never turns — fires down its facing, piercing everything on the line */
export const RAILGUN = { range: 34, interval: 2.4, damage: 150, width: 0.9 };
export const MINE = { trigger: 1.3, radius: 3.4, damage: 190 };
export const CRYO = { radius: 5, slow: 0.45 };

/* ------------------------------- gadgets ------------------------------- */

export const BOMBER = { radius: 3.2 };
/** warden's riot shield: damage from within ±60° of its facing is cut to 35% */
export const WARDEN = { arc: Math.PI / 3, frontMult: 0.35 };
/** sprocket: steals this share of a wallet (capped), then flees to a gate */
export const SPROCKET = { share: 0.15, cap: 60, notice: 25 };
/** colossus missiles: lobbed in an arc, area damage where they land */
export const MISSILE = { every: 4.5, flight: 2.4, radius: 3, damage: 60, range: 26 };
/** repair beam (free right hand + trigger, pointed at a defense): hp/s, and scrap per hp */
export const REPAIR = { rate: 45, costPerHp: 0.12, range: 6 };
/** blaster alt mode (right stick click): a close-range spread */
export const SCATTER = { pellets: 7, spread: 0.11, damage: 9, rate: 1.7, heat: 0.3, range: 16 };
/** overcharge cells dropped by robots: grab one for rapid fire with no heat */
export const OVERCHARGE = { chance: 0.07, duration: 10, rateMult: 1.8, pickupRadius: 1.4, life: 20 };

/** grenades: bought in packs at the terminal, thrown with your real arm in VR */
export const GRENADE = { cost: 60, pack: 3, radius: 3.6, damage: 150, fuse: 3.5 };
/** gunner bolts: slow enough to see coming and step (or duck) out of the way */
export const BOLT = { speed: 9, radius: 0.18 };
/** drop pods: fall from the sky anywhere in the yard */
export const POD = { fallFrom: 46, speed: 20, impactRadius: 2.6, impactDamage: 35, warn: 2.2 };
export const TESLA = { range: 7.5, interval: 0.9, damage: 30, chains: 4, chainRange: 4.5 };
export const SHIELD = { radius: 5.5, pool: 350, regen: 22, regenDelay: 3 };

/* ------------------------------- enemies ------------------------------ */

export type EnemyKind =
  | "crawler" | "walker" | "drone" | "brute" | "titan" | "gunner" | "bomber"
  | "reaper" | "reaperHalf" | "warden" | "sprocket" | "colossus";

export interface EnemyDef {
  kind: EnemyKind;
  hp: number;
  speed: number;
  /** damage per attack, and seconds between attacks */
  damage: number;
  attackEvery: number;
  /** multiplier vs structures (brutes are wreckers) */
  structureMult: number;
  reward: number;
  /** collision / hit radius */
  radius: number;
  /** flies straight at the core, ignoring walls */
  air: boolean;
  /** air units shoot from this far */
  attackRange: number;
}

export const ENEMIES: Record<EnemyKind, EnemyDef> = {
  crawler: { kind: "crawler", hp: 34, speed: 3.6, damage: 6, attackEvery: 0.55, structureMult: 1, reward: 3, radius: 0.45, air: false, attackRange: 1.1 },
  walker: { kind: "walker", hp: 90, speed: 2.0, damage: 14, attackEvery: 0.9, structureMult: 1, reward: 6, radius: 0.55, air: false, attackRange: 1.3 },
  drone: { kind: "drone", hp: 45, speed: 3.2, damage: 7, attackEvery: 1.1, structureMult: 1, reward: 8, radius: 0.5, air: true, attackRange: 9 },
  brute: { kind: "brute", hp: 480, speed: 1.15, damage: 48, attackEvery: 1.5, structureMult: 2.2, reward: 25, radius: 0.95, air: false, attackRange: 1.8 },
  // stops at range and shoots slow bolts at players (dodgeable), then structures, then the core
  gunner: { kind: "gunner", hp: 80, speed: 1.8, damage: 10, attackEvery: 2.0, structureMult: 1, reward: 10, radius: 0.55, air: false, attackRange: 11 },
  // runs at the nearest player or defense and blows itself up — kill it at range
  bomber: { kind: "bomber", hp: 40, speed: 4.0, damage: 70, attackEvery: 1, structureMult: 1.5, reward: 7, radius: 0.5, air: false, attackRange: 1.4 },
  // relentless skeleton: destroy it and the top half keeps crawling at you
  reaper: { kind: "reaper", hp: 100, speed: 1.5, damage: 16, attackEvery: 1.0, structureMult: 1.2, reward: 14, radius: 0.55, air: false, attackRange: 1.4 },
  reaperHalf: { kind: "reaperHalf", hp: 40, speed: 0.8, damage: 10, attackEvery: 0.8, structureMult: 1, reward: 6, radius: 0.5, air: false, attackRange: 1.2 },
  // riot unit: its shield soaks most damage from the front — flank it, arc it, blow it up
  warden: { kind: "warden", hp: 190, speed: 1.3, damage: 26, attackEvery: 1.2, structureMult: 1.4, reward: 20, radius: 0.75, air: false, attackRange: 1.6 },
  // little thief: runs at you, grabs scrap, bolts for the gate. Kill it to get the scrap back
  sprocket: { kind: "sprocket", hp: 45, speed: 5.2, damage: 0, attackEvery: 1, structureMult: 0, reward: 8, radius: 0.4, air: false, attackRange: 1.0 },
  // siege walker: lobs missiles at defenses and players from range
  colossus: { kind: "colossus", hp: 3200, speed: 0.75, damage: 90, attackEvery: 2.2, structureMult: 2.2, reward: 280, radius: 2.0, air: false, attackRange: 3.0 },
  titan: { kind: "titan", hp: 5200, speed: 0.85, damage: 130, attackEvery: 2.1, structureMult: 2.5, reward: 300, radius: 1.7, air: false, attackRange: 2.6 },
};

/* ------------------------------- co-op -------------------------------- */

/**
 * Each extra survivor adds this much to robot HP — and to the team's total
 * loot, which is then split evenly (so nobody fights over who got the kill,
 * and the builder earns as much as the shooter).
 */
export const COOP_SCALE_PER_PLAYER = 0.6;
export function teamScale(players: number) {
  return 1 + COOP_SCALE_PER_PLAYER * (Math.max(1, players) - 1);
}

/** each wave adds this fraction of base HP (wave 10 robots are tougher) */
export const HP_SCALE_PER_WAVE = 0.17;

/* -------------------------------- waves ------------------------------- */

export interface WaveGroup {
  kind: EnemyKind;
  /** drop pods: arrive from the sky anywhere, `count` pods carrying `per` robots each */
  drop?: boolean;
  per?: number;
  count: number;
  /** seconds between spawns of this group */
  every: number;
  /** seconds after wave start before the group begins */
  delay: number;
}

export const WAVES: WaveGroup[][] = [
  [{ kind: "walker", count: 8, every: 2.2, delay: 0 }],
  [
    { kind: "crawler", count: 12, every: 1.0, delay: 0 },
    { kind: "gunner", count: 3, every: 4, delay: 6 },
    { kind: "sprocket", count: 2, every: 6, delay: 10 },
  ],
  [
    { kind: "walker", count: 10, every: 1.8, delay: 0 },
    { kind: "reaper", count: 2, every: 6, delay: 6 },
    { kind: "drone", count: 6, every: 2.5, delay: 8 },
    { kind: "crawler", drop: true, per: 3, count: 2, every: 6, delay: 10 },
  ],
  [
    { kind: "crawler", count: 18, every: 0.7, delay: 0 },
    { kind: "bomber", count: 4, every: 3, delay: 6 },
    { kind: "gunner", count: 5, every: 3, delay: 4 },
    { kind: "brute", count: 2, every: 8, delay: 10 },
  ],
  [
    { kind: "walker", count: 12, every: 1.4, delay: 0 },
    { kind: "warden", count: 2, every: 7, delay: 3 },
    { kind: "sprocket", count: 2, every: 6, delay: 8 },
    { kind: "drone", count: 8, every: 1.8, delay: 5 },
    { kind: "gunner", drop: true, per: 2, count: 3, every: 5, delay: 8 },
    { kind: "brute", count: 2, every: 10, delay: 14 },
  ],
  [
    { kind: "crawler", count: 24, every: 0.55, delay: 0 },
    { kind: "bomber", drop: true, per: 3, count: 2, every: 8, delay: 12 },
    { kind: "gunner", count: 6, every: 2.5, delay: 3 },
    { kind: "brute", drop: true, per: 1, count: 3, every: 6, delay: 8 },
  ],
  [
    { kind: "walker", count: 18, every: 1.1, delay: 0 },
    { kind: "reaper", count: 5, every: 4, delay: 2 },
    { kind: "warden", count: 3, every: 6, delay: 10 },
    { kind: "drone", count: 10, every: 1.5, delay: 4 },
    { kind: "gunner", count: 6, every: 2.5, delay: 6 },
    { kind: "crawler", drop: true, per: 4, count: 4, every: 5, delay: 10 },
  ],
  [
    { kind: "crawler", count: 32, every: 0.45, delay: 0 },
    { kind: "bomber", count: 8, every: 2, delay: 5 },
    { kind: "drone", count: 10, every: 1.6, delay: 6 },
    { kind: "gunner", drop: true, per: 2, count: 4, every: 4, delay: 8 },
    { kind: "brute", count: 4, every: 6, delay: 12 },
  ],
  [
    { kind: "colossus", count: 1, every: 1, delay: 6 },
    { kind: "walker", count: 18, every: 0.9, delay: 0 },
    { kind: "warden", count: 4, every: 5, delay: 4 },
    { kind: "sprocket", count: 4, every: 4, delay: 8 },
    { kind: "drone", count: 12, every: 1.2, delay: 4 },
    { kind: "gunner", count: 8, every: 2, delay: 5 },
    { kind: "brute", drop: true, per: 1, count: 5, every: 4, delay: 8 },
  ],
  [
    { kind: "titan", count: 1, every: 1, delay: 4 },
    { kind: "bomber", count: 8, every: 2.5, delay: 6 },
    { kind: "crawler", count: 26, every: 0.6, delay: 0 },
    { kind: "drone", count: 10, every: 1.5, delay: 10 },
    { kind: "gunner", drop: true, per: 3, count: 4, every: 5, delay: 12 },
    { kind: "brute", count: 3, every: 8, delay: 16 },
  ],
];
