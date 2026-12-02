"use client";

import { useEffect, useRef } from "react";
import { DefenseEngine, TDCallbacks } from "./engine/DefenseEngine";
import type { NetSession } from "../shared/net";
import type { TDMsg } from "./engine/netsync";

interface Props {
  callbacksRef: React.RefObject<TDCallbacks>;
  onReady: (engine: DefenseEngine) => void;
  net?: NetSession<TDMsg> | null;
}

export default function DefenseCanvas({ callbacksRef, onReady, net }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    let engine: DefenseEngine | null = null;
    // one frame later, so the menu paints before the arena is built
    const raf = requestAnimationFrame(() => {
      engine = new DefenseEngine(container, canvas, {
        onState: (s) => callbacksRef.current?.onState(s),
        onHud: (h) => callbacksRef.current?.onHud(h),
        onToast: (m) => callbacksRef.current?.onToast(m),
        onStats: (s) => callbacksRef.current?.onStats(s),
        onHitMarker: (k) => callbacksRef.current?.onHitMarker?.(k),
        onError: (m) => callbacksRef.current?.onError?.(m),
        onBanner: (t, sub, tone) => callbacksRef.current?.onBanner?.(t, sub, tone),
      }, net ?? null);
      if (process.env.NODE_ENV !== "production") {
        (window as unknown as Record<string, unknown>).__defense = engine;
      }
      onReady(engine);
    });
    return () => {
      cancelAnimationFrame(raf);
      engine?.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one engine per mount (keyed remount per run)
  }, []);

  return (
    <div ref={containerRef} className="absolute inset-0">
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
