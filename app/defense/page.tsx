import type { Metadata } from "next";
import DefenseShell from "./DefenseShell";

export const metadata: Metadata = {
  title: "Reactor Siege — VR Tower Defense in the Browser",
  description:
    "Defend the reactor core from waves of robots. Buy turrets, tesla coils, shields and barricades, and fight with a blaster and a shock baton. Plays on desktop and on Meta Quest in VR.",
  alternates: { canonical: "/defense" },
  openGraph: {
    url: "/defense",
    title: "Reactor Siege — VR Tower Defense",
    description: "Ten waves of robots. One reactor. Build, shoot, swing.",
  },
};

export default function DefensePage() {
  return <DefenseShell />;
}
