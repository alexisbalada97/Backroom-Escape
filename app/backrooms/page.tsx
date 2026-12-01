import type { Metadata } from "next";
import GameShell from "../game/GameShell";

export const metadata: Metadata = {
  title: "Backrooms: Level 0 — Free Browser Horror Game",
  alternates: { canonical: "/backrooms" },
  openGraph: { url: "/backrooms" },
};

export default function BackroomsPage() {
  return <GameShell />;
}
