import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Chess } from "chess.js";
import {
  calculateCentipawnLoss,
  classifyCentipawnLoss,
  classifyMateTransition,
  createReviewReport,
  createPositionSequence,
  replayToPly,
  toMoverPerspective,
} from "../.test-build/game-review.js";
import { StockfishUciAdapter, normalizeUciEvaluation } from "../.test-build/stockfish.js";

afterEach(() => {
  delete globalThis.Worker;
  delete globalThis.window;
});

test("normalizes UCI scores to White's perspective for either side to move", () => {
  assert.deepEqual(normalizeUciEvaluation("cp", 42, "w"), { kind: "cp", value: 42 });
  assert.deepEqual(normalizeUciEvaluation("cp", 42, "b"), { kind: "cp", value: -42 });
  assert.deepEqual(toMoverPerspective({ kind: "cp", value: 42 }, "b"), { kind: "cp", value: -42 });
});

test("calculates centipawn loss from the mover's perspective for White and Black", () => {
  assert.equal(calculateCentipawnLoss({ kind: "cp", value: 100 }, { kind: "cp", value: 30 }, "w"), 70);
  assert.equal(calculateCentipawnLoss({ kind: "cp", value: 30 }, { kind: "cp", value: 100 }, "b"), 70);
  assert.equal(calculateCentipawnLoss({ kind: "cp", value: 30 }, { kind: "cp", value: 100 }, "w"), 0);
});

test("classifies with supplied thresholds and never converts mate scores into centipawns", () => {
  assert.equal(classifyCentipawnLoss(75, { best: 5, good: 25, inaccuracy: 50, mistake: 100 }), "Mistake");
  assert.equal(calculateCentipawnLoss({ kind: "mate", value: 3 }, { kind: "cp", value: 900 }, "w"), null);
  assert.equal(classifyMateTransition({ kind: "mate", value: 3 }, { kind: "cp", value: 900 }, "w")?.classification, "Blunder");
  assert.equal(classifyMateTransition({ kind: "cp", value: 10 }, { kind: "mate", value: -2 }, "w")?.classification, "Blunder");
});

test("builds all game positions and restores selected plies for history navigation", () => {
  const game = new Chess();
  game.move("e4");
  game.move("e5");
  game.move("Nf3");
  const history = game.history({ verbose: true });
  const positions = createPositionSequence(history, new Chess().fen());
  assert.equal(positions.length, history.length + 1);
  const afterBlack = replayToPly(history, 2);
  assert.equal(afterBlack.fen(), positions[2]);
  assert.equal(afterBlack.history().join(" "), "e4 e5");
  assert.equal(afterBlack.undo()?.san, "e5");
  assert.equal(replayToPly(history, 0).fen(), positions[0]);
});

test("creates a complete count report from position scores and the engine principal variations", () => {
  const game = new Chess();
  game.move("e4");
  game.move("e5");
  const history = game.history({ verbose: true });
  const report = createReviewReport({
    sourcePgn: game.pgn(),
    initialFen: new Chess().fen(),
    history,
    depth: 8,
    analyses: [
      { evaluation: { kind: "cp", value: 20 }, bestMove: "e2e4", bestMoveSan: "e4", variation: ["e4", "e5"] },
      { evaluation: { kind: "cp", value: 10 }, bestMove: "e7e5", bestMoveSan: "e5", variation: ["e5", "Nf3"] },
      { evaluation: { kind: "cp", value: 5 }, bestMove: null, bestMoveSan: null, variation: [] },
    ],
  });
  assert.equal(report.moves.length, 2);
  assert.equal(report.counts.Best, 2);
  assert.equal(report.moves[0].centipawnLoss, 10);
  assert.equal(report.moves[0].bestMoveSan, "e4");
  assert.equal(report.positionEvaluations.length, 3);
});

test("marks an actual checkmate separately and does not calculate ordinary centipawn loss", () => {
  const game = new Chess();
  for (const san of ["f3", "e5", "g4", "Qh4#"]) game.move(san);
  const history = game.history({ verbose: true });
  const analyses = history.map((_, index) => ({
    evaluation: { kind: "cp", value: index * 25 },
    bestMove: null,
    bestMoveSan: null,
    variation: [],
  }));
  analyses.push({ evaluation: { kind: "cp", value: 100 }, bestMove: null, bestMoveSan: null, variation: [] });
  const report = createReviewReport({
    sourcePgn: game.pgn(), initialFen: new Chess().fen(), history, analyses, depth: 8,
  });
  const checkmatingMove = report.moves.at(-1);
  assert.equal(checkmatingMove.classification, "Best");
  assert.equal(checkmatingMove.centipawnLoss, null);
  assert.match(checkmatingMove.mateNote, /checkmates/);
});

class MockWorker {
  static instance;
  sent = [];
  terminated = false;
  onmessage = null;
  onerror = null;
  onmessageerror = null;
  constructor() { MockWorker.instance = this; }
  postMessage(message) { this.sent.push(message); }
  terminate() { this.terminated = true; }
  send(data) { this.onmessage?.({ data }); }
}

test("reviews positions sequentially, cancels safely, and terminates its worker on cleanup", async () => {
  globalThis.Worker = MockWorker;
  globalThis.window = { setTimeout, clearTimeout };
  const adapter = new StockfishUciAdapter(() => {});
  adapter.start();
  const worker = MockWorker.instance;
  worker.send("uciok");
  worker.send("readyok");
  const initialFen = new Chess().fen();
  const afterE4 = new Chess();
  afterE4.move("e4");
  const progress = [];
  const review = adapter.reviewPositions([initialFen, afterE4.fen()], 3, (completed, total) => progress.push([completed, total]));
  assert.ok(worker.sent.includes(`position fen ${initialFen}`));
  assert.ok(worker.sent.includes("go depth 3"));
  assert.equal(worker.sent.filter((message) => message.startsWith("position fen ")).length, 1);
  worker.send("info depth 3 score cp 25 pv e2e4 e7e5");
  worker.send("bestmove e2e4 ponder e7e5");
  assert.equal(worker.sent.filter((message) => message.startsWith("position fen ")).length, 2);
  worker.send("info depth 3 score cp -10 pv e7e5 g1f3");
  worker.send("bestmove e7e5 ponder g1f3");
  const result = await review;
  assert.equal(result.status, "complete");
  assert.equal(result.analyses.length, 2);
  assert.deepEqual(progress.at(-1), [2, 2]);

  const cancelledRun = adapter.reviewPositions([initialFen, afterE4.fen()], 3, () => {});
  adapter.cancelReview();
  assert.equal((await cancelledRun).status, "cancelled");
  assert.ok(worker.sent.includes("stop"));
  worker.send("bestmove e2e4");
  assert.equal(worker.sent.filter((message) => message.startsWith("position fen ")).length, 3);
  adapter.dispose();
  assert.equal(worker.terminated, true);
});
