// Inkbound Atlas — entrypoint for make.fun's "Make the best maze game".
//
// The game itself is static files under game/ (open game/index.html in
// a desktop browser; no network, no build step). This program is what
// the grader runs: it copies game/ and screenshots/ into the output
// directory (default /output, or $MAKEFUN_OUTPUT_DIR locally) and
// writes dossier.json exactly as vendor/makefun-game.ts buildDossier
// produces it, with the gate's caps.
//
// Deterministic: the same repository writes the same bytes on both
// runs — nothing here reads the clock, the network, or randomness.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier } from "./vendor/makefun-game.ts";

const root = dirname(fileURLToPath(import.meta.url));
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

mkdirSync(outputDir, { recursive: true });
cpSync(join(root, "game"), join(outputDir, "game"), { recursive: true });
cpSync(join(root, "screenshots"), join(outputDir, "screenshots"), {
  recursive: true,
});

const dossier = buildDossier(outputDir, {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
});
writeFileSync(join(outputDir, "dossier.json"), dossier);

console.log(
  `inkbound-atlas: game/ + screenshots/ copied, dossier.json ${dossier.length} bytes`,
);
