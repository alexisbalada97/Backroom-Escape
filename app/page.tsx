import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Backroom Escape — Browser & VR Minigames",
  description:
    "Free minigames that run in your browser and in VR on Meta Quest: Backrooms Level 0, a first-person horror maze with online co-op, and Reactor Siege, a tower defense against waves of robots.",
  alternates: { canonical: "/" },
};

interface Game {
  href: string;
  title: string;
  kicker: string;
  blurb: string;
  tags: string[];
  /** card art: pure CSS, like the rest of the repo there are no image files */
  art: React.ReactNode;
  accent: string;
}

const GAMES: Game[] = [
  {
    href: "/backrooms",
    title: "BACKROOMS",
    kicker: "LEVEL 0 · HORROR",
    blurb: "Four storeys of a building that never ends. Find the 8 pages, find the door, don't let it hear you walk.",
    tags: ["VR", "ONLINE CO-OP 4", "MOBILE"],
    accent: "#e8d9a8",
    art: (
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_30%,#6b5d34_0%,#2a2414_45%,#0b0905_100%)]">
        {/* corridor in one-point perspective */}
        <div className="absolute left-1/2 top-[22%] h-[46%] w-[28%] -translate-x-1/2 border border-[#c9b77a]/30 bg-[#c9b77a]/10" />
        <div className="absolute left-1/2 top-[30%] h-[30%] w-[14%] -translate-x-1/2 bg-black/70" />
        <div className="absolute left-[18%] top-[14%] h-[3px] w-[64%] bg-[#fff6d0]/70 shadow-[0_0_24px_6px_rgba(255,240,190,0.35)]" />
        <div className="absolute bottom-[20%] left-1/2 h-10 w-3 -translate-x-1/2 bg-black/90 [clip-path:polygon(30%_0,70%_0,100%_100%,0_100%)]" />
      </div>
    ),
  },
  {
    href: "/defense",
    title: "REACTOR SIEGE",
    kicker: "TOWER DEFENSE · ACTION",
    blurb: "Ten waves of machines want the core. Spend scrap on turrets, tesla coils, shields and barricades — or fight them yourself.",
    tags: ["VR", "DESKTOP"],
    accent: "#7fe8ff",
    art: (
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_60%,#0f3a4a_0%,#081820_50%,#04070a_100%)]">
        <div className="absolute bottom-[18%] left-1/2 h-[46%] w-5 -translate-x-1/2 bg-[#2f3b44]" />
        <div className="absolute left-1/2 top-[22%] h-14 w-14 -translate-x-1/2 rounded-full bg-[#40e0ff] shadow-[0_0_50px_18px_rgba(64,224,255,0.5)]" />
        <div className="absolute left-1/2 top-[18%] -ml-12 h-24 w-24 rounded-full border-2 border-[#9aa4ad]/60 [transform:rotateX(70deg)]" />
        {[18, 30, 70, 82].map((x) => (
          <div key={x} className="absolute bottom-[16%] h-6 w-3 bg-[#8c9299]" style={{ left: `${x}%` }}>
            <div className="mx-auto mt-1 h-[3px] w-2 bg-red-500 shadow-[0_0_6px_2px_rgba(255,40,30,0.7)]" />
          </div>
        ))}
        <div className="absolute bottom-0 h-[16%] w-full bg-[#1c1f22]" />
      </div>
    ),
  },
];

export default function Launcher() {
  return (
    <main className="fixed inset-0 overflow-y-auto bg-[#060606] text-zinc-200">
      <div className="mx-auto flex min-h-full max-w-5xl flex-col items-center justify-center px-4 py-12">
        <div className="font-mono text-[11px] tracking-[0.5em] text-zinc-500">PICK A GAME</div>
        <h1 className="mt-3 text-center font-mono text-3xl tracking-[0.25em] text-zinc-100 sm:text-4xl">
          BACKROOM ESCAPE
        </h1>
        <p className="mt-3 max-w-md text-center font-mono text-[12px] leading-6 tracking-[0.08em] text-zinc-500">
          browser minigames · open this page in the Meta Quest browser to play in VR
        </p>

        <div className="mt-10 grid w-full gap-6 sm:grid-cols-2">
          {GAMES.map((g) => (
            <Link
              key={g.href}
              href={g.href}
              className="group relative overflow-hidden border border-white/10 bg-black transition hover:border-white/40 focus-visible:border-white/60 focus-visible:outline-none"
            >
              <div className="relative aspect-[16/10] overflow-hidden">
                <div className="absolute inset-0 transition duration-500 group-hover:scale-105">{g.art}</div>
                <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black to-transparent" />
              </div>
              <div className="relative -mt-14 px-5 pb-5">
                <div className="font-mono text-[10px] tracking-[0.4em]" style={{ color: g.accent, opacity: 0.75 }}>
                  {g.kicker}
                </div>
                <div className="mt-1 font-mono text-2xl font-bold tracking-[0.2em]" style={{ color: g.accent }}>
                  {g.title}
                </div>
                <p className="mt-3 font-mono text-[12px] leading-5 tracking-[0.04em] text-zinc-400">{g.blurb}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {g.tags.map((t) => (
                    <span key={t} className="border border-white/15 px-2 py-0.5 font-mono text-[10px] tracking-[0.2em] text-zinc-400">
                      {t}
                    </span>
                  ))}
                </div>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </main>
  );
}
