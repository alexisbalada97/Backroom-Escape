"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DefenseEngine, TDCallbacks, TDHud, TDState, TDStats, TeamEntry } from "./engine/DefenseEngine";
import { SHOP_ORDER, STRUCTURES, WAVES } from "./engine/config";
import { NetSession, normalizeCode, type NetPlayer } from "../shared/net";
import type { TDMsg } from "./engine/netsync";

type TDNet = NetSession<TDMsg>;

const DefenseCanvas = dynamic(() => import("./DefenseCanvas"), { ssr: false });

const font = "font-mono tracking-[0.18em]";

export default function DefenseShell() {
  const engineRef = useRef<DefenseEngine | null>(null);
  const autoStart = useRef(false);
  const lastVR = useRef(false);
  const [runId, setRunId] = useState(0);
  const [state, setState] = useState<TDState>("idle");
  const [booted, setBooted] = useState(false);
  const [hud, setHud] = useState<TDHud | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [stats, setStats] = useState<TDStats | null>(null);
  const [banner, setBanner] = useState<{ title: string; sub: string; tone: "alert" | "good"; key: number } | null>(null);
  const vr = useVRSupport();
  const touchOnly = useTouchOnly();
  const questUA = useQuestBrowser();

  // ---- online co-op
  const [net, setNet] = useState<TDNet | null>(null);
  const [lobby, setLobby] = useState<NetPlayer[]>([]);
  const [inRun, setInRun] = useState(false);
  const [view, setView] = useState<"main" | "online">("main");
  const [busy, setBusy] = useState(false);
  const [netError, setNetError] = useState<string | null>(null);
  const [name, setName] = useState(() => {
    try {
      return typeof window === "undefined" ? "" : localStorage.getItem("backrooms:name") ?? "";
    } catch {
      return "";
    }
  });
  const [code, setCode] = useState("");

  const cbRef = useRef<TDCallbacks>({
    onState: (s) => setState(s),
    onHud: (h) => setHud(h),
    onToast: (m) => setToast(m),
    onError: (m) => setErrors((list) => (list.includes(m) || list.length >= 4 ? list : [...list, m])),
    onStats: (s) => setStats(s),
    onBanner: (title, sub, tone) => setBanner({ title, sub, tone, key: Date.now() }),
    onHitMarker: (k) => {
      // drive the marker straight on the DOM: 6 shots a second shouldn't re-render React
      const el = document.getElementById("td-hitmarker");
      if (!el) return;
      el.dataset.kind = k;
      el.style.opacity = "1";
      el.style.transform = `translate(-50%, -50%) scale(${k === "kill" ? 1.35 : 1})`;
      clearTimeout((el as HTMLElement & { _t?: number })._t);
      (el as HTMLElement & { _t?: number })._t = window.setTimeout(() => (el.style.opacity = "0"), k === "kill" ? 220 : 110);
    },
  });

  const onReady = useCallback((e: DefenseEngine) => {
    engineRef.current = e;
    setBooted(true);
    if (autoStart.current) {
      autoStart.current = false;
      e.start();
    }
  }, []);

  useEffect(() => {
    if (!banner) return;
    const id = setTimeout(() => setBanner(null), 2800);
    return () => clearTimeout(id);
  }, [banner]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 3400);
    return () => clearTimeout(id);
  }, [toast]);

  const play = () => {
    lastVR.current = false;
    engineRef.current?.start();
  };
  const playVR = () => {
    lastVR.current = true;
    engineRef.current?.startVR();
  };
  const reset = (auto: boolean) => {
    autoStart.current = auto;
    engineRef.current = null;
    setBooted(false);
    setState("idle");
    setHud(null);
    setStats(null);
    setRunId((r) => r + 1);
  };

  const wire = (s: TDNet) => {
    s.onLobby = (ps) => setLobby([...ps]);
    s.onStart = () => {
      setInRun(true);
      setView("main");
      reset(false); // everyone remounts into a fresh run together
    };
    s.onClosed = (reason) => {
      setNet(null);
      setInRun(false);
      setLobby([]);
      setNetError(reason);
      setView("online");
      reset(false);
    };
    setNet(s);
    setLobby([...s.players]);
  };
  const connect = async (fn: () => Promise<TDNet>) => {
    if (busy) return;
    setBusy(true);
    setNetError(null);
    try {
      localStorage.setItem("backrooms:name", name.trim());
    } catch {
      /* storage blocked */
    }
    try {
      const s = await fn();
      wire(s);
      if (s.seed !== null) s.onStart?.(s.seed); // joined a run already going
    } catch (e) {
      setNetError(e instanceof Error ? e.message.toUpperCase() : "CONNECTION FAILED");
    } finally {
      setBusy(false);
    }
  };
  const host = () => connect(() => NetSession.host<TDMsg>(name, "td"));
  const join = () => connect(() => NetSession.join<TDMsg>(code, name, "td"));
  const startRun = () => net?.startRun((Date.now() ^ (Math.random() * 0xffffff)) >>> 0);
  const leave = () => {
    net?.close();
    setNet(null);
    setInRun(false);
    setLobby([]);
    setView("main");
    reset(false);
  };
  useEffect(() => () => net?.close(), [net]);
  // errors outside the game loop (loading, entering VR): catch them too
  useEffect(() => {
    const add = (m: string) => setErrors((list) => (list.includes(m) || list.length >= 4 ? list : [...list, m]));
    const onErr = (e: ErrorEvent) => add(`${e.message} @ ${e.filename?.split("/").pop()}:${e.lineno}`);
    const onRej = (e: PromiseRejectionEvent) => add(`unhandled: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`);
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);

  return (
    <div className="fixed inset-0 select-none overflow-hidden bg-[#05070b] text-cyan-50">
      <DefenseCanvas key={runId} callbacksRef={cbRef} onReady={onReady} net={inRun ? net : null} />

      {errors.length > 0 && state !== "playing" && (
        <div className={`${font} absolute inset-x-4 top-3 z-30 mx-auto max-w-2xl border border-red-400/60 bg-red-950/90 px-4 py-3 text-[11px] leading-5 text-red-100`}>
          <div className="mb-1 font-bold tracking-[0.2em]">ERROR — SEND A PHOTO OF THIS TO CLAUDE</div>
          {errors.map((m) => (
            <div key={m} className="break-words">{m}</div>
          ))}
        </div>
      )}
      {toast && (
        <div className={`${font} pointer-events-none absolute left-1/2 top-[17%] z-20 -translate-x-1/2 border border-cyan-300/25 bg-black/75 px-5 py-2 text-center text-[12px] text-cyan-100`}>
          {toast}
        </div>
      )}

      {state === "playing" && hud && <Hud hud={hud} />}

      {state === "playing" && banner && (
        <div key={banner.key} className="td-banner pointer-events-none absolute inset-x-0 top-[30%] flex flex-col items-center">
          <div
            className={`${font} w-full py-4 text-center ${banner.tone === "alert" ? "bg-gradient-to-r from-transparent via-red-900/55 to-transparent" : "bg-gradient-to-r from-transparent via-cyan-900/50 to-transparent"}`}
          >
            <div
              className={`text-5xl font-bold tracking-[0.35em] ${banner.tone === "alert" ? "text-red-200" : "text-cyan-100"}`}
              style={{ textShadow: banner.tone === "alert" ? "0 0 30px rgba(255,60,40,0.7)" : "0 0 30px rgba(64,224,255,0.7)" }}
            >
              {banner.title}
            </div>
            <div className={`mt-2 text-[12px] tracking-[0.5em] ${banner.tone === "alert" ? "text-red-200/75" : "text-amber-200/85"}`}>{banner.sub}</div>
          </div>
        </div>
      )}

      {state === "idle" && view === "online" && !net && (
        <Panel>
          <OnlinePanel
            name={name}
            setName={setName}
            code={code}
            setCode={(c) => setCode(normalizeCode(c))}
            busy={busy}
            error={netError}
            onHost={host}
            onJoin={join}
            onBack={() => {
              setNetError(null);
              setView("main");
            }}
          />
        </Panel>
      )}

      {state === "idle" && net && !inRun && (
        <Panel>
          <Lobby net={net} players={lobby} onStart={startRun} onLeave={leave} />
        </Panel>
      )}

      {state === "idle" && view === "main" && (!net || inRun) && (
        <Panel>
          <div className={`${font} text-[11px] text-amber-300/70`}>A VR TOWER DEFENSE · META QUEST</div>
          <h1 className={`${font} mt-3 text-5xl font-bold text-cyan-100 sm:text-6xl`} style={{ textShadow: "0 0 30px rgba(64,224,255,0.45)" }}>
            REACTOR SIEGE
          </h1>
          <p className={`${font} mt-5 max-w-lg text-center text-[13px] leading-6 tracking-[0.08em] text-cyan-100/60`}>
            Ten waves of machines are coming for the reactor. Kill them for
            scrap, spend it at the yellow terminal on barricades, turrets,
            tesla coils and shields — and when the scrap runs dry, it&apos;s
            you, a blaster and a shock baton.
          </p>

          {net && (
            <div className={`${font} mt-6 border border-cyan-300/25 bg-cyan-300/5 px-6 py-3 text-center text-[11px] text-cyan-100/75`}>
              ONLINE · ROOM {net.code} · {lobby.map((p) => p.name).join(" · ")}
              <div className="mt-1 text-[10px] text-cyan-100/45">
                SAME YARD, SAME CORE. YOUR OWN SCRAP — EVERY KILL PAYS EVERYONE.
              </div>
            </div>
          )}

          {touchOnly ? (
            <p className={`${font} mt-8 max-w-sm text-center text-[12px] leading-6 text-amber-300/80`}>
              THIS ONE NEEDS A KEYBOARD + MOUSE, OR A VR HEADSET (META QUEST BROWSER).
            </p>
          ) : (
            <div className={`${font} mt-8 grid grid-cols-1 gap-x-10 gap-y-2 border-y border-cyan-200/10 py-5 text-[11px] sm:grid-cols-2`}>
              {/* VR-only game: the controller map is the one that matters */}
              {(
                [
                    ["L-STICK", "move · push fully to run"],
                    ["R-STICK ↔", "turn (snap or smooth: comfort screen)"],
                    ["R-STICK ↕", "rotate a defense while placing"],
                    ["R-TRIGGER", "fire · place · buy"],
                    ["SWING L", "shock baton"],
                    ["A / B", "build mode / cancel"],
                    ["X", "start next wave"],
                    ["GRIP @ HIP", "holster / draw"],
                    ["GRIP @ HANDLE", "move a defense (free hand)"],
                    ["Y + L-TRIGGER", "grenade: hold, swing, let go"],
                    ["L-GRIP (free)", "hand shield — parries bolts"],
                    ["R-STICK CLICK", "blaster ↔ scatter"],
                    ["R-TRIGGER (free)", "repair beam on a defense"],
                    ["BOTH STICKS IN", "hold 1 s: pause / leave VR"],
                  ]
              ).map(([k, a]) => (
                <div key={k} className="flex items-center gap-3">
                  <kbd className="min-w-[5.5rem] rounded-sm border border-cyan-200/30 bg-cyan-200/10 px-2 py-0.5 text-center text-[10px] text-cyan-50 shadow-[inset_0_-2px_0_rgba(64,224,255,0.25)]">
                    {k}
                  </kbd>
                  <span className="tracking-[0.08em] text-cyan-100/55">{a}</span>
                </div>
              ))}
            </div>
          )}

          <div className="mt-9 flex flex-wrap items-center justify-center gap-4">
            {/* VR-only game: without a headset, say so; keep a small flat preview for testing */}
            {!vr && (
              <div className={`${font} w-full text-center text-[12px] leading-6 text-amber-300/85`}>
                {questUA
                  ? "THIS BROWSER ISN'T OFFERING VR RIGHT NOW — RELOAD THE PAGE, OR CHECK THE SITE'S VR PERMISSION IN THE BROWSER SETTINGS"
                  : "REACTOR SIEGE IS A VR GAME — OPEN THIS PAGE IN THE META QUEST BROWSER"}
              </div>
            )}
            {!touchOnly && !vr && !questUA && (
              <button
                onClick={play}
                disabled={!booted}
                className={`${font} border border-cyan-100/25 px-6 py-2 text-[11px] text-cyan-100/60 transition hover:border-cyan-100/60 disabled:opacity-40`}
              >
                {booted ? "FLAT PREVIEW (TESTING)" : "LOADING…"}
              </button>
            )}
            {vr && (
              <button
                onClick={playVR}
                disabled={!booted}
                className={`${font} bg-amber-300 px-9 py-3 text-sm font-bold text-black transition hover:bg-amber-200 disabled:opacity-40`}
              >
                ENTER VR
              </button>
            )}
            {net ? (
              <button onClick={leave} className={`${font} border border-red-300/40 px-8 py-3 text-sm text-red-200/80 transition hover:border-red-300`}>
                LEAVE ROOM
              </button>
            ) : (
              <button
                onClick={() => setView("online")}
                className={`${font} border border-cyan-300/50 px-8 py-3 text-sm text-cyan-100 transition hover:bg-cyan-300/10`}
              >
                PLAY ONLINE
              </button>
            )}
            <Link href="/" className={`${font} border border-cyan-100/30 px-8 py-3 text-sm text-cyan-100/70 transition hover:border-cyan-100/80`}>
              ALL GAMES
            </Link>
          </div>
        </Panel>
      )}

      {state === "paused" && (
        <Panel dim>
          <h2 className={`${font} text-4xl text-cyan-100`}>PAUSED</h2>
          <p className={`${font} mt-3 text-[12px] text-cyan-100/45`}>
            {net ? "online the machines don't wait — they can still hit you here." : "the machines are waiting."}
          </p>
          {vr && (
            <Armed onClick={() => engineRef.current?.resumeVR()} className={`${font} mt-8 bg-amber-300 px-10 py-3 text-sm font-bold text-black`}>
              RESUME IN VR
            </Armed>
          )}
          <Armed onClick={() => engineRef.current?.resume()} className={`${font} ${vr ? "mt-4" : "mt-8"} border border-cyan-100/40 px-10 py-3 text-sm text-cyan-100`}>
            RESUME
          </Armed>
          <Armed onClick={() => (net ? leave() : reset(false))} className={`${font} mt-4 border border-cyan-100/15 px-10 py-2.5 text-[12px] text-cyan-100/50`}>
            {net ? "LEAVE ROOM" : "ABANDON RUN"}
          </Armed>
        </Panel>
      )}

      {(state === "won" || state === "lost") && (
        <Panel dim>
          <h2
            className={`${font} text-5xl font-bold ${state === "won" ? "text-cyan-100" : "text-red-300"}`}
            style={{ textShadow: state === "won" ? "0 0 40px rgba(64,224,255,0.6)" : "0 0 40px rgba(255,60,60,0.5)" }}
          >
            {state === "won" ? "THE CORE HOLDS" : "CORE DESTROYED"}
          </h2>
          <div className={`${font} mt-3 text-[11px] tracking-[0.4em] ${state === "won" ? "text-amber-200/80" : "text-red-200/60"}`}>
            {state === "won" ? "THE MACHINES BROKE ON YOUR LINE" : "THE YARD IS THEIRS NOW"}
          </div>
          {stats && (
            <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ["WAVE", state === "won" ? `${WAVES.length}/${WAVES.length}` : `${stats.wave}/${WAVES.length}`],
                ["MACHINES", `${stats.kills}`],
                ["SCRAP EARNED", `${stats.scrap}`],
                ["TIME", `${Math.floor(stats.seconds / 60)}:${(stats.seconds % 60).toString().padStart(2, "0")}`],
              ].map(([label, value]) => (
                <div key={label} className={`${font} min-w-[9rem] border border-cyan-200/15 bg-[#05101a]/70 px-5 py-3 text-center`}>
                  <div className="text-[9px] text-cyan-200/55">{label}</div>
                  <div className={`mt-1 text-2xl font-bold ${state === "won" ? "text-cyan-50" : "text-red-100"}`}>{value}</div>
                </div>
              ))}
            </div>
          )}
          <div className="mt-9 flex flex-wrap justify-center gap-4">
            {net ? (
              net.isHost ? (
                <Armed onClick={startRun} className={`${font} bg-cyan-200 px-10 py-3 text-sm font-bold text-black`}>
                  NEW RUN FOR EVERYONE
                </Armed>
              ) : (
                <p className={`${font} self-center text-[12px] text-cyan-100/60`}>WAITING FOR THE HOST TO START A NEW RUN…</p>
              )
            ) : (
              <Armed onClick={() => reset(!lastVR.current)} className={`${font} bg-cyan-200 px-10 py-3 text-sm font-bold text-black`}>
                PLAY AGAIN
              </Armed>
            )}
            {net ? (
              <Armed onClick={leave} className={`${font} border border-red-300/40 px-8 py-3 text-sm text-red-200/80`}>
                LEAVE ROOM
              </Armed>
            ) : (
              <Link href="/" className={`${font} border border-cyan-100/30 px-8 py-3 text-sm text-cyan-100/70`}>
                ALL GAMES
              </Link>
            )}
          </div>
        </Panel>
      )}
    </div>
  );
}

/* --------------------------------- HUD --------------------------------- */

/** segmented bar with a soft glow — reads like instrument panel, not a div */
function SegBar({ value, color, segs = 20, w = "w-56", pulse = false }: { value: number; color: string; segs?: number; w?: string; pulse?: boolean }) {
  const on = Math.round(Math.max(0, Math.min(1, value)) * segs);
  return (
    <div className={`flex ${w} gap-[2px] ${pulse ? "animate-pulse" : ""}`}>
      {Array.from({ length: segs }, (_, i) => (
        <div
          key={i}
          className="h-2.5 flex-1 -skew-x-[20deg]"
          style={
            i < on
              ? { background: color, boxShadow: `0 0 6px ${color}` }
              : { background: "rgba(255,255,255,0.08)" }
          }
        />
      ))}
    </div>
  );
}

function Hud({ hud }: { hud: TDHud }) {
  const coreColor = hud.core > 0.5 ? "#40e0ff" : hud.core > 0.25 ? "#f0c040" : "#ff4040";
  const phase =
    hud.phase === "ready"
      ? "PREPARE · [N] OR THE TERMINAL TO START"
      : hud.phase === "build"
        ? `NEXT WAVE IN ${hud.buildTimer}s · [N] NOW`
        : hud.phase === "wave"
          ? `${hud.enemiesLeft} MACHINES LEFT`
          : "";
  const owned = SHOP_ORDER.filter((k) => hud.inventory[k] > 0);
  const hot = hud.heat > 0.7 || hud.overheated;
  const panel = "border border-cyan-200/15 bg-[#05101a]/60 backdrop-blur-[2px]";
  return (
    <div className={`${font} pointer-events-none absolute inset-0 text-cyan-50`}>
      {/* hit marker: four diagonal ticks, red on a kill */}
      <div id="td-hitmarker" className="absolute left-1/2 top-1/2 h-8 w-8 opacity-0 transition-opacity duration-75 [&[data-kind=kill]_i]:bg-red-400" style={{ transform: "translate(-50%, -50%)" }}>
        {[45, 135, 225, 315].map((r) => (
          <i key={r} className="absolute left-1/2 top-1/2 block h-[2px] w-2.5 origin-left bg-white" style={{ transform: `rotate(${r}deg) translateX(8px)` }} />
        ))}
      </div>

      {/* crosshair: ring + ticks, warms up with blaster heat */}
      <div className="absolute left-1/2 top-1/2 h-7 w-7 -translate-x-1/2 -translate-y-1/2">
        <div className={`absolute inset-0 rounded-full border ${hot ? "border-orange-400/80" : "border-cyan-100/35"}`} />
        {[0, 90, 180, 270].map((r) => (
          <div key={r} className="absolute left-1/2 top-1/2 h-px w-2 origin-left" style={{ transform: `rotate(${r}deg) translateX(9px)`, background: hot ? "#fb923c" : "rgba(207,250,254,0.85)" }} />
        ))}
        <div className="absolute left-1/2 top-1/2 h-[3px] w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-cyan-50" />
      </div>

      {/* wave */}
      <div className={`absolute left-5 top-4 px-4 py-2.5 ${panel}`}>
        <div className="flex items-baseline gap-2">
          <span className="text-[10px] text-cyan-200/60">WAVE</span>
          <span className="text-3xl font-bold leading-none" style={{ textShadow: "0 0 14px rgba(64,224,255,0.5)" }}>
            {String(Math.max(1, hud.wave)).padStart(2, "0")}
          </span>
          <span className="text-sm text-cyan-200/50">/{hud.totalWaves}</span>
        </div>
        <div className={`mt-1.5 text-[10px] ${hud.phase === "wave" ? "text-red-300" : "text-amber-200/80"}`}>{phase}</div>
        {hud.nextWave && <div className="mt-1 max-w-[22rem] text-[10px] text-red-200/75">NEXT: {hud.nextWave}</div>}
      </div>

      {/* reactor */}
      <div className={`absolute left-1/2 top-4 flex -translate-x-1/2 flex-col items-center gap-1.5 px-5 py-2.5 ${panel}`}>
        <div className="flex w-80 justify-between text-[10px]">
          <span className="text-cyan-200/70">REACTOR CORE</span>
          <span style={{ color: coreColor }}>{Math.round(hud.core * 100)}%</span>
        </div>
        <SegBar value={hud.core} color={coreColor} segs={30} w="w-80" pulse={hud.core < 0.25} />
        {hud.boss !== null && (
          <>
            <div className="mt-2 flex w-96 justify-between text-[10px] text-red-300">
              <span>TITAN</span>
              <span>{Math.round(hud.boss * 100)}%</span>
            </div>
            <SegBar value={hud.boss} color="#ff4040" segs={40} w="w-96" />
          </>
        )}
      </div>

      {/* scrap */}
      <div className={`absolute right-5 top-4 px-4 py-2 text-right ${panel}`}>
        <div className="flex items-baseline justify-end gap-2">
          <span className="text-amber-300/70">◆</span>
          <span className="text-2xl font-bold text-amber-300" style={{ textShadow: "0 0 12px rgba(252,211,77,0.45)" }}>{hud.scrap}</span>
        </div>
        <div className="text-[9px] text-amber-200/55">SCRAP</div>
        {hud.net && <div className="mt-1 text-[9px] text-cyan-200/55">{hud.net}</div>}
      </div>

      {/* vitals */}
      <div className={`absolute bottom-5 left-5 flex flex-col gap-2.5 px-4 py-3 text-[10px] ${panel}`}>
        <div className="flex items-center gap-3">
          <span className="w-9 text-cyan-200/60">HP</span>
          <SegBar value={hud.hp} color={hud.hp < 0.35 ? "#ff5050" : "#60e080"} segs={16} w="w-44" pulse={hud.hp < 0.25} />
        </div>
        <div className="flex items-center gap-3">
          <span className="w-9 text-cyan-200/60">HEAT</span>
          <SegBar value={hud.heat} color={hud.overheated ? "#ff5050" : "#f0a040"} segs={16} w="w-44" pulse={hud.overheated} />
        </div>
        {hud.overheated && <div className="text-red-300">OVERHEATED — LET IT COOL</div>}
      </div>

      {hud.team && hud.team.length > 1 && <Scoreboard team={hud.team} />}

      {/* tool */}
      <div className={`absolute bottom-5 right-5 px-4 py-2.5 text-right text-[10px] ${panel}`}>
        <div className="text-sm text-cyan-50">
          {hud.carrying
            ? `MOVING · ${STRUCTURES[hud.carrying].name}`
            : hud.mode === "weapon"
              ? hud.holstered.right ? "BLASTER HOLSTERED · [H]" : "BLASTER"
              : `BUILD · ${STRUCTURES[hud.mode].name}`}
        </div>
        <div className="mt-1 text-cyan-100/50">
          {owned.length ? owned.map((k) => `${STRUCTURES[k].name} ×${hud.inventory[k]}`).join(" · ") : "BAG EMPTY"} · [Q] CYCLE
        </div>
      </div>

      {hud.prompt && (
        <div className="absolute bottom-[17%] left-1/2 -translate-x-1/2 rounded-full border border-amber-200/40 bg-black/55 px-5 py-1.5 text-[12px] text-amber-100">
          {hud.prompt}
        </div>
      )}

      {!hud.alive && (
        <div className="absolute inset-0 flex items-center justify-center bg-red-950/40">
          <div className="text-center">
            <div className="text-3xl text-red-200">SYSTEM DOWN</div>
            <div className="mt-2 text-sm text-red-200/70">REBOOTING IN {hud.respawn}</div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------ online UI ------------------------------ */

const field = `${font} w-full border border-cyan-100/25 bg-black/50 px-4 py-2.5 text-center text-sm text-cyan-50 outline-none placeholder:text-cyan-100/25 focus:border-cyan-200/70`;

function OnlinePanel(p: {
  name: string;
  setName: (v: string) => void;
  code: string;
  setCode: (v: string) => void;
  busy: boolean;
  error: string | null;
  onHost: () => void;
  onJoin: () => void;
  onBack: () => void;
}) {
  return (
    <div className="flex w-full max-w-sm flex-col items-center">
      <h2 className={`${font} text-3xl font-bold text-cyan-100`}>CO-OP</h2>
      <p className={`${font} mt-3 text-center text-[11px] leading-5 tracking-[0.06em] text-cyan-100/50`}>
        up to 4 defenders. the host&apos;s browser runs the robots — keep that tab open and in front.
      </p>
      <label className={`${font} mt-7 self-start text-[10px] text-cyan-100/45`}>YOUR NAME</label>
      <input className={`${field} mt-1.5`} value={p.name} maxLength={14} placeholder="DEFENDER" onChange={(e) => p.setName(e.target.value)} />
      <button onClick={p.onHost} disabled={p.busy} className={`${font} mt-6 w-full bg-cyan-200 py-3 text-sm font-bold text-black disabled:opacity-40`}>
        {p.busy ? "CONNECTING…" : "CREATE ROOM"}
      </button>
      <div className={`${font} my-5 text-[10px] text-cyan-100/30`}>— OR —</div>
      <div className="flex w-full gap-2">
        <input
          className={field}
          value={p.code}
          placeholder="CODE"
          autoCapitalize="characters"
          onChange={(e) => p.setCode(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && p.onJoin()}
        />
        <button onClick={p.onJoin} disabled={p.busy || p.code.length !== 5} className={`${font} border border-amber-300/60 px-6 text-sm text-amber-200 disabled:opacity-40`}>
          JOIN
        </button>
      </div>
      {p.error && <p className={`${font} mt-5 text-center text-[11px] text-red-300`}>{p.error}</p>}
      <button onClick={p.onBack} className={`${font} mt-8 border border-cyan-100/25 px-10 py-2 text-[12px] text-cyan-100/60`}>
        BACK
      </button>
    </div>
  );
}

function Lobby({ net, players, onStart, onLeave }: { net: TDNet; players: NetPlayer[]; onStart: () => void; onLeave: () => void }) {
  return (
    <div className="flex w-full max-w-sm flex-col items-center">
      <div className={`${font} text-[11px] text-amber-300/70`}>INVITE CODE</div>
      <div className={`${font} mt-3 select-all text-6xl font-bold text-cyan-50`} style={{ textShadow: "0 0 30px rgba(64,224,255,0.4)" }}>
        {net.code}
      </div>
      <p className={`${font} mt-3 text-center text-[11px] tracking-[0.06em] text-cyan-100/50`}>
        friends open Reactor Siege, press PLAY ONLINE and type the code.
      </p>
      <div className="mt-7 w-full border-y border-cyan-100/10 py-3">
        {players.map((pl) => (
          <div key={pl.id} className={`${font} flex justify-between py-1 text-sm`} style={{ color: `#${pl.color.toString(16).padStart(6, "0")}` }}>
            <span>{pl.name}</span>
            <span className="text-[10px] text-cyan-100/40">
              {pl.id === 0 ? "HOST" : ""}
              {pl.id === net.myId ? " (YOU)" : ""}
            </span>
          </div>
        ))}
      </div>
      <p className={`${font} mt-4 text-center text-[10px] leading-5 tracking-[0.05em] text-cyan-100/40`}>
        robots get tougher with every defender, and the loot grows with them — split evenly, whoever lands the kill.
      </p>
      {net.isHost ? (
        <button onClick={onStart} className={`${font} mt-6 w-full bg-cyan-200 py-3 text-sm font-bold text-black`}>
          START ({players.length}/4)
        </button>
      ) : (
        <div className={`${font} mt-6 text-sm text-cyan-100/60`}>WAITING FOR THE HOST…</div>
      )}
      <button onClick={onLeave} className={`${font} mt-5 border border-red-300/30 px-10 py-2 text-[12px] text-red-200/70`}>
        LEAVE
      </button>
    </div>
  );
}

/**
 * Everyone's scrap, CoD-zombies style: a column of names in their colors,
 * so the team can agree on who buys the next turret.
 */
function Scoreboard({ team }: { team: TeamEntry[] }) {
  return (
    <div className="absolute bottom-24 right-5 flex flex-col items-end gap-1">
      {team.map((t) => (
        <div
          key={t.id}
          className={`flex items-baseline gap-3 border-r-2 bg-black/45 py-1 pl-4 pr-3 ${t.alive ? "" : "opacity-50"}`}
          style={{ borderColor: t.color }}
        >
          {t.carrying && <span className="text-[9px] text-cyan-100/45">{t.carrying}</span>}
          <span className="text-[11px]" style={{ color: t.color }}>
            {t.name}
            {t.you ? " (YOU)" : ""}
            {t.alive ? "" : " — DOWN"}
          </span>
          <span className={`min-w-[3.5rem] text-right font-bold text-amber-300 ${t.you ? "text-base" : "text-sm"}`}>{t.scrap}</span>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------ helpers ------------------------------ */

function Panel({ children, dim = false }: { children: React.ReactNode; dim?: boolean }) {
  return (
    <div
      className={`absolute inset-0 z-10 ${dim ? "bg-[#05070b]/80 backdrop-blur-[2px]" : ""}`}
      style={dim ? undefined : { background: "radial-gradient(ellipse at 50% 45%, rgba(5,7,11,0.82) 0%, rgba(5,7,11,0.55) 55%, rgba(5,7,11,0.25) 100%)" }}
    >
      <div className="absolute inset-0 overflow-y-auto">
        <div className="flex min-h-full flex-col items-center justify-center px-6 py-10">{children}</div>
      </div>
    </div>
  );
}

/** ignores clicks for its first 450ms — eats the tail of a double-click */
function Armed({ children, onClick, className }: { children: React.ReactNode; onClick: () => void; className?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setArmed(true), 450);
    return () => clearTimeout(id);
  }, []);
  return (
    <button onClick={onClick} disabled={!armed} className={`${className} transition hover:brightness-125 disabled:opacity-50`}>
      {children}
    </button>
  );
}

function useVRSupport() {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
    if (!xr) return;
    let alive = true;
    xr.isSessionSupported("immersive-vr").then((v) => alive && setOk(v)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return ok;
}

/** the Meta Quest browser (read after mount, so the prerendered HTML matches) */
function useQuestBrowser() {
  const [q, setQ] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setQ(/OculusBrowser|Quest/i.test(navigator.userAgent)));
    return () => cancelAnimationFrame(id);
  }, []);
  return q;
}

function useTouchOnly() {
  const [t, setT] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() =>
      setT(window.matchMedia("(pointer: coarse)").matches && window.matchMedia("(hover: none)").matches),
    );
    return () => cancelAnimationFrame(id);
  }, []);
  return t;
}
