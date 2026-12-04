import { Chess, type Move } from "chess.js";
import type { EngineEvaluation } from "./stockfish";

export type MoveClassification = "Best" | "Good" | "Inaccuracy" | "Mistake" | "Blunder";
export type ReviewThresholds = {
  best: number;
  good: number;
  inaccuracy: number;
  mistake: number;
};

export const DEFAULT_REVIEW_DEPTH = 8;
export const DEFAULT_REVIEW_THRESHOLDS: Readonly<ReviewThresholds> = {
  best: 10,
  good: 50,
  inaccuracy: 100,
  mistake: 200,
};

export type ReviewMove = {
  ply: number;
  color: "w" | "b";
  san: string;
  beforeFen: string;
  afterFen: string;
  bestMoveSan: string | null;
  bestMoveUci: string | null;
  beforeEvaluation: EngineEvaluation | null;
  afterEvaluation: EngineEvaluation | null;
  centipawnLoss: number | null;
  classification: MoveClassification;
  mateNote: string | null;
  variation: string[];
};

export type ReviewReport = {
  sourcePgn: string;
  initialFen: string;
  positions: string[];
  positionEvaluations: Array<EngineEvaluation | null>;
  moves: ReviewMove[];
  counts: Record<MoveClassification, number>;
  depth: number;
  thresholds: ReviewThresholds;
};

export function getInitialFen(game: Chess) {
  const setupFen = game.getHeaders().FEN;
  return setupFen ?? new Chess().fen();
}

export function createPositionSequence(history: Move[], initialFen: string) {
  const replay = new Chess(initialFen);
  const positions = [replay.fen()];
  for (const historicalMove of history) {
    const move = replay.move({ from: historicalMove.from, to: historicalMove.to, promotion: historicalMove.promotion });
    if (!move) throw new Error(`Could not replay move ${historicalMove.san}.`);
    positions.push(replay.fen());
  }
  return positions;
}

export function replayToPly(history: Move[], ply: number, initialFen = new Chess().fen()) {
  const replay = new Chess(initialFen);
  history.slice(0, Math.max(0, ply)).forEach((move) => replay.move({ from: move.from, to: move.to, promotion: move.promotion }));
  return replay;
}

export function toMoverPerspective(evaluation: EngineEvaluation, color: "w" | "b"): EngineEvaluation {
  return { kind: evaluation.kind, value: evaluation.value * (color === "w" ? 1 : -1) };
}

export function calculateCentipawnLoss(
  beforeWhite: EngineEvaluation | null,
  afterWhite: EngineEvaluation | null,
  mover: "w" | "b",
) {
  if (!beforeWhite || !afterWhite || beforeWhite.kind !== "cp" || afterWhite.kind !== "cp") return null;
  const sign = mover === "w" ? 1 : -1;
  return Math.max(0, Math.round((beforeWhite.value - afterWhite.value) * sign));
}

export function classifyCentipawnLoss(loss: number, thresholds: ReviewThresholds = DEFAULT_REVIEW_THRESHOLDS): MoveClassification {
  if (loss <= thresholds.best) return "Best";
  if (loss <= thresholds.good) return "Good";
  if (loss <= thresholds.inaccuracy) return "Inaccuracy";
  if (loss <= thresholds.mistake) return "Mistake";
  return "Blunder";
}

export function classifyMateTransition(beforeWhite: EngineEvaluation | null, afterWhite: EngineEvaluation | null, mover: "w" | "b") {
  const before = beforeWhite ? toMoverPerspective(beforeWhite, mover) : null;
  const after = afterWhite ? toMoverPerspective(afterWhite, mover) : null;
  if (before?.kind !== "mate" && after?.kind !== "mate") return null;

  const hadForcedWin = before?.kind === "mate" && before.value > 0;
  const hasForcedWin = after?.kind === "mate" && after.value > 0;
  const wasForcedLoss = before?.kind === "mate" && before.value < 0;
  const isForcedLoss = after?.kind === "mate" && after.value < 0;

  if ((hadForcedWin && !hasForcedWin) || (isForcedLoss && !wasForcedLoss)) {
    return { classification: "Blunder" as const, note: "The engine's mate score indicates a forced win was lost or a forced mate against the mover was allowed." };
  }
  if ((!hadForcedWin && hasForcedWin) || (wasForcedLoss && !isForcedLoss)) {
    return { classification: "Best" as const, note: "The engine's mate score indicates the move found or preserved a forced win, or avoided a forced mate." };
  }
  return { classification: "Good" as const, note: "A mate score is present; centipawn loss is not calculated for this move." };
}

export function createReviewReport(args: {
  sourcePgn: string;
  initialFen: string;
  history: Move[];
  analyses: Array<{ evaluation: EngineEvaluation | null; bestMove: string | null; bestMoveSan: string | null; variation: string[] }>;
  depth: number;
  thresholds?: ReviewThresholds;
}): ReviewReport {
  const { sourcePgn, initialFen, history, analyses, depth } = args;
  const thresholds = args.thresholds ?? { ...DEFAULT_REVIEW_THRESHOLDS };
  if (analyses.length !== history.length + 1) throw new Error("Review requires one engine result for every position in the game.");
  const positions = createPositionSequence(history, initialFen);
  const positionEvaluations = analyses.map((analysis) => analysis.evaluation);
  const counts: Record<MoveClassification, number> = { Best: 0, Good: 0, Inaccuracy: 0, Mistake: 0, Blunder: 0 };
  const moves = history.map((move, index): ReviewMove => {
    const before = analyses[index];
    const after = analyses[index + 1];
    const isCheckmate = new Chess(positions[index + 1]).isCheckmate();
    const centipawnLoss = isCheckmate ? null : calculateCentipawnLoss(before.evaluation, after.evaluation, move.color);
    const mateTransition = classifyMateTransition(before.evaluation, after.evaluation, move.color);
    const classification = isCheckmate
      ? "Best"
      : mateTransition?.classification ?? (centipawnLoss === null
        ? before.bestMove === move.lan ? "Best" : "Good"
        : before.bestMove === move.lan ? "Best" : classifyCentipawnLoss(centipawnLoss, thresholds));
    counts[classification] += 1;
    return {
      ply: index + 1,
      color: move.color,
      san: move.san,
      beforeFen: positions[index],
      afterFen: positions[index + 1],
      bestMoveSan: before.bestMoveSan,
      bestMoveUci: before.bestMove,
      beforeEvaluation: before.evaluation,
      afterEvaluation: after.evaluation,
      centipawnLoss,
      classification,
      mateNote: isCheckmate ? "This move checkmates according to the chess position; centipawn loss is not calculated." : mateTransition?.note ?? null,
      variation: before.variation,
    };
  });

  return { sourcePgn, initialFen, positions, positionEvaluations, moves, counts, depth, thresholds };
}
