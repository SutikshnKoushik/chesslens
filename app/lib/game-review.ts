import { Chess, type Move } from "chess.js";
import type { EngineEvaluation } from "./stockfish";
import type { ReviewProfileId, SearchBudget } from "./analysis-profiles";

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
  deepAnalysis: CriticalMoveAnalysis | null;
};

export type CriticalMoveAnalysis = {
  bestEvaluation: EngineEvaluation | null;
  bestMoveUci: string | null;
  bestMoveSan: string | null;
  bestVariation: string[];
  playedEvaluation: EngineEvaluation | null;
  playedVariation: string[];
  opponentEvaluation: EngineEvaluation | null;
  opponentBestMoveSan: string | null;
  opponentVariation: string[];
  bestNodes: number | null;
  bestTimeMs: number | null;
  centipawnLoss: number | null;
  classification: MoveClassification | null;
  mateNote: string | null;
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
  profileId?: ReviewProfileId;
  scanBudget?: SearchBudget;
  criticalBudget?: SearchBudget;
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
  profileId?: ReviewProfileId;
  scanBudget?: SearchBudget;
  criticalBudget?: SearchBudget;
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
      deepAnalysis: null,
    };
  });

  return { sourcePgn, initialFen, positions, positionEvaluations, moves, counts, depth, thresholds, profileId: args.profileId, scanBudget: args.scanBudget, criticalBudget: args.criticalBudget };
}

export function findCriticalReviewMovePlies(history: Move[], report: ReviewReport) {
  return history.flatMap((move, index) => {
    const reviewed = report.moves[index];
    const tactical = move.san.includes("+") || move.san.includes("#") || move.san.includes("x") || Boolean(move.promotion);
    const suspicious = reviewed.classification === "Inaccuracy" || reviewed.classification === "Mistake" || reviewed.classification === "Blunder" || reviewed.mateNote !== null;
    return tactical || suspicious ? [reviewed.ply] : [];
  });
}

export function applyCriticalMoveAnalyses(report: ReviewReport, results: Record<number, CriticalMoveAnalysis>): ReviewReport {
  const moves = report.moves.map((move) => {
    const deep = results[move.ply];
    if (!deep) return move;
    return {
      ...move,
      bestMoveSan: deep.bestMoveSan ?? move.bestMoveSan,
      bestMoveUci: deep.bestMoveUci ?? move.bestMoveUci,
      centipawnLoss: deep.classification === null ? move.centipawnLoss : deep.centipawnLoss,
      mateNote: deep.classification === null ? move.mateNote : deep.mateNote,
      classification: deep.classification ?? move.classification,
      variation: deep.bestVariation.length ? deep.bestVariation : move.variation,
      deepAnalysis: deep,
    };
  });
  const counts: Record<MoveClassification, number> = { Best: 0, Good: 0, Inaccuracy: 0, Mistake: 0, Blunder: 0 };
  moves.forEach((move) => { counts[move.classification] += 1; });
  return { ...report, moves, counts };
}

export function classifyCriticalOutcome(args: {
  bestEvaluation: EngineEvaluation | null;
  playedEvaluation: EngineEvaluation | null;
  bestMoveMatchesPlayed: boolean;
  mover: "w" | "b";
  thresholds?: ReviewThresholds;
}) {
  if (args.bestMoveMatchesPlayed) return { classification: "Best" as const, centipawnLoss: 0, mateNote: null };
  const thresholds = args.thresholds ?? { ...DEFAULT_REVIEW_THRESHOLDS };
  if (!args.bestEvaluation || !args.playedEvaluation) return { classification: null, centipawnLoss: null, mateNote: null };
  const mate = classifyMateTransition(args.bestEvaluation, args.playedEvaluation, args.mover);
  if (mate) return { classification: mate.classification, centipawnLoss: null, mateNote: mate.note };
  const centipawnLoss = calculateCentipawnLoss(args.bestEvaluation, args.playedEvaluation, args.mover);
  return {
    classification: centipawnLoss === null ? "Good" as const : classifyCentipawnLoss(centipawnLoss, thresholds),
    centipawnLoss,
    mateNote: null,
  };
}
