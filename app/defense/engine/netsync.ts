import * as THREE from "three";
import { ENEMIES, EnemyKind, SHOP_ORDER, StructureKind } from "./config";
import { World, WorldEvent, Enemy, Structure, Phase, cellX, cellZ, facingAt } from "./world";

/**
 * Reactor Siege online: the host runs the World and ships it ~15×/s; guests
 * keep a replica that they interpolate and render, and send the host what
 * they do. Everything goes as compact arrays — a full horde is a few KB.
 *
 * Trust model: co-op between friends. Each client moves its own body and
 * applies its own blaster/baton hits (no lag on your own shots); the host
 * owns robots, structures, the core, wallets and anything that costs scrap.
 */

const KINDS: EnemyKind[] = ["crawler", "walker", "drone", "brute", "titan", "gunner", "bomber", "reaper", "reaperHalf", "warden", "sprocket", "colossus"];
const PHASES: Phase[] = ["ready", "build", "wave", "won", "lost"];
const TRACERS = ["turret", "drone", "player"] as const;

/** one player as everyone else needs them */
export interface TDPlayerSnap {
  id: number;
  x: number;
  z: number;
  hy: number;
  yaw: number;
  pitch: number;
  /** blaster aim */
  ty: number;
  tp: number;
  st: string;
  vr: 0 | 1;
  /** host-owned (ignored when a guest sends it) */
  hp?: number;
  al?: 0 | 1;
  rt?: number;
  sc?: number;
  inv?: number[];
  /** what they're moving: [kind index, hp] */
  cr?: [number, number] | null;
  /** grenades in the belt */
  gr?: number;
  /** raised hand shield centre (guest → host) */
  sh?: number[] | null;
}

export interface TDSnap {
  ph: number;
  w: number;
  bt: number;
  core: number;
  kills: number;
  earned: number;
  ps: TDPlayerSnap[];
  /** enemies: id, kind, x, y, z, yaw, hp%, attacking */
  es: number[];
  /** structures: id, kind, gx, gz, hp, maxHp, aim, pool, yaw */
  ss: number[];
  /** projectiles: id, kind (0 bolt / 1 grenade), x, y, z, vx, vy, vz */
  pj: number[];
  /** pods: id, x, z, altitude */
  pd: number[];
  /** overcharge cells on the floor: id, x, z */
  cl: number[];
  /** events since the last snapshot */
  ev: (string | number)[][];
}

export type TDMsg =
  | { t: "p"; p: TDPlayerSnap }
  | { t: "snap"; s: TDSnap }
  | { t: "buy"; kind: StructureKind }
  | { t: "place"; kind: StructureKind; gx: number; gz: number; yaw?: number }
  | { t: "wave" }
  | { t: "dmg"; id: number; a: number; kx: number; kz: number }
  | { t: "shot"; f: number[]; to: number[] }
  | { t: "pickup"; id: number }
  | { t: "throw"; p: number[]; v: number[] }
  | { t: "buyg" }
  | { t: "repair"; id: number; dt: number }
  | { t: "res"; ok: boolean; what: "buy" | "place" | "pickup"; kind: StructureKind }
  | { t: "left"; id: number };

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const v3 = (a: (string | number)[], i: number) => new THREE.Vector3(a[i] as number, a[i + 1] as number, a[i + 2] as number);

/* ------------------------------ events ------------------------------ */

export function encodeEvent(e: WorldEvent, by = -1): (string | number)[] | null {
  switch (e.t) {
    case "tracer":
      return ["tr", TRACERS.indexOf(e.kind), r1(e.from.x), r1(e.from.y), r1(e.from.z), r1(e.to.x), r1(e.to.y), r1(e.to.z), by];
    case "zap":
      return ["zp", ...e.points.flatMap((p) => [r1(p.x), r1(p.y), r1(p.z)])];
    case "explode":
      return ["ex", r1(e.at.x), r1(e.at.y), r1(e.at.z), r1(e.size)];
    case "coreHit":
      return ["ch", Math.round(e.amount)];
    case "shieldHit":
      return ["sh", r1(e.at.x), r1(e.at.y), r1(e.at.z)];
    case "structureLost":
      return ["sl", SHOP_ORDER.indexOf(e.s.kind)];
    case "playerHit":
      return ["ph", e.id, Math.round(e.amount), r1(e.sx ?? 9999), r1(e.sz ?? 9999)];
    case "playerDown":
      return ["pd", e.id];
    case "playerUp":
      return ["pu", e.id];
    case "waveStart":
      return ["ws", e.wave];
    case "waveClear":
      return ["wc", e.wave, e.bonus];
    case "overcharge":
      return ["oc", e.id];
    case "parry":
      return ["py", e.id];
    case "blocked":
      return ["bk", r1(e.at.x), r1(e.at.y), r1(e.at.z)];
    case "stolen":
      return ["sn", e.id, e.amount];
    case "recovered":
      return ["rc", e.id, e.amount];
    case "stomp":
      return ["st", r1(e.at.x), r1(e.at.z)];
    case "won":
      return ["won"];
    case "lost":
      return ["lost"];
    default:
      return null; // structureHit / hit / reward: carried by the snapshot itself
  }
}

/** decoded events plus who fired (so a shooter doesn't draw their own bolt twice) */
export function decodeEvent(a: (string | number)[]): { ev: WorldEvent; by: number } | null {
  switch (a[0]) {
    case "tr":
      return { ev: { t: "tracer", kind: TRACERS[a[1] as number], from: v3(a, 2), to: v3(a, 5) }, by: a[8] as number };
    case "zp": {
      const points: THREE.Vector3[] = [];
      for (let i = 1; i + 2 < a.length; i += 3) points.push(v3(a, i));
      return { ev: { t: "zap", points }, by: -1 };
    }
    case "ex":
      return { ev: { t: "explode", at: v3(a, 1), size: a[4] as number }, by: -1 };
    case "ch":
      return { ev: { t: "coreHit", amount: a[1] as number }, by: -1 };
    case "sh":
      return { ev: { t: "shieldHit", at: v3(a, 1) }, by: -1 };
    case "sl": {
      const kind = SHOP_ORDER[a[1] as number];
      const s = { kind } as Structure;
      return { ev: { t: "structureLost", s }, by: -1 };
    }
    case "ph":
      return {
        ev: {
          t: "playerHit", id: a[1] as number, amount: a[2] as number,
          sx: a[3] === 9999 ? undefined : (a[3] as number), sz: a[4] === 9999 ? undefined : (a[4] as number),
        },
        by: -1,
      };
    case "pd":
      return { ev: { t: "playerDown", id: a[1] as number }, by: -1 };
    case "pu":
      return { ev: { t: "playerUp", id: a[1] as number }, by: -1 };
    case "ws":
      return { ev: { t: "waveStart", wave: a[1] as number }, by: -1 };
    case "wc":
      return { ev: { t: "waveClear", wave: a[1] as number, bonus: a[2] as number }, by: -1 };
    case "oc":
      return { ev: { t: "overcharge", id: a[1] as number }, by: -1 };
    case "py":
      return { ev: { t: "parry", id: a[1] as number }, by: -1 };
    case "st":
      return { ev: { t: "stomp", at: new THREE.Vector3(a[1] as number, 0.2, a[2] as number) }, by: -1 };
    case "bk":
      return { ev: { t: "blocked", at: v3(a, 1) }, by: -1 };
    case "sn":
      return { ev: { t: "stolen", id: a[1] as number, amount: a[2] as number }, by: -1 };
    case "rc":
      return { ev: { t: "recovered", id: a[1] as number, amount: a[2] as number }, by: -1 };
    case "won":
      return { ev: { t: "won" }, by: -1 };
    case "lost":
      return { ev: { t: "lost" }, by: -1 };
  }
  return null;
}

/* ------------------------------ host side ------------------------------ */

export function encodeSnap(w: World, poses: Map<number, TDPlayerSnap>, ev: (string | number)[][]): TDSnap {
  const es: number[] = [];
  for (const e of w.enemies) {
    if (!e.alive) continue;
    es.push(e.id, KINDS.indexOf(e.def.kind), r2(e.pos.x), r1(e.pos.y), r2(e.pos.z), r2(e.yaw), Math.ceil((e.hp / e.maxHp) * 100), e.attacking ? 1 : 0);
  }
  const ss: number[] = [];
  for (const s of w.structures) {
    if (!s.alive) continue;
    ss.push(s.id, SHOP_ORDER.indexOf(s.kind), s.gx, s.gz, Math.ceil(s.hp), s.maxHp, r2(s.aim), Math.round(s.pool), r2(s.yaw));
  }
  const ps: TDPlayerSnap[] = [];
  for (const p of w.players.values()) {
    const pose = poses.get(p.id);
    ps.push({
      ...(pose ?? { id: p.id, yaw: 0, pitch: 0, ty: 0, tp: 0, hy: 1.7, st: "idle", vr: 0 }),
      id: p.id,
      x: r2(p.pos.x),
      z: r2(p.pos.z),
      hp: Math.ceil(p.hp),
      al: p.alive ? 1 : 0,
      rt: r1(p.respawnT),
      sc: r1(p.scrap),
      inv: SHOP_ORDER.map((k) => p.inventory[k]),
      cr: p.carrying ? [SHOP_ORDER.indexOf(p.carrying.kind), Math.ceil(p.carrying.hp)] : null,
      gr: p.grenades,
    });
  }
  const pj: number[] = [];
  for (const p of w.projectiles) {
    if (!p.alive) continue;
    pj.push(p.id, p.kind === "grenade" ? 1 : p.kind === "missile" ? 3 : p.reflected ? 2 : 0, r2(p.pos.x), r2(p.pos.y), r2(p.pos.z), r2(p.vel.x), r2(p.vel.y), r2(p.vel.z));
  }
  const pd: number[] = [];
  for (const p of w.pods) pd.push(p.id, r2(p.pos.x), r2(p.pos.z), r1(p.y));
  const cl: number[] = [];
  for (const c of w.cells) cl.push(c.id, r2(c.pos.x), r2(c.pos.z));
  return {
    pj,
    pd,
    cl,
    ph: PHASES.indexOf(w.phase),
    w: w.wave,
    bt: r1(w.buildTimer),
    core: Math.ceil(w.coreHp),
    kills: w.kills,
    earned: Math.round(w.scrapEarned),
    ps,
    es,
    ss,
    ev,
  };
}

/* ------------------------------ guest side ------------------------------ */

/**
 * Applies host snapshots to a local World that never steps. Robots glide
 * between snapshots; structures and wallets are taken as they come.
 */
export class Replica {
  private target = new Map<number, { x: number; y: number; z: number; yaw: number }>();
  /** other players' latest poses, for avatars */
  poses = new Map<number, TDPlayerSnap>();

  apply(w: World, s: TDSnap, myId: number) {
    w.phase = PHASES[s.ph] ?? "ready";
    w.wave = s.w;
    w.buildTimer = s.bt;
    w.coreHp = s.core;
    w.kills = s.kills;
    w.scrapEarned = s.earned;

    // players: my wallet/health from the host, my position stays mine
    const seen = new Set<number>();
    for (const p of s.ps) {
      seen.add(p.id);
      const st = w.player(p.id);
      st.hp = p.hp ?? st.hp;
      st.alive = p.al === 1;
      st.respawnT = p.rt ?? 0;
      st.scrap = p.sc ?? st.scrap;
      if (p.inv) SHOP_ORDER.forEach((k, i) => (st.inventory[k] = p.inv![i]));
      st.carrying = p.cr ? { kind: SHOP_ORDER[p.cr[0]], hp: p.cr[1], maxHp: p.cr[1] } : null;
      if (p.gr !== undefined) st.grenades = p.gr;
      if (p.id !== myId) {
        st.pos.set(p.x, 0, p.z);
        this.poses.set(p.id, p);
      }
    }
    for (const id of [...w.players.keys()]) {
      if (!seen.has(id) && id !== myId) {
        w.removePlayer(id);
        this.poses.delete(id);
      }
    }

    // enemies
    const byId = new Map<number, Enemy>();
    for (const e of w.enemies) if (e.alive) byId.set(e.id, e);
    const next: Enemy[] = [];
    for (let i = 0; i < s.es.length; i += 8) {
      const id = s.es[i];
      const def = ENEMIES[KINDS[s.es[i + 1]]];
      const x = s.es[i + 2], y = s.es[i + 3], z = s.es[i + 4], yaw = s.es[i + 5];
      const hpPct = s.es[i + 6] / 100;
      let e = byId.get(id);
      if (!e) {
        e = {
          id, def, pos: new THREE.Vector3(x, y, z), vel: new THREE.Vector3(),
          hp: hpPct * def.hp, maxHp: def.hp, attackCd: 0, yaw, phase: Math.random() * 6,
          flash: 0, attacking: false, alive: true,
        };
      } else if (hpPct * e.maxHp < e.hp - 0.5) {
        e.flash = 1; // took a hit since last time
      }
      e.hp = hpPct * e.maxHp;
      const atk = s.es[i + 7] === 1;
      if (atk && !e.attacking) e.attackCd = e.def.attackEvery;
      e.attacking = atk;
      this.target.set(id, { x, y, z, yaw });
      next.push(e);
    }
    for (const id of [...this.target.keys()]) if (!next.some((e) => e.id === id)) this.target.delete(id);
    w.enemies = next;

    // structures
    const old = new Map<number, Structure>();
    for (const st of w.structures) old.set(st.id, st);
    const list: Structure[] = [];
    for (let i = 0; i < s.ss.length; i += 9) {
      const id = s.ss[i];
      let st = old.get(id);
      if (!st) {
        const gx = s.ss[i + 2], gz = s.ss[i + 3];
        const x = cellX(gx), z = cellZ(gz);
        st = {
          id, kind: SHOP_ORDER[s.ss[i + 1]], gx, gz, pos: new THREE.Vector3(x, 0, z),
          hp: 0, maxHp: 0, cd: 0, yaw: s.ss[i + 8] ?? facingAt(x, z), aim: 0, pool: 0, lastHit: -100, alive: true,
        };
      }
      st.hp = s.ss[i + 4];
      st.maxHp = s.ss[i + 5];
      st.aim = s.ss[i + 6];
      st.pool = s.ss[i + 7];
      list.push(st);
    }
    for (const st of old.values()) if (!list.includes(st)) st.alive = false;
    w.setStructures(list);

    // projectiles + pods: taken as-is, then extrapolated locally until the next snapshot
    w.projectiles = [];
    for (let i = 0; i < s.pj.length; i += 8) {
      w.projectiles.push({
        id: s.pj[i], kind: s.pj[i + 1] === 1 ? "grenade" : s.pj[i + 1] === 3 ? "missile" : "bolt", reflected: s.pj[i + 1] === 2,
        pos: new THREE.Vector3(s.pj[i + 2], s.pj[i + 3], s.pj[i + 4]),
        vel: new THREE.Vector3(s.pj[i + 5], s.pj[i + 6], s.pj[i + 7]),
        life: 1, alive: true,
      });
    }
    w.cells = [];
    for (let i = 0; i < (s.cl?.length ?? 0); i += 3) w.cells.push({ id: s.cl[i], pos: new THREE.Vector3(s.cl[i + 1], 0.35, s.cl[i + 2]), life: 1 });
    w.pods = [];
    for (let i = 0; i < s.pd.length; i += 4) {
      w.pods.push({ id: s.pd[i], pos: new THREE.Vector3(s.pd[i + 1], 0, s.pd[i + 2]), y: s.pd[i + 3], kind: "crawler", per: 0, alive: true });
    }
  }

  /** move replicated robots toward their latest snapshot */
  interpolate(w: World, dt: number) {
    for (const p of w.projectiles) {
      if (p.kind === "grenade" || p.kind === "missile") p.vel.y -= 9.8 * dt;
      p.pos.addScaledVector(p.vel, dt);
    }
    for (const p of w.pods) p.y = Math.max(0, p.y - 20 * dt);
    const k = Math.min(1, dt * 12);
    for (const e of w.enemies) {
      const t = this.target.get(e.id);
      if (!t) continue;
      const ox = e.pos.x, oz = e.pos.z;
      if (Math.hypot(t.x - ox, t.z - oz) > 4) e.pos.set(t.x, t.y, t.z);
      else {
        e.pos.x += (t.x - ox) * k;
        e.pos.y += (t.y - e.pos.y) * k;
        e.pos.z += (t.z - oz) * k;
      }
      let d = t.yaw - e.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      e.yaw += d * k;
      e.phase += Math.hypot(e.pos.x - ox, e.pos.z - oz) * 2.6 + (e.def.air ? dt * 10 : 0);
      e.flash = Math.max(0, e.flash - dt * 6);
      if (e.attacking) {
        e.attackCd -= dt;
        if (e.attackCd <= 0) e.attackCd += e.def.attackEvery;
      }
    }
  }
}
