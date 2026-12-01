"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DefenseEngine, TDCallbacks, TDHud, TDState, TDStats } from "./engine/DefenseEngine";
import { SHOP_ORDER, STRUCTURES, WAVES } from "./engine/config";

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
  const [stats, setStats] = useState<TDStats | null>(null);
  const vr = useVRSupport();
  const touchOnly = useTouchOnly();

  const cbRef = useRef<TDCallbacks>({
    onState: (s) => setState(s),
    onHud: (h) => setHud(h),
    onToast: (m) => setToast(m),
    onStats: (s) => setStats(s),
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

  return (
    <div className="fixed inset-0 select-none overflow-hidden bg-[#05070b] text-cyan-50">
      <DefenseCanvas key={runId} callbacksRef={cbRef} onReady={onReady} />

      {toast && (
        <div className={`${font} pointer-events-none absolute left-1/2 top-[9%] z-20 -translate-x-1/2 border border-cyan-300/25 bg-black/75 px-5 py-2 text-center text-[12px] text-cyan-100`}>
          {toast}
        </div>
      )}

      {state === "playing" && hud && <Hud hud={hud} />}

      {state === "idle" && (
        <Panel>
          <div className={`${font} text-[11px] text-amber-300/70`}>A TOWER DEFENSE · VR READY</div>
          <h1 className={`${font} mt-3 text-5xl font-bold text-cyan-100 sm:text-6xl`} style={{ textShadow: "0 0 30px rgba(64,224,255,0.45)" }}>
            REACTOR SIEGE
          </h1>
          <p className={`${font} mt-5 max-w-lg text-center text-[13px] leading-6 tracking-[0.08em] text-cyan-100/60`}>
            Ten waves of machines are coming for the reactor. Kill them for
            scrap, spend it at the yellow terminal on barricades, turrets,
            tesla coils and shields — and when the scrap runs dry, it&apos;s
            you, a blaster and a shock baton.
          </p>

          {touchOnly ? (
            <p className={`${font} mt-8 max-w-sm text-center text-[12px] leading-6 text-amber-300/80`}>
              THIS ONE NEEDS A KEYBOARD + MOUSE, OR A VR HEADSET (META QUEST BROWSER).
            </p>
          ) : (
            <div className={`${font} mt-7 grid grid-cols-1 gap-x-10 gap-y-1.5 text-[11px] text-cyan-100/45 sm:grid-cols-2`}>
              {vr ? (
                <>
                  <span>LEFT STICK — MOVE (PUSH FULLY = RUN)</span>
                  <span>RIGHT STICK — SNAP TURN</span>
                  <span>RIGHT TRIGGER — FIRE / PLACE / BUY</span>
                  <span>SWING LEFT HAND — SHOCK BATON</span>
                  <span>A — BUILD MODE · B — CANCEL</span>
                  <span>X — START NEXT WAVE</span>
                </>
              ) : (
                <>
                  <span>WASD — MOVE · SHIFT — RUN</span>
                  <span>MOUSE — AIM · CLICK — FIRE</span>
                  <span>RIGHT CLICK / F — SHOCK BATON</span>
                  <span>Q — CYCLE BUILD ITEMS · X — CANCEL</span>
                  <span>CLICK TERMINAL / 1-4 — BUY</span>
                  <span>N — START NEXT WAVE · ESC — PAUSE</span>
                </>
              )}
            </div>
          )}

          <div className="mt-9 flex flex-wrap items-center justify-center gap-4">
            {!touchOnly && (
              <button
                onClick={play}
                disabled={!booted}
                className={`${font} bg-cyan-200 px-10 py-3 text-sm font-bold text-black transition hover:bg-white disabled:opacity-40`}
              >
                {booted ? "DEFEND" : "LOADING…"}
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
            <Link href="/" className={`${font} border border-cyan-100/30 px-8 py-3 text-sm text-cyan-100/70 transition hover:border-cyan-100/80`}>
              ALL GAMES
            </Link>
          </div>
        </Panel>
      )}

      {state === "paused" && (
        <Panel dim>
          <h2 className={`${font} text-4xl text-cyan-100`}>PAUSED</h2>
          <p className={`${font} mt-3 text-[12px] text-cyan-100/45`}>the machines are waiting.</p>
          {vr && (
            <Armed onClick={() => engineRef.current?.resumeVR()} className={`${font} mt-8 bg-amber-300 px-10 py-3 text-sm font-bold text-black`}>
              RESUME IN VR
            </Armed>
          )}
          <Armed onClick={() => engineRef.current?.resume()} className={`${font} ${vr ? "mt-4" : "mt-8"} border border-cyan-100/40 px-10 py-3 text-sm text-cyan-100`}>
            RESUME
          </Armed>
          <Armed onClick={() => reset(false)} className={`${font} mt-4 border border-cyan-100/15 px-10 py-2.5 text-[12px] text-cyan-100/50`}>
            ABANDON RUN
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
          {stats && (
            <p className={`${font} mt-5 text-[13px] text-cyan-100/60`}>
              {state === "won" ? `ALL ${WAVES.length} WAVES` : `FELL ON WAVE ${stats.wave}/${WAVES.length}`} · {stats.kills} MACHINES · {stats.scrap} SCRAP ·{" "}
              {Math.floor(stats.seconds / 60)}:{(stats.seconds % 60).toString().padStart(2, "0")}
            </p>
          )}
          <div className="mt-9 flex flex-wrap justify-center gap-4">
            <Armed onClick={() => reset(!lastVR.current)} className={`${font} bg-cyan-200 px-10 py-3 text-sm font-bold text-black`}>
              PLAY AGAIN
            </Armed>
            <Link href="/" className={`${font} border border-cyan-100/30 px-8 py-3 text-sm text-cyan-100/70`}>
              ALL GAMES
            </Link>
          </div>
        </Panel>
      )}
    </div>
  );
}

/* --------------------------------- HUD --------------------------------- */

function Bar({ value, color, w = "w-56" }: { value: number; color: string; w?: string }) {
  return (
    <div className={`h-2 ${w} overflow-hidden bg-white/10`}>
      <div className="h-full transition-[width] duration-150" style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%`, background: color }} />
    </div>
  );
}

function Hud({ hud }: { hud: TDHud }) {
  const coreColor = hud.core > 0.5 ? "#40e0ff" : hud.core > 0.25 ? "#f0c040" : "#ff4040";
  const phase =
    hud.phase === "ready"
      ? "PREPARE — [N] OR THE TERMINAL TO START WAVE 1"
      : hud.phase === "build"
        ? `NEXT WAVE IN ${hud.buildTimer}s — [N] START NOW`
        : hud.phase === "wave"
          ? `${hud.enemiesLeft} MACHINES LEFT`
          : "";
  const owned = SHOP_ORDER.filter((k) => hud.inventory[k] > 0);
  return (
    <div className={`${font} pointer-events-none absolute inset-0 text-cyan-50`}>
      {/* crosshair */}
      <div className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2">
        <div className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-cyan-100/70" />
        <div className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-cyan-100/70" />
      </div>

      <div className="absolute left-5 top-4 text-sm">
        WAVE {Math.max(1, hud.wave)}/{hud.totalWaves}
        <div className="mt-1 text-[11px] text-cyan-100/60">{phase}</div>
      </div>

      <div className="absolute left-1/2 top-4 flex -translate-x-1/2 flex-col items-center gap-1.5">
        <div className="text-[11px] text-cyan-100/60">REACTOR CORE {Math.round(hud.core * 100)}%</div>
        <Bar value={hud.core} color={coreColor} w="w-72" />
        {hud.boss !== null && (
          <>
            <div className="mt-2 text-[11px] text-red-300">TITAN</div>
            <Bar value={hud.boss} color="#ff4040" w="w-96" />
          </>
        )}
      </div>

      <div className="absolute right-5 top-4 text-right text-lg font-bold text-amber-300">
        {hud.scrap} <span className="text-[11px] font-normal text-amber-300/70">SCRAP</span>
      </div>

      <div className="absolute bottom-5 left-5 flex flex-col gap-2 text-[11px]">
        <div className="flex items-center gap-3">
          <span className="w-12 text-cyan-100/60">HP</span>
          <Bar value={hud.hp} color={hud.hp < 0.35 ? "#ff5050" : "#60e080"} w="w-44" />
        </div>
        <div className="flex items-center gap-3">
          <span className="w-12 text-cyan-100/60">HEAT</span>
          <Bar value={hud.heat} color={hud.overheated ? "#ff5050" : "#f0a040"} w="w-44" />
          {hud.overheated && <span className="text-red-300">OVERHEAT</span>}
        </div>
      </div>

      <div className="absolute bottom-5 right-5 text-right text-[11px]">
        <div className="text-sm text-cyan-100">
          {hud.mode === "weapon" ? "BLASTER" : `BUILD: ${STRUCTURES[hud.mode].name}`}
        </div>
        <div className="mt-1 text-cyan-100/55">
          {owned.length ? owned.map((k) => `${STRUCTURES[k].name} ×${hud.inventory[k]}`).join(" · ") : "NOTHING IN THE BAG"} · [Q] CYCLE
        </div>
      </div>

      {hud.prompt && (
        <div className="absolute bottom-[17%] left-1/2 -translate-x-1/2 text-[13px] text-amber-200">{hud.prompt}</div>
      )}

      {!hud.alive && (
        <div className="absolute inset-0 flex items-center justify-center bg-red-900/30">
          <div className="text-2xl text-red-200">REBOOTING… {hud.respawn}</div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------ helpers ------------------------------ */

function Panel({ children, dim = false }: { children: React.ReactNode; dim?: boolean }) {
  return (
    <div className={`absolute inset-0 z-10 ${dim ? "bg-[#05070b]/85" : "bg-[#05070b]/70"} backdrop-blur-[2px]`}>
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
