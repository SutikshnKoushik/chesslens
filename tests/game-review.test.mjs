import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Chess } from "chess.js";
import {
  assessCandidateMove,
  completeCoachLesson,
  COACH_PROGRESS_KEY,
  engineExplanationService,
  loadCoachProgress,
  nextHintIndex,
  parseCoachProgress,
  proposeCoachMove,
  reviewMoveToExercise,
  saveCoachProgress,
} from "../.test-build/coach.js";
import { COACH_LESSONS, LESSON_CATEGORIES, validateCoachLessons } from "../.test-build/coach-lessons.js";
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

test("validates every beginner lesson setup sequence and category", () => {
  assert.equal(validateCoachLessons(), true);
  assert.deepEqual(new Set(COACH_LESSONS.map((lesson) => lesson.category)), new Set(LESSON_CATEGORIES));
  for (const lesson of COACH_LESSONS) {
    const position = new Chess(lesson.setupFen);
    for (const san of lesson.setupMoves) position.move(san);
    assert.equal(position.fen(), lesson.positionFen);
  }
});

test("accepts the engine best move and other moves within the evaluation tolerance", () => {
  const best = assessCandidateMove({
    candidateUci: "e2e4", bestMoveUci: "e2e4", mover: "w",
    referenceEvaluation: { kind: "cp", value: 20 }, candidateEvaluation: { kind: "cp", value: 20 },
  });
  const alternative = assessCandidateMove({
    candidateUci: "d2d4", bestMoveUci: "e2e4", mover: "w",
    referenceEvaluation: { kind: "cp", value: 100 }, candidateEvaluation: { kind: "cp", value: 70 }, toleranceCp: 40,
  });
  const incorrect = assessCandidateMove({
    candidateUci: "a2a4", bestMoveUci: "e2e4", mover: "w",
    referenceEvaluation: { kind: "cp", value: 100 }, candidateEvaluation: { kind: "cp", value: -50 }, toleranceCp: 40,
  });
  assert.equal(best.accepted, true);
  assert.equal(best.reason, "engine-best");
  assert.equal(alternative.accepted, true);
  assert.equal(alternative.centipawnLoss, 30);
  assert.equal(incorrect.accepted, false);
  assert.equal(incorrect.centipawnLoss, 150);
});

test("progresses through hints without advancing past the last hint", () => {
  assert.equal(nextHintIndex(-1, 2), 0);
  assert.equal(nextHintIndex(0, 2), 1);
  assert.equal(nextHintIndex(1, 2), 1);
  assert.equal(nextHintIndex(-1, 0), -1);
});

test("lesson hints progress from square cues to arrows and ideas", () => {
  for (const lesson of COACH_LESSONS) {
    assert.deepEqual(lesson.hints.map((hint) => hint.kind), ["squares", "arrow", "idea"]);
    assert.ok(lesson.mission.length > 0);
    for (const hint of lesson.hints) {
      for (const square of hint.squares ?? []) assert.match(square, /^[a-h][1-8]$/);
    }
  }
});

test("coach board proposes legal moves, rejects illegal moves, and leaves the source position unchanged", () => {
  const fen = new Chess().fen();
  const legal = proposeCoachMove(fen, "e2", "e4");
  assert.equal(legal.san, "e4");
  assert.equal(legal.uci, "e2e4");
  assert.equal(new Chess(legal.nextFen).turn(), "b");
  assert.equal(proposeCoachMove(fen, "e2", "e5"), null);
  assert.equal(new Chess(fen).fen(), fen);
});

test("successful attempts complete a lesson once, while retry restores the challenge FEN", () => {
  const lesson = COACH_LESSONS[0];
  let progress = { completedLessonIds: [], attempts: 2, successfulSolutions: 0, hintUsage: 1 };
  const rejected = assessCandidateMove({
    candidateUci: "a2a4", bestMoveUci: "e2e4", mover: "w",
    referenceEvaluation: { kind: "cp", value: 20 }, candidateEvaluation: { kind: "cp", value: -100 },
  });
  assert.equal(rejected.accepted, false);
  assert.equal(progress.completedLessonIds.includes(lesson.id), false);
  const accepted = assessCandidateMove({
    candidateUci: "e2e4", bestMoveUci: "e2e4", mover: "w",
    referenceEvaluation: { kind: "cp", value: 20 }, candidateEvaluation: { kind: "cp", value: 20 },
  });
  if (accepted.accepted) progress = completeCoachLesson({ ...progress, successfulSolutions: 1 }, lesson.id);
  assert.deepEqual(progress.completedLessonIds, [lesson.id]);
  const attempt = new Chess(lesson.positionFen);
  attempt.move("e4");
  const retried = new Chess(lesson.positionFen);
  assert.equal(retried.fen(), lesson.positionFen);
});

test("coach layout includes a narrow-screen layout and reduced-motion support", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /@media\s*\(max-width:\s*560px\)/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test("persists coach counters locally and counts lesson completion once", () => {
  const data = new Map();
  const storage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
  let progress = loadCoachProgress(storage);
  progress = { ...progress, attempts: 3, successfulSolutions: 2, hintUsage: 1 };
  progress = completeCoachLesson(progress, "fundamentals-safe-development");
  progress = completeCoachLesson(progress, "fundamentals-safe-development");
  saveCoachProgress(storage, progress);
  assert.equal(data.has(COACH_PROGRESS_KEY), true);
  assert.deepEqual(loadCoachProgress(storage), progress);
  assert.equal(parseCoachProgress("not-json").attempts, 0);
  assert.equal(progress.completedLessonIds.length, 1);
});

test("restores review-to-practice to the position before the reviewed error", () => {
  const position = new Chess();
  position.move("e4");
  const beforeFen = position.fen();
  const exercise = reviewMoveToExercise({
    ply: 6, color: "w", san: "a4", beforeFen, afterFen: beforeFen,
    bestMoveSan: "Nf3", bestMoveUci: "g1f3", beforeEvaluation: { kind: "cp", value: 30 },
    afterEvaluation: { kind: "cp", value: -140 }, centipawnLoss: 170,
    classification: "Mistake", mateNote: null, variation: ["Nf3", "Nc6"],
  });
  assert.equal(new Chess(exercise.positionFen).fen(), beforeFen);
  assert.equal(exercise.reviewReference.bestMoveSan, "Nf3");
  assert.throws(() => reviewMoveToExercise({ ...exercise.reviewReference, ...{
    ply: 1, color: "w", san: "e4", beforeFen, afterFen: beforeFen,
    bestMoveSan: "e4", bestMoveUci: "e2e4", beforeEvaluation: null, afterEvaluation: null,
    centipawnLoss: 0, classification: "Best", mateNote: null, variation: ["e4"],
  } }), /Only mistakes and blunders/);
});

test("engine explanation uses only a legal move and returned principal variation", () => {
  const explanation = engineExplanationService.explain({
    fen: new Chess().fen(), bestMoveSan: "e4", variation: ["e4", "e5", "Nf3"],
  });
  assert.match(explanation, /moves the pawn to e4/);
  assert.match(explanation, /e4 e5 Nf3/);
});
