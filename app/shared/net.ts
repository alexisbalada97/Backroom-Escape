/**
 * Online co-op over WebRTC (PeerJS). No game server: the host's browser IS
 * the server. The host registers a short room code on PeerJS's public
 * signalling broker; guests dial that code and every message after the
 * handshake flows peer-to-peer.
 *
 * Topology is a star — guests only talk to the host, the host relays. The
 * host is authoritative for everything that must agree between players:
 * the Wanderer's AI, page/water pickups and the exit door.
 */
import type { DataConnection, Peer } from "peerjs";

export const MAX_PLAYERS = 4;
/** peer ids are `bkrms-<game>-<CODE>` — a code only finds rooms of its own game */
const idFor = (game: string, code: string) => `bkrms-${game}-${code}`;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
const CODE_LEN = 5;
export const PLAYER_COLORS = [0xe8c070, 0x6fb6e8, 0xe87080, 0x8ad48a];

export interface NetPlayer {
  id: number;
  name: string;
  color: number;
}

/** One player's pose + status, sent ~15×/s. Kept tiny — JSON on the wire. */
export interface PlayerSnap {
  id: number;
  x: number;
  z: number;
  /** feet height (stairs / storey) and storey index */
  y: number;
  fl: number;
  /** head height above the feet */
  hy: number;
  /** head yaw / pitch */
  yaw: number;
  pitch: number;
  /** torch aim yaw / pitch (differs from the head in VR) */
  ty: number;
  tp: number;
  /** horizontal speed m/s */
  v: number;
  /** torch on / sneaking / sprinting / in VR */
  f: 0 | 1;
  s: 0 | 1;
  r: 0 | 1;
  vr: 0 | 1;
  /** that player's GameState */
  st: string;
}

export interface EntitySnap {
  st: string;
  x: number;
  y: number;
  z: number;
  h: number;
  fl: number;
  fr: 0 | 1;
}

export type ActKind = "page" | "water" | "door";

/** Messages the Engine cares about. */
export type GameMsg =
  | { t: "p"; p: PlayerSnap } // guest -> host
  | { t: "snap"; ps: PlayerSnap[]; e: EntitySnap | null } // host -> guests
  | { t: "act"; kind: ActKind; i: number } // guest -> host: "I'm grabbing this"
  | { t: "ev"; kind: ActKind; i: number; by: number } // host -> all: it happened
  | { t: "kill"; id: number } // host -> all: the Wanderer took player `id`
  | { t: "ready" } // guest -> host: my engine booted, send me the world
  | { t: "sync"; pages: number[]; waters: number[]; door: boolean; awake: boolean }
  | { t: "left"; id: number }; // synthesized locally when a peer drops

type LobbyMsg =
  | { t: "hello"; name: string }
  | { t: "welcome"; you: number; players: NetPlayer[]; seed: number | null }
  | { t: "lobby"; players: NetPlayer[] }
  | { t: "start"; seed: number }
  | { t: "full" };

const LOBBY = new Set(["hello", "welcome", "lobby", "start", "full"]);

function randomCode() {
  let s = "";
  const buf = new Uint32Array(CODE_LEN);
  crypto.getRandomValues(buf);
  for (let i = 0; i < CODE_LEN; i++) s += CODE_CHARS[buf[i] % CODE_CHARS.length];
  return s;
}

export function normalizeCode(raw: string) {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, CODE_LEN);
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => {
        clearTimeout(id);
        resolve(v);
      },
      (e) => {
        clearTimeout(id);
        reject(e);
      },
    );
  });
}

/**
 * Signalling broker. Defaults to PeerJS's free public cloud (0.peerjs.com);
 * set NEXT_PUBLIC_PEER_HOST (+ _PORT, _PATH, _SECURE) at build time to use a
 * self-hosted `peer` server instead.
 */
function brokerOptions() {
  const host = process.env.NEXT_PUBLIC_PEER_HOST;
  if (!host) return { debug: 0 };
  return {
    debug: 0,
    host,
    port: Number(process.env.NEXT_PUBLIC_PEER_PORT ?? 443),
    path: process.env.NEXT_PUBLIC_PEER_PATH ?? "/",
    secure: process.env.NEXT_PUBLIC_PEER_SECURE !== "0",
  };
}

async function openPeer(id?: string): Promise<Peer> {
  const { Peer } = await import("peerjs");
  return new Promise((resolve, reject) => {
    const opts = brokerOptions();
    const peer = id ? new Peer(id, opts) : new Peer(opts);
    const onErr = (err: { type?: string; message?: string }) => {
      peer.destroy();
      reject(Object.assign(new Error(err.message ?? "peer error"), { type: err.type }));
    };
    peer.once("open", () => {
      peer.off("error", onErr);
      resolve(peer);
    });
    peer.once("error", onErr);
  });
}

/**
 * `M` is the game's own message union (anything with a `t` tag that isn't a
 * lobby message is passed through to `onGame`). Backrooms uses `GameMsg`.
 */
export class NetSession<M extends { t: string } = GameMsg> {
  readonly isHost: boolean;
  readonly code: string;
  myId = 0;
  players: NetPlayer[] = [];
  /** seed of the run in progress (host: set by startRun; guest: from host) */
  seed: number | null = null;
  closed = false;

  onLobby: ((players: NetPlayer[]) => void) | null = null;
  onStart: ((seed: number) => void) | null = null;
  onClosed: ((reason: string) => void) | null = null;
  /** set by the running Engine; `from` is the sender's player id */
  onGame: ((msg: M, from: number) => void) | null = null;

  private peer: Peer;
  /** host: player id -> connection */
  private conns = new Map<number, DataConnection>();
  /** guest: the single link to the host */
  private hostConn: DataConnection | null = null;
  private nextId = 1;

  private constructor(peer: Peer, isHost: boolean, code: string, readonly game: string) {
    this.peer = peer;
    this.isHost = isHost;
    this.code = code;
    // Lost the signalling broker: existing P2P links keep working, but try
    // to come back so late joiners can still find the room.
    peer.on("disconnected", () => {
      if (!this.closed) {
        try {
          peer.reconnect();
        } catch {
          /* destroyed */
        }
      }
    });
  }

  /* ------------------------------ hosting ------------------------------ */

  static async host<M extends { t: string } = GameMsg>(name: string, game = "lvl0"): Promise<NetSession<M>> {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const code = randomCode();
      try {
        const peer = await withTimeout(
          openPeer(idFor(game, code)),
          12000,
          "COULD NOT REACH THE MATCHMAKING SERVER",
        );
        const s = new NetSession<M>(peer, true, code, game);
        s.myId = 0;
        s.players = [{ id: 0, name: cleanName(name), color: PLAYER_COLORS[0] }];
        peer.on("connection", (c) => s.acceptGuest(c));
        return s;
      } catch (e) {
        lastErr = e;
        // code collision on the public broker — roll another
        if ((e as { type?: string }).type !== "unavailable-id") break;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("COULD NOT CREATE ROOM");
  }

  private acceptGuest(conn: DataConnection) {
    let id = -1;
    conn.on("data", (raw) => {
      const msg = raw as LobbyMsg;
      if (id < 0) {
        if (msg.t !== "hello") return;
        if (this.players.length >= MAX_PLAYERS) {
          conn.send({ t: "full" } satisfies LobbyMsg);
          setTimeout(() => conn.close(), 300);
          return;
        }
        id = this.nextId++;
        const used = new Set(this.players.map((p) => p.color));
        const color = PLAYER_COLORS.find((c) => !used.has(c)) ?? PLAYER_COLORS[id % 4];
        this.players.push({ id, name: cleanName(msg.name), color });
        this.conns.set(id, conn);
        conn.send({
          t: "welcome",
          you: id,
          players: this.players,
          seed: this.seed,
        } satisfies LobbyMsg);
        this.broadcastLobby();
        return;
      }
      if (!LOBBY.has((raw as { t: string }).t)) this.onGame?.(raw as M, id);
    });
    const drop = () => {
      if (id < 0 || !this.conns.has(id)) return;
      this.conns.delete(id);
      this.players = this.players.filter((p) => p.id !== id);
      this.broadcastLobby();
      this.onGame?.({ t: "left", id } as unknown as M, id);
    };
    conn.on("close", drop);
    conn.on("error", drop);
  }

  private broadcastLobby() {
    this.broadcast({ t: "lobby", players: this.players });
    this.onLobby?.(this.players);
  }

  /** Host: begin (or restart) a run for everyone in the room. */
  startRun(seed: number) {
    if (!this.isHost) return;
    this.seed = seed;
    this.broadcast({ t: "start", seed });
    this.onStart?.(seed);
  }

  /* ------------------------------ joining ------------------------------ */

  static async join<M extends { t: string } = GameMsg>(rawCode: string, name: string, game = "lvl0"): Promise<NetSession<M>> {
    const code = normalizeCode(rawCode);
    if (code.length !== CODE_LEN) throw new Error("THAT CODE IS 5 CHARACTERS");
    const peer = await withTimeout(openPeer(), 12000, "COULD NOT REACH THE MATCHMAKING SERVER");
    const s = new NetSession<M>(peer, false, code, game);
    try {
      await withTimeout(s.dialHost(name), 25000, "THE ROOM DID NOT ANSWER");
    } catch (e) {
      s.leave(true);
      throw e;
    }
    return s;
  }

  private dialHost(name: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const conn = this.peer.connect(idFor(this.game, this.code), {
        reliable: true,
        serialization: "json",
      });
      this.hostConn = conn;
      let welcomed = false;
      this.peer.once("error", (err: { type?: string }) => {
        if (!welcomed) {
          reject(new Error(err.type === "peer-unavailable" ? "NO ROOM WITH THAT CODE" : "CONNECTION FAILED"));
        }
      });
      conn.on("open", () => conn.send({ t: "hello", name: cleanName(name) } satisfies LobbyMsg));
      conn.on("data", (raw) => {
        const msg = raw as LobbyMsg;
        switch (msg.t) {
          case "full":
            reject(new Error("THAT ROOM IS FULL (4 MAX)"));
            return;
          case "welcome":
            welcomed = true;
            this.myId = msg.you;
            this.players = msg.players;
            this.seed = msg.seed;
            // (a run already in progress is picked up by the caller via .seed)
            resolve();
            return;
          case "lobby":
            this.players = msg.players;
            this.onLobby?.(msg.players);
            return;
          case "start":
            this.seed = msg.seed;
            this.onStart?.(msg.seed);
            return;
          default:
            if (!LOBBY.has((raw as { t: string }).t)) this.onGame?.(raw as M, 0);
        }
      });
      const lost = () => {
        if (!welcomed) reject(new Error("CONNECTION FAILED"));
        else if (!this.closed) {
          this.leave(true);
          this.onClosed?.("THE HOST LEFT — THE ROOM IS GONE");
        }
      };
      conn.on("close", lost);
      conn.on("error", lost);
    });
  }

  /* ------------------------------ sending ------------------------------ */

  /** Guest: to the host. Host: to every guest. */
  send(msg: M) {
    if (this.isHost) this.broadcast(msg);
    else if (this.hostConn?.open) this.hostConn.send(msg);
  }

  sendTo(id: number, msg: M) {
    const c = this.conns.get(id);
    if (c?.open) c.send(msg);
  }

  private broadcast(msg: LobbyMsg | M) {
    for (const c of this.conns.values()) if (c.open) c.send(msg);
  }

  nameOf(id: number) {
    return this.players.find((p) => p.id === id)?.name ?? `PLAYER ${id + 1}`;
  }

  colorOf(id: number) {
    return this.players.find((p) => p.id === id)?.color ?? PLAYER_COLORS[id % 4];
  }

  /** Leave on purpose: no "room closed" callback, no more lobby updates. */
  close() {
    this.onClosed = null;
    this.onLobby = null;
    this.onStart = null;
    this.leave(true);
  }

  leave(silent = false) {
    if (this.closed) return;
    this.closed = true;
    this.onGame = null;
    try {
      this.hostConn?.close();
      for (const c of this.conns.values()) c.close();
      this.peer.destroy();
    } catch {
      /* already gone */
    }
    if (!silent) this.onClosed?.("LEFT THE ROOM");
  }
}

function cleanName(n: string) {
  const s = (n || "").replace(/[^\p{L}\p{N} _.-]/gu, "").trim().slice(0, 14).toUpperCase();
  return s || "STRANGER";
}
