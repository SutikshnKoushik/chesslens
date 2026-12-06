import { copyFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const project = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
if (project.dependencies?.stockfish !== "19.0.1") {
  throw new Error(`Expected stockfish@19.0.1, found ${project.dependencies?.stockfish ?? "no dependency"}.`);
}
const source = join(root, "node_modules", "stockfish", "bin");
const destination = join(root, "public", "engine");
const files = [
  "stockfish-19-lite-single.js",
  "stockfish-19-lite-single.wasm",
  "stockfish-19-single.js",
  "stockfish-19-single.wasm",
];

await mkdir(destination, { recursive: true });
await Promise.all(files.map((file) => copyFile(join(source, file), join(destination, file))));
await copyFile(join(root, "node_modules", "stockfish", "Copying.txt"), join(destination, "Stockfish-COPYING.txt"));
console.log(`Copied version-pinned Stockfish 19 Lite Single and Full Single assets to public/engine.`);
