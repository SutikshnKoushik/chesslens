import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, ".test-build");
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
const testFiles = (await readdir(join(root, "tests")))
  .filter((file) => file.endsWith(".test.mjs"))
  .map((file) => join(root, "tests", file));

await rm(output, { recursive: true, force: true });
try {
  const compile = spawnSync(process.execPath, [
    tsc,
    "app/lib/game-review.ts",
    "app/lib/coach-lessons.ts",
    "app/lib/coach.ts",
    "app/lib/stockfish.ts",
    "app/lib/review-controls.ts",
    "app/lib/review-narration.ts",
    "app/lib/review-speech.ts",
    "app/lib/workspace-tabs.ts",
    "app/lib/analysis-profiles.ts",
    "app/lib/training-data.ts",
    "--target", "ES2022",
    "--module", "commonjs",
    "--moduleResolution", "node",
    "--lib", "ES2022,DOM",
    "--esModuleInterop",
    "--skipLibCheck",
    "--outDir", output,
  ], { cwd: root, stdio: "inherit" });
  if (compile.status !== 0) process.exitCode = compile.status ?? 1;
  else {
    const tests = spawnSync(process.execPath, ["--test", ...testFiles], { cwd: root, stdio: "inherit" });
    process.exitCode = tests.status ?? 1;
  }
} finally {
  await rm(output, { recursive: true, force: true });
}
