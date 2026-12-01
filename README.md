# BACKROOM ESCAPE — browser & VR minigames

Opening the site shows a game picker. Each game has its own URL:

| Route | Game |
| --- | --- |
| `/backrooms` | **Backrooms: Level 0** — first-person horror maze, VR + online co-op |
| `/defense` | **Reactor Siege** — first-person tower defense, desktop + VR + online co-op |

Shared WebXR plumbing (session, controllers, haptics, in-headset HUD)
lives in `app/shared/vr.ts`, and the WebRTC room/invite-code layer in
`app/shared/net.ts` (rooms are per game: a Reactor Siege code never finds a
Backrooms room); each game lives in its own folder
(`app/game/` for Backrooms, `app/defense/` for Reactor Siege).

## Reactor Siege

Ten waves of robots march on a reactor core in the middle of a walled
yard. Kill them for **scrap**, spend it at the **yellow supply terminal**
next to the core, carry what you bought and place it anywhere on the
build grid. Lose the core and it's over; go down yourself and you reboot
at the core 5 seconds later.

| Defense | Cost | What it does |
| --- | --- | --- |
| Barricade | 30 | Blocks a cell. Robots path around it, or break through if that's much shorter |
| Turret | 150 | Auto-cannon, ground + air, 13 m |
| Tesla coil | 200 | Short-range arc that chains through up to 4 robots |
| Shield | 150 | 5.5 m dome; damage to anything inside drains the dome first |

Your own kit is always free: a **blaster** (hitscan, overheats instead of
using ammo) and a **shock baton** (melee with knockback — in VR it hits
when you actually swing your left hand).

Robots: crawlers (fast, go for you), walkers, drones (fly over walls and
shoot the core from range), brutes (wreck structures) and the Titan on
wave 10. Kills pay 3–300 scrap; clearing a wave pays a bonus and gives
25 s of build time (skippable).

| Desktop | VR (Quest) | Action |
| --- | --- | --- |
| WASD / Shift | Left stick (push fully = run) | Move |
| Mouse | Head + right hand | Aim |
| — | Right stick | Snap turn |
| Click | Right trigger | Fire / place / press terminal buttons |
| Right click or F | Swing left hand | Shock baton |
| Q / X | A / B | Cycle build items / back to blaster |
| 1–4 near the terminal | Point + trigger | Buy |
| N | X | Start the next wave now |
| H | Grip with the hand at its hip | Holster / draw (blaster right hip, baton left hip) |
| E, behind it, at the yellow handle | Grip with a **free** hand on the handle | Pick a placed defense up and move it |

Every defense faces away from the core and has a yellow grab handle on its
back (core side), so you can only pick one up from behind — not from the
side the robots are on. A moved defense keeps its damage (moving isn't a
free repair) and you can't switch to anything else until it's set down.
In VR you need a free hand to grab, which is what the holsters are for.

### Threats and toys (VR-first)

| Enemy | What it does |
| --- | --- |
| Gunner | Stops at 11 m and fires slow green bolts at players first, then defenses, then the core. Bolts hit up to your real head height — step aside or duck. |
| Bomber | Red crawler with a charge on its back; sprints at the nearest player or defense and blows up. |
| Drop pods | Fall from the sky onto open ground anywhere, with a red ring that tightens before impact; the landing hurts what's under it and releases robots. |
| Titan (wave 10) | Stomps every 9 s (shockwave) and calls pods onto the nearest player every 18 s. |
| Reaper | Tall skeletal frame with blade hands. Break it and the top half keeps crawling at you. |
| Warden | Riot unit with an orange slab shield: hits from within ±60° of its front deal 35 %. Flank it, or use tesla / grenades / mines, which ignore the shield. |
| Sprocket | Fast one-wheeled thief. Grabs 15 % of the nearest player's scrap (max 60) and runs for a gate; kill it before it escapes to get the scrap back. |
| Colossus (wave 9) | Four-legged siege walker. Lobs missiles at players, then defenses, then the core — an orange ring on the ground marks where each one lands. |

| Defense | |
| --- | --- |
| Sentry | Fast, but only turns ±90° from where it faces (arc painted on the floor). |
| Railgun | Never turns: fires one piercing shot down its line (line painted on the floor). |
| Mine | Robots walk over it; one big blast. |
| Cryo | Slows every robot within 5 m to 45% — pairs with railguns and mines. |

Defenses face the way you point when you place them (away from you,
snapped to 45°); in VR, flick the right stick up/down in build mode to
rotate the preview by 45° steps. Drones also shoot at players within
12 m. In VR, incoming bolts whizz past your head from their direction
and a hit buzzes the controller on the side it came from.

| Gadget (VR) | How |
| --- | --- |
| Grenades | Packs at the terminal. Y arms one in the left hand; hold the left trigger, swing, let go — thrown at your real hand speed. |
| Hand shield | Left hand free + hold grip: blocks gunner bolts and sends them back at the robots. |
| Scatter | Right stick click toggles the blaster to a close-range spread. |
| Repair beam | Blaster holstered: point the right hand at a damaged defense and hold the trigger (costs scrap). |
| Overcharge cells | Sometimes dropped by robots: walk over one for 10 s of faster fire with no heat. |

During the build phase the HUD (and the VR message strip when a wave
ends) shows what the next wave brings.

### Comfort, fit and first run (VR)

A **COMFORT & FIT** screen on the supply terminal's flank (point + trigger),
saved per headset: snap/smooth turning, seated mode (lifts your view 45 cm
so you stand as tall as a standing player — bolts aim at that head),
left-handed (blaster and baton swap hands, holsters swap hips), holster
height and grenade throw power. The first run in the headset walks you
through buying, placing, starting a wave and fighting, one hint at a time
(replayable from the same screen). If frames run long the game sheds
embers and floodlight beams first, then puddles and halos.

### Co-op (up to 4)

**PLAY ONLINE → CREATE ROOM** gives a 5-character code; friends join with
it and the host presses **START**. Desktop and VR players can mix.

- **Personal wallets.** Each survivor buys and carries their own
  defenses. A CoD-zombies-style scoreboard (bottom right, and a line on
  the VR wrist card) shows everyone's scrap, who's down, and what they're
  carrying, so the team can agree on who buys what.
- **Shared loot.** Every kill and wave bonus pays *everyone*, whoever (or
  whichever turret) landed it — no fighting over kills, and the builder
  earns as much as the shooter.
- **Scaling.** Each extra survivor adds 60% robot HP and 60% to the team's
  total loot, split evenly (2 players: each robot has 1.6× HP and each of
  you gets 0.8× the solo reward). Simulated 1/2/4-player games end in
  roughly the same place.
- The host's browser runs the robots, structures, core and wallets, and
  validates every purchase and placement; each client moves itself and
  applies its own blaster/baton hits (no lag on your own shots — fine
  between friends, not cheat-proof). Snapshots go out 15×/s.
- Online, pausing doesn't stop the robots. The host must keep the tab open
  and in front; if the host leaves, the room ends.

### Look

Night yard under a gradient sky with stars and a dead city skyline (lit
windows on the facades), floodlight beams, drifting embers, wet puddles,
painted floor markings and stacks of ribbed shipping containers. The
reactor throws an energy column into the sky. Robots and defenses are
built from bevelled parts with a panel-seam texture, and reflect the sky
through a baked environment map. Everything is still generated in code.

- **Desktop**: bloom, a teal/orange grade and vignette, shadows, muzzle
  flash lights, camera shake.
- **VR**: no post-processing (it can't run per eye in WebXR), no shadows,
  no camera shake; the brightest lights get additive halo sprites instead
  of bloom. Robots are instanced per part, so a full horde is ~90 draw
  calls regardless of how many are alive.

Balance was tuned with headless full-game simulations of
`app/defense/engine/world.ts`. Roughly: with no defenses the core falls
on wave 1; only shooting, wave 4–5; only building, wave 2–5; building and
shooting decently wins with most of the core left. It still needs real
playtesting.

# BACKROOMS — LEVEL 0

A first-person survival horror game that runs entirely in the browser.
Built with **Next.js + Three.js**. Every asset — textures, the monster, the
level, every sound — is **generated procedurally at runtime**. There are no
image or audio files in this project.

![genre](https://img.shields.io/badge/genre-horror-1a1a1a) ![engine](https://img.shields.io/badge/three.js-r184-b8a440)

## The game

You tripped through a wrong corner of reality, and the world healed shut
behind you. Level 0 wears the face of an old apartment block at half past
eleven: cream plaster corridors, varnished timber skirting, polished
terrazzo underfoot, and door after door after door — none of which open.
Someone was here before you — they left pages pinned to the walls.

- **Find all 8 journal pages** pinned to the walls. The other scrawls —
  stick figures, spirals, tallies, red handprints — are from whoever was
  here before you. They are not instructions. Probably.
- **Follow the dying lights.** The fixture nearest every page sputters.
  One page always hangs a short walk from where you wake up.
- **Find the exit door** (look for the green glow) — it only opens once you
  hold every page. The red EXIT signs hanging in the corridors are lying.
- **Drink the almond water.** Four bottles are abandoned somewhere in the
  maze — full stamina, and your heart stops hammering for a while.
- **Avoid the Wanderer.** It roams the halls, kills the lights around it,
  and hunts by sound and sight. If you stare at it, it freezes… for a while.
  If it screams — run.
- Sometimes a dead light far down a corridor arcs back on for a few
  seconds. Whether you walk toward it is up to you.
- Deep in the maze there are pockets where the fluorescents burn the wrong
  color — a sick red, a pale hospital green. Nothing about those places is
  different. Probably.

### Controls

| Key | Action |
| --- | --- |
| WASD | Move |
| Mouse | Look |
| Shift | Sprint (limited stamina, cancels sneak) |
| C | Toggle sneak — silent feet, slower, much harder for it to notice you |
| F | Flashlight |
| E | Interact (pages / door) |
| Esc | Pause |

**On phones/tablets** the game switches to touch controls automatically:
left virtual stick to walk (push it all the way to run), drag the right
side of the screen to look, on-screen TORCH / SNEAK / interact buttons.
Portrait orientation shows a "rotate your device" screen — Level 0 only
exists in landscape. Rendering runs at the device's native resolution
(pixel ratio capped at 2).

Headphones strongly recommended. Each run generates a fresh maze from a new
seed.

### Virtual reality (Meta Quest 2 / 3 / Pro)

Open the game's URL in the **Quest Browser** (it must be served over
HTTPS — the Vercel deployment is). An **ENTER VR** button appears in the
menu whenever the browser reports an immersive-VR headset.

| Controller | Action |
| --- | --- |
| Left stick | Walk where you look — push it all the way to run |
| Right stick | Snap turn 30° |
| Trigger (either) | Interact — point the torch at a page / bottle / door |
| A | Torch on/off |
| X | Sneak toggle |

The torch lives in your right hand; a small status card floats over your
left hand (objective, pages, stamina, room). Room-scale walking collides
with walls (the play space is pushed back instead of letting your head
through). Post-processing doesn't run per-eye in WebXR, so in the headset
fear is carried by exposure, haptics and audio instead of the VHS shader;
the torch casts no shadows and only 6 of the 12 ceiling lights are real
lights, to keep a Quest 2 near its 72 Hz. Dying or escaping ends the
headset session and shows the normal result screen.

### Online co-op (up to 4)

**PLAY ONLINE → CREATE ROOM** gives a 5-character invite code; friends
press **PLAY ONLINE**, type it and **JOIN**. The host presses **START
RUN** and everyone drops into the same maze (works mixed: some in VR,
some on desktop/phone).

- Pages, almond water and the exit door are shared — the team collects
  the 8 pages; each survivor must still walk out through the door.
- One Wanderer for everyone. It hunts the nearest survivor (line of
  sight counts double), and freezes if *anyone* is staring at it. After it
  takes someone it vanishes and reappears elsewhere.
- Online, pausing doesn't stop the world.
- Cheats are disabled online.

How it works: WebRTC peer-to-peer via [PeerJS](https://peerjs.com). The
host's browser is the authoritative server (it runs the Wanderer's AI and
validates every pickup); the free public PeerJS broker is only used to
find each other by code. Consequences worth knowing:

- **The host's tab must stay open and in the foreground** — if the host
  leaves, the room ends for everyone; if their tab is backgrounded the
  Wanderer stalls.
- Some strict networks (corporate / some mobile carriers) block WebRTC;
  PeerJS falls back to its public TURN relay, which is best-effort.
- To use your own broker instead of `0.peerjs.com`, run a
  [`peer`](https://github.com/peers/peerjs-server) server and build with
  `NEXT_PUBLIC_PEER_HOST`, `NEXT_PUBLIC_PEER_PORT`, `NEXT_PUBLIC_PEER_PATH`
  and `NEXT_PUBLIC_PEER_SECURE=0|1`.

### Dev cheats

Type **`redrum`** at any point mid-run to unlock the cheat keys, then:

| Key | Cheat |
| --- | --- |
| G | God mode — it can't take you |
| N | Noclip — walk through walls, 2.4× speed |
| B | Fullbright — floodlight the whole level |
| X | Freeze / release the entity |
| P | Grant all 8 pages instantly |
| T | Teleport to the exit door |

A toast confirms every toggle, and while any cheat is active a green
`CHEATS: …` line stays pinned under the objective so you always know
what's on.

## Tech highlights

- **Residential-block Level 0** — one huge floor "randomly segmented" into
  rooms and one-cell corridors by thin partition walls (recursive division
  with door gaps): cream gotelé plaster, white plaster ceiling, polished
  terrazzo, surface-mounted fluorescent battens running the length of every
  corridor. **Every room is enterable** — wall-aware BFS guarantees full
  connectivity.
- **A thousand flats that never open** — hardwood doors with sunken panels,
  timber architraves, brass levers, letter plates, vents over the lintel
  and taped-up notices, all merged into a handful of draw calls. The
  building's hardware too: fire hose cabinets, locked meter boxes,
  extinguishers on their brackets.
- **Procedural PBR textures** — plaster, terrazzo, ceiling, doors, fittings
  and the entity's skin are painted onto canvases at boot (albedo + normal
  maps derived via Sobel-filtered height fields + roughness maps).
- **Full 3D player character** — articulated body (hips, knees) visible
  when you look down, plus a first-person fist gripping a black torch:
  four articulated fingers (proximal/middle/distal segments with knuckle
  joints) wrapped around the barrel, thumb on the switch, jacket cuff at
  the wrist. The spotlight beams out of the torch lens.
- **Articulated 3D entity** — two-segment limbs with knees and elbows,
  skeletal hands with four too-long fingers that splay when it lunges, a
  gaunt lathe-modeled skull, sunken ribs, and procedural gait/twitch
  animation. A* pathfinding (wall-edge aware) with a
  roam / stalk / chase / search state machine, freeze-when-observed
  behavior, and a "horror director" that quietly relocates it near you if
  things stay calm too long.
- **Dynamic light orchestration** — hundreds of emissive fixtures (single
  InstancedMesh with HDR instance colors) backed by a pool of 12 real point
  lights assigned to the nearest fixtures each frame. The entity suppresses
  lights around itself.
- **100% synthesized audio** — WebAudio graph: fluorescent hum, room tone,
  dissonant fear drone, heartbeat scheduler, footsteps, whispers, the
  chase screech, and a procedural convolution reverb.
- **Post-processing** — bloom, FXAA, plus a custom "fear shader": film
  grain, heartbeat-synced vignette, chromatic aberration and VHS tearing
  that all scale with a composite fear level.
- **Hardened input** — the game stays in the browser tab (no forced
  fullscreen); the pointer lock keeps the cursor captured while playing.
  Relocks respect Chromium's ~1.3s cooldown, a watchdog pauses the game
  within half a second if the lock silently dies (so a free cursor can
  never wander onto the close button unnoticed), a grace window swallows
  the garbage mouse deltas Chromium fires as the lock engages, spike
  deltas are dropped, overlay buttons ignore the second half of accidental
  double-clicks, and the frame loop is allocation-free (no GC stutter).
  Sneak lives on C, not Ctrl — players hold their sneak key out of habit,
  and a held Ctrl turns W into Ctrl+W, which closes the tab and cannot be
  blocked by JS. Pressing Ctrl in-game shows a one-time "sneak is on C"
  toast. OS key repeats are filtered so held keys can't strobe toggles
  (the old cause of phantom footsteps while sneaking).
- **Mobile support** — touch joystick + look pad + on-screen buttons,
  landscape enforcement, native-resolution rendering, no pointer lock.
  Tapping ENTER requests fullscreen + landscape orientation lock (Android;
  iPhone Safari has no Fullscreen API — add to home screen instead, the
  web manifest declares `display: fullscreen`). Desktop stays in-tab.
  Favicon/app icons are procedurally drawn by `scripts/genicon.mjs`
  (multi-size .ico + PNG + apple-touch-icon + manifest icons)
  required.

## Run it

```bash
pnpm install
pnpm dev      # http://localhost:3000
```

## Dev smoke tests

Headless Edge scripts (require a local Edge install):

```bash
node scripts/smoke.mjs     # boot + walk + screenshots
node scripts/inspect.mjs   # staged scenes: corridor, entity, page, door, body
node scripts/flow.mjs      # page pickup -> death -> retry
node scripts/diag.mjs      # bright-lit geometry/model diagnostics
node scripts/cheats.mjs    # redrum unlock + every cheat toggle
node scripts/mobile.mjs    # emulated phone: rotate prompt + touch controls
node scripts/entity-closeup.mjs  # entity frozen dead ahead + turntable + face close-up (model review)
```

Screenshots land in `scripts/shots/`.

## Portal build (CrazyGames etc.)

```bash
node scripts/packcg.mjs    # -> backrooms-crazygames.zip (index.html at root)
node scripts/cgtest.mjs    # proves the zip boots when served from a subfolder
```

`CG_EXPORT=1` switches the build to a fully static export with relative
asset paths, so the bundle runs from any CDN subfolder. The Vercel
deployment is unaffected.
