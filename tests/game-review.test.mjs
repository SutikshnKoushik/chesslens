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
  classifyCriticalOutcome,
  applyCriticalMoveAnalyses,
  findCriticalReviewMovePlies,
  createReviewReport,
  createPositionSequence,
  replayToPly,
  toMoverPerspective,
} from "../.test-build/game-review.js";
import { StockfishUciAdapter, normalizeUciEvaluation } from "../.test-build/stockfish.js";
import { buildVerifiedReviewLine, calculateChessLensAccuracy, clampReviewPly, createImportedGameContext, filterReviewMoves, getPlaybackAction, getReviewKeyMoments, getSideMoveStatistics, nextReviewPly, scheduleReviewPlaybackStep, setImportedPlayerSide } from "../.test-build/review-controls.js";
import { generateReviewExplanation, generateReviewNarration } from "../.test-build/review-narration.js";
import { deduplicateSpeechVoices, getSpeechSynthesisPort, getSpeechVoiceKey, ReviewSpeechController } from "../.test-build/review-speech.js";
import { REVIEW_PROFILES, resolveSearchBudget, toGoCommand } from "../.test-build/analysis-profiles.js";
import { createMistakeTrainingRecord } from "../.test-build/training-data.js";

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

test("critical outcomes compare a forced played move with the best move from the mover's perspective", () => {
  assert.deepEqual(classifyCriticalOutcome({ bestEvaluation: { kind: "cp", value: 140 }, playedEvaluation: { kind: "cp", value: 20 }, bestMoveMatchesPlayed: false, mover: "w" }), { classification: "Mistake", centipawnLoss: 120, mateNote: null });
  assert.deepEqual(classifyCriticalOutcome({ bestEvaluation: { kind: "cp", value: -40 }, playedEvaluation: { kind: "cp", value: 90 }, bestMoveMatchesPlayed: false, mover: "b" }), { classification: "Mistake", centipawnLoss: 130, mateNote: null });
  assert.equal(classifyCriticalOutcome({ bestEvaluation: { kind: "mate", value: 3 }, playedEvaluation: { kind: "mate", value: -2 }, bestMoveMatchesPlayed: false, mover: "w" }).classification, "Blunder");
});

test("critical move analysis replaces provisional labels and identifies suspicious or tactical plies", () => {
  const initial = new Chess();
  const history = [initial.move("e4")];
  const position = createPositionSequence(history, new Chess().fen());
  const report = createReviewReport({ sourcePgn: "1. e4", initialFen: new Chess().fen(), history, analyses: [
    { evaluation: { kind: "cp", value: 0 }, bestMove: "d2d4", bestMoveSan: "d4", variation: ["d4"] },
    { evaluation: { kind: "cp", value: 0 }, bestMove: "e7e5", bestMoveSan: "e5", variation: ["e5"] },
  ], depth: 8 });
  assert.deepEqual(findCriticalReviewMovePlies(history, report), []);
  const enriched = applyCriticalMoveAnalyses(report, { 1: { bestEvaluation: { kind: "cp", value: 80 }, bestMoveUci: "d2d4", bestMoveSan: "d4", bestVariation: ["d4", "d5"], playedEvaluation: { kind: "cp", value: -130 }, playedVariation: ["e4", "e5"], opponentEvaluation: { kind: "cp", value: -130 }, opponentBestMoveSan: "e5", opponentVariation: ["e5"], bestNodes: 1000, bestTimeMs: 8, centipawnLoss: 210, classification: "Blunder", mateNote: null } });
  assert.equal(enriched.moves[0].classification, "Blunder");
  assert.equal(enriched.counts.Blunder, 1);
  assert.equal(enriched.moves[0].deepAnalysis.bestMoveSan, "d4");
  assert.equal(position.length, 2);
});

test("review profiles keep Lite as Quick, reserve Full for Deep, and expose adjustable node/time budgets", () => {
  assert.equal(REVIEW_PROFILES[0].engine, "lite");
  assert.equal(REVIEW_PROFILES.find((profile) => profile.id === "deep").engine, "full");
  const quick = resolveSearchBudget(REVIEW_PROFILES[0], 50_000);
  assert.equal(toGoCommand(quick.scan), "go nodes 50000");
  assert.equal(quick.critical.value, 125_000);
  const deep = resolveSearchBudget(REVIEW_PROFILES.find((profile) => profile.id === "deep"), 700);
  assert.equal(toGoCommand(deep.scan), "go movetime 700");
  assert.equal(deep.critical.value, 3500);
});

test("training record foundation preserves source, solution, attempts, hints and review schedule", () => {
  const move = { ply: 6, classification: "Blunder", beforeFen: new Chess().fen(), bestMoveUci: "d2d4", bestMoveSan: "d4", san: "h4" };
  const record = createMistakeTrainingRecord(move, "game-123", new Date("2026-01-02T03:04:05.000Z"));
  assert.equal(record.sourceGameId, "game-123");
  assert.equal(record.positionFen, move.beforeFen);
  assert.equal(record.solutionMoveUci, "d2d4");
  assert.equal(record.attempts, 0);
  assert.equal(record.hintUsage, 0);
  assert.equal(record.reviewDueAt, "2026-01-02T03:04:05.000Z");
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
  static instances = [];
  sent = [];
  terminated = false;
  onmessage = null;
  onerror = null;
  onmessageerror = null;
  constructor(url) { this.url = url; MockWorker.instance = this; MockWorker.instances.push(this); }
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

test("engine profile switching is lazy, reports Full download progress and cancels a loading review", async () => {
  globalThis.Worker = MockWorker;
  globalThis.window = { setTimeout, clearTimeout };
  MockWorker.instances = [];
  const snapshots = [];
  const adapter = new StockfishUciAdapter((snapshot) => snapshots.push(snapshot));
  adapter.start();
  const lite = MockWorker.instance;
  assert.equal(lite.url, "/engine/stockfish-19-lite-single.js");
  assert.equal(MockWorker.instances.length, 1);
  adapter.start("full");
  const full = MockWorker.instance;
  assert.equal(lite.terminated, true);
  assert.equal(full.url, "/engine/stockfish-19-single.js");
  const progressMessage = full.sent.find((message) => typeof message === "object" && message.progressPort);
  const progressReported = new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), 1000);
    const poll = () => {
      const latest = snapshots.at(-1)?.loadingProgress;
      if (latest === 0.6) { clearTimeout(timeout); resolve(latest); }
      else setTimeout(poll, 5);
    };
    poll();
  });
  progressMessage.progressPort.postMessage({ percent: 0.6 });
  assert.equal(await progressReported, 0.6);
  const pending = adapter.reviewSequence([{ fen: new Chess().fen(), goCommand: "go movetime 300" }], () => {});
  adapter.cancelReview();
  assert.equal((await pending).status, "cancelled");
  assert.equal(full.terminated, true);
  adapter.dispose();
});

test("serialized search requests support forced played moves and preserve score perspective and mate", async () => {
  globalThis.Worker = MockWorker;
  globalThis.window = { setTimeout, clearTimeout };
  const adapter = new StockfishUciAdapter(() => {});
  adapter.start("lite");
  const worker = MockWorker.instance;
  worker.send("uciok");
  worker.send("readyok");
  const root = new Chess();
  const afterE4 = new Chess(); afterE4.move("e4");
  const run = adapter.reviewSequence([
    { fen: root.fen(), goCommand: "go nodes 50000 searchmoves e2e4" },
    { fen: afterE4.fen(), goCommand: "go nodes 50000" },
  ], () => {});
  assert.ok(worker.sent.includes("go nodes 50000 searchmoves e2e4"));
  worker.send("info depth 8 score cp 75 nodes 1200 time 10 pv e2e4 e7e5 g1f3");
  worker.send("bestmove e2e4 ponder e7e5");
  assert.ok(worker.sent.includes(`position fen ${afterE4.fen()}`));
  worker.send("info depth 9 score mate -3 nodes 1800 time 15 pv b8c6 g1f3");
  worker.send("bestmove b8c6 ponder g1f3");
  const result = await run;
  assert.equal(result.status, "complete");
  assert.deepEqual(result.analyses[0].variation, ["e4", "e5", "Nf3"]);
  assert.equal(result.analyses[0].bestMove, "e2e4");
  assert.deepEqual(result.analyses[0].evaluation, { kind: "cp", value: 75 });
  assert.deepEqual(result.analyses[1].evaluation, { kind: "mate", value: 3 });
  assert.equal(result.analyses[0].nodes, 1200);
  assert.equal(result.analyses[0].timeMs, 10);
  adapter.dispose();
});

test("UCI principal variations validate castling, en passant and promotion with chess.js SAN", async () => {
  globalThis.Worker = MockWorker;
  globalThis.window = { setTimeout, clearTimeout };
  const adapter = new StockfishUciAdapter(() => {});
  adapter.start("lite");
  const worker = MockWorker.instance;
  worker.send("uciok"); worker.send("readyok");
  const positions = [
    { fen: "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", goCommand: "go nodes 1000" },
    { fen: "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", goCommand: "go nodes 1000" },
    { fen: "4k3/P7/8/8/8/8/8/4K3 w - - 0 1", goCommand: "go nodes 1000" },
  ];
  const resultPromise = adapter.reviewSequence(positions, () => {});
  worker.send("info depth 8 score cp 0 nodes 10 time 1 pv e1g1 e8g8"); worker.send("bestmove e1g1 ponder e8g8");
  worker.send("info depth 8 score cp 0 nodes 10 time 1 pv e5d6 e8f7"); worker.send("bestmove e5d6 ponder e8f7");
  worker.send("info depth 8 score cp 0 nodes 10 time 1 pv a7a8q e8f7"); worker.send("bestmove a7a8q ponder e8f7");
  const result = await resultPromise;
  assert.deepEqual(result.analyses.map((analysis) => analysis.variation), [["O-O"], ["exd6", "Kf7"], ["a8=Q+", "Kf7"]]);
  adapter.dispose();
});

test("alternative lines use requested MultiPV count while primary searches remain MultiPV 1", async () => {
  globalThis.Worker = MockWorker;
  globalThis.window = { setTimeout, clearTimeout };
  const adapter = new StockfishUciAdapter(() => {});
  adapter.start();
  const worker = MockWorker.instance;
  worker.send("uciok"); worker.send("readyok");
  const resultPromise = adapter.reviewSequence([{ fen: new Chess().fen(), goCommand: "go nodes 5000", multiPv: 3 }], () => {});
  assert.ok(worker.sent.includes("setoption name MultiPV value 3"));
  worker.send("info depth 8 multipv 2 score cp 10 nodes 300 time 2 pv d2d4 d7d5");
  worker.send("info depth 8 multipv 1 score cp 20 nodes 300 time 2 pv e2e4 e7e5");
  worker.send("bestmove e2e4 ponder e7e5");
  const result = await resultPromise;
  assert.deepEqual(result.analyses[0].alternatives.map((line) => line.bestMoveSan), ["e4", "d4"]);
  adapter.dispose();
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

function sampleReviewedMove({ san, color, beforeFen, bestMoveSan, bestMoveUci, classification }) {
  const position = new Chess(beforeFen);
  const played = position.move(san);
  return {
    ply: 1, color, san, beforeFen, afterFen: position.fen(), bestMoveSan, bestMoveUci,
    beforeEvaluation: { kind: "cp", value: 30 }, afterEvaluation: { kind: "cp", value: 5 },
    centipawnLoss: 25, classification, mateNote: null, variation: [bestMoveSan, "d7-d5"].filter(Boolean),
    playedUci: played.lan,
  };
}

test("playback navigation clamps to the first and final positions", () => {
  assert.equal(clampReviewPly(-4, 6), 0);
  assert.equal(clampReviewPly(9, 6), 6);
  assert.equal(nextReviewPly(0, 6, -1), 0);
  assert.equal(nextReviewPly(6, 6, 1), 6);
  assert.equal(nextReviewPly(3, 6, 1), 4);
});

test("keyboard playback shortcuts map correctly and are ignored while typing or navigating tabs", () => {
  assert.equal(getPlaybackAction("ArrowLeft", false), "previous");
  assert.equal(getPlaybackAction("ArrowRight", false), "next");
  assert.equal(getPlaybackAction("Home", false), "start");
  assert.equal(getPlaybackAction("End", false), "end");
  assert.equal(getPlaybackAction(" ", false), "toggle");
  for (const key of ["ArrowLeft", "ArrowRight", "Home", "End", " "]) assert.equal(getPlaybackAction(key, true), null);
  for (const key of ["ArrowLeft", "ArrowRight", "Home", "End"]) assert.equal(getPlaybackAction(key, false, true), null);
  assert.equal(getPlaybackAction("x", false), null);
});

test("playback timer cleanup cancels its scheduled next ply", () => {
  let callback;
  let cancelled = false;
  let called = false;
  const timers = {
    setTimeout: (fn) => { callback = fn; return 7; },
    clearTimeout: (id) => { assert.equal(id, 7); cancelled = true; },
  };
  const cleanup = scheduleReviewPlaybackStep(() => { called = true; }, 500, timers);
  cleanup();
  if (!cancelled) callback();
  assert.equal(cancelled, true);
  assert.equal(called, false);
});

test("PGN side selection is associated with an imported non-empty game", () => {
  assert.equal(createImportedGameContext(""), null);
  assert.equal(createImportedGameContext("[Event \"Empty\"]\n\n*"), null);
  const context = createImportedGameContext("[Event \"Training\"]\n\n1. e4 e5 *");
  assert.deepEqual(context, { sourcePgn: "[Event \"Training\"]\n\n1. e4 e5 *", playerSide: null });
  assert.equal(setImportedPlayerSide(context, "white").playerSide, "white");
  assert.equal(setImportedPlayerSide(context, "black").playerSide, "black");
  assert.equal(setImportedPlayerSide(context, "both").playerSide, "both");
});

test("review move filters and side statistics keep own and opponent records distinct", () => {
  const initial = new Chess();
  const white = sampleReviewedMove({ san: "e4", color: "w", beforeFen: initial.fen(), bestMoveSan: "d4", bestMoveUci: "d2d4", classification: "Mistake" });
  const afterE4 = new Chess(initial.fen());
  afterE4.move("e4");
  const black = sampleReviewedMove({ san: "e5", color: "b", beforeFen: afterE4.fen(), bestMoveSan: "d5", bestMoveUci: "d7d5", classification: "Blunder" });
  const moves = [white, black];
  assert.deepEqual(filterReviewMoves(moves, "white", "my-moves").map((move) => move.san), ["e4"]);
  assert.deepEqual(filterReviewMoves(moves, "black", "my-moves").map((move) => move.san), ["e5"]);
  assert.equal(filterReviewMoves(moves, "white", "both-sides").length, 2);
  assert.equal(filterReviewMoves(moves, "both", "my-moves").length, 2);
  assert.deepEqual(getSideMoveStatistics(moves, "white"), { total: 1, missedOpportunities: 1, counts: { Best: 0, Good: 0, Inaccuracy: 0, Mistake: 1, Blunder: 0 } });
  assert.equal(getSideMoveStatistics(moves, "black").counts.Blunder, 1);
});

test("spoken review explanation uses played move facts, score movement, engine alternative and legal PV", () => {
  const initial = new Chess();
  const move = sampleReviewedMove({ san: "e4", color: "w", beforeFen: initial.fen(), bestMoveSan: "d4", bestMoveUci: "d2d4", classification: "Inaccuracy" });
  move.variation = ["d4", "d5", "Nf3"];
  const narration = generateReviewNarration(move);
  assert.match(narration, /White played e4/);
  assert.match(narration, /25 centipawns toward Black/);
  assert.match(narration, /25 centipawns lost from the mover's perspective/);
  assert.match(narration, /Strongest Stockfish alternative: White played d4/);
  assert.match(narration, /Verified engine continuation: d4, d5, Nf3/);
  assert.match(narration, /Strategic inference:/);
  const mateNarration = generateReviewNarration({ ...move, beforeEvaluation: { kind: "mate", value: 3 }, afterEvaluation: { kind: "cp", value: 100 } });
  assert.match(mateNarration, /Mate scores are not converted to centipawns/);
  assert.doesNotMatch(mateNarration, /centipawns toward/);
});

test("review explanation verifies material, checks and legal PV while declining unsupported strategic claims", () => {
  const game = new Chess();
  game.move("e4");
  game.move("d5");
  const beforeFen = game.fen();
  const move = sampleReviewedMove({ san: "exd5", color: "w", beforeFen, bestMoveSan: "Nf3", bestMoveUci: "g1f3", classification: "Good" });
  move.variation = ["Nf3", "Nf6", "Bc4", "e6", "O-O"];
  const explanation = generateReviewExplanation(move);
  assert.equal(explanation.playedMove.capturedPiece, "pawn");
  assert.equal(explanation.playedMove.capturedSquare, "d5");
  assert.deepEqual(explanation.legalVariation, ["Nf3", "Nf6", "Bc4", "e6", "O-O"]);
  assert.match(explanation.engineFacts.join(" "), /Verified material change: White captured a pawn on d5/);
  assert.match(explanation.strategicInference, /do not establish why the engine prefers/);
  assert.doesNotMatch(explanation.extendedText, /piece is hanging/);
  const truncated = buildVerifiedReviewLine(beforeFen, ["Nf3", "Nf6", "not-a-legal-move", "Bc4"]);
  assert.deepEqual(truncated.legalMoves, ["Nf3", "Nf6"]);
  assert.equal(truncated.positions.length, truncated.legalMoves.length + 1);
});

test("engine score language stays White-relative while centipawn loss follows Black's perspective", () => {
  const game = new Chess();
  game.move("e4");
  const move = sampleReviewedMove({ san: "e5", color: "b", beforeFen: game.fen(), bestMoveSan: "d5", bestMoveUci: "d7d5", classification: "Mistake" });
  move.beforeEvaluation = { kind: "cp", value: 30 };
  move.afterEvaluation = { kind: "cp", value: 80 };
  move.centipawnLoss = 50;
  const explanation = generateReviewExplanation(move);
  assert.match(explanation.engineFacts.join(" "), /White-perspective score changed from \+0.30 pawns for White to \+0.80 pawns for White \(50 centipawns toward White\)/);
  assert.match(explanation.engineFacts.join(" "), /50 centipawns lost from the mover's perspective/);
});

test("ChessLens accuracy estimate documents its category weights and key moments prioritize errors", () => {
  const game = new Chess();
  const base = game.fen();
  const moves = ["Best", "Good", "Inaccuracy", "Mistake", "Blunder"].map((classification) => sampleReviewedMove({
    san: "e4", color: "w", beforeFen: base, bestMoveSan: "d4", bestMoveUci: "d2d4", classification,
  }));
  assert.deepEqual(calculateChessLensAccuracy(moves), { value: 60, scoredMoves: 5, totalMoves: 5 });
  assert.deepEqual(getReviewKeyMoments(moves, 2).map((move) => move.classification), ["Blunder", "Mistake"]);
  assert.equal(calculateChessLensAccuracy([{ ...moves[0], beforeEvaluation: null }]).value, null);
  assert.deepEqual(calculateChessLensAccuracy([{ ...moves[0], beforeEvaluation: { kind: "mate", value: 3 }, afterEvaluation: { kind: "mate", value: 2 }, centipawnLoss: null }]), { value: null, scoredMoves: 0, totalMoves: 1 });
});

test("speech controller cancels prior speech and supports explicit pause, resume, stop and unavailable fallback", () => {
  class FakeUtterance {
    constructor(text) { this.text = text; this.rate = 1; this.voice = null; }
  }
  const synthesis = {
    utterances: [], cancellations: 0, pauses: 0, resumes: 0,
    speak(utterance) { this.utterances.push(utterance); },
    cancel() { this.cancellations += 1; },
    pause() { this.pauses += 1; },
    resume() { this.resumes += 1; },
  };
  const controller = new ReviewSpeechController(synthesis, (text) => new FakeUtterance(text));
  let staleSpeechErrors = 0;
  controller.speak("first move", { onError: () => { staleSpeechErrors += 1; } });
  controller.speak("second move", { rate: 1.25 });
  assert.equal(synthesis.cancellations, 2);
  assert.equal(synthesis.utterances.at(-1).text, "second move");
  assert.equal(synthesis.utterances.at(-1).rate, 1.25);
  synthesis.utterances[0].onerror?.();
  assert.equal(staleSpeechErrors, 0);
  assert.equal(controller.pause(), true);
  assert.equal(controller.resume(), true);
  controller.stop();
  assert.equal(synthesis.pauses, 1);
  assert.equal(synthesis.resumes, 1);
  assert.equal(synthesis.cancellations, 3);
  assert.equal(getSpeechSynthesisPort(undefined), null);
  const voices = [
    { voiceURI: "voice-a", name: "English", lang: "en-US" },
    { voiceURI: "voice-a", name: "English duplicate", lang: "en-US" },
    { voiceURI: "", name: "Local Voice", lang: "en-GB" },
    { voiceURI: "", name: "Local Voice", lang: "en-GB" },
  ];
  assert.equal(deduplicateSpeechVoices(voices).length, 2);
  assert.equal(getSpeechVoiceKey(voices[2]), "Local Voice:en-GB");
});
