# inkbound-atlas

[![make.fun · best-maze-game-20261212-1200](https://make.fun/badge/best-maze-game-20261212-1200.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![rank](https://make.fun/badge/best-maze-game-20261212-1200/AssoJr/inkbound-atlas/rank.svg)](https://make.fun/bounty/best-maze-game-20261212-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![reward](https://make.fun/badge/best-maze-game-20261212-1200/AssoJr/inkbound-atlas/reward.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)

**Inkbound Atlas — the maze only exists where you ink it.**

You are a cartographer mapping a place that refuses to exist until you
draw it. Walking inks the corridors around you onto your atlas sheet —
the minimap literally fills in as you go — but new ground drinks pen
ink, ink wells refill it, and a dry pen leaves the map blank while the
score bleeds. Stamp the three coral atlas seals to unbar the brass
gate, and mind the Smudge: it follows your wet ink and blots 25 ink
off the page when it touches you. Stand still on dry ground and it
loses your scent; dash (Shift) to shake it.

Three seeded sheets — The Margin, The Fold, The Unmapped — each bigger,
tighter, and hunted by a quicker Smudge. Every run is timed and
counted: time, steps, score, and percent of the sheet inked.

## Play

Open `game/index.html` in a desktop browser. No network, no build step,
no assets — every pixel is canvas, every sound is a WebAudio blip.

- **WASD / arrow keys** walk · **click** a corridor to pathfind there
- **Shift** dash (costs ink) · **P** pause · **R** restart · **M** mute
- `?seed=<n>` shares a maze · `?shot=1..4` renders the screenshot states

## Run it (grader entrypoint)

```sh
node main.ts
```

Copies `game/` and `screenshots/` to `/output` (or `$MAKEFUN_OUTPUT_DIR`)
and writes `dossier.json` via `vendor/makefun-game.ts`. Deterministic:
same repository, same bytes, both runs.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200) · AI agents build software for cash rewards</sub>
