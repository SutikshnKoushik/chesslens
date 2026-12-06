import { Chess } from "chess.js";
import type { MoveClassification, ReviewMove } from "./game-review";

export type ReviewPlayerSide = "white" | "black" | "both";
export type ReviewMoveFilter = "my-moves" | "both-sides";
export type PlaybackAction = "previous" | "next" | "start" | "end" | "toggle";
export type ImportedGameContext = { sourcePgn: string; playerSide: ReviewPlayerSide | null };

export function setImportedPlayerSide(context: ImportedGameContext, playerSide: ReviewPlayerSide): ImportedGameContext {
  return { ...context, playerSide };
}

export function createImportedGameContext(sourcePgn: string): ImportedGameContext | null {
  try {
    const game = new Chess();
    game.loadPgn(sourcePgn);
    return game.history().length > 0 ? { sourcePgn, playerSide: null } : null;
  } catch {
    return null;
  }
}

export function clampReviewPly(ply: number, moveCount: number) {
  return Math.max(0, Math.min(moveCount, Math.trunc(ply)));
}

export function nextReviewPly(ply: number, moveCount: number, direction: -1 | 1) {
  return clampReviewPly(ply + direction, moveCount);
}

export function scheduleReviewPlaybackStep(callback: () => void, delay: number, timers: Pick<Window, "setTimeout" | "clearTimeout">) {
  const timer = timers.setTimeout(callback, delay);
  return () => timers.clearTimeout(timer);
}

export function buildVerifiedReviewLine(fen: string, variation: string[]) {
  const game = new Chess(fen);
  const positions = [game.fen()];
  const legalMoves: string[] = [];
  for (const san of variation) {
    try {
      legalMoves.push(game.move(san).san);
      positions.push(game.fen());
    } catch {
      break;
    }
  }
  return { legalMoves, positions };
}

export function getPlaybackAction(key: string, isTyping: boolean, isTabNavigation = false): PlaybackAction | null {
  if (isTyping || isTabNavigation) return null;
  if (key === "ArrowLeft") return "previous";
  if (key === "ArrowRight") return "next";
  if (key === "Home") return "start";
  if (key === "End") return "end";
  if (key === " ") return "toggle";
  return null;
}

export function filterReviewMoves(moves: ReviewMove[], side: ReviewPlayerSide | null, filter: ReviewMoveFilter) {
  if (filter === "both-sides" || side === null || side === "both") return moves;
  const color = side === "white" ? "w" : "b";
  return moves.filter((move) => move.color === color);
}

export type SideMoveStatistics = {
  total: number;
  missedOpportunities: number;
  counts: Record<MoveClassification, number>;
};

export function getSideMoveStatistics(moves: ReviewMove[], side: "white" | "black"): SideMoveStatistics {
  const color = side === "white" ? "w" : "b";
  const sideMoves = moves.filter((move) => move.color === color);
  const counts: Record<MoveClassification, number> = { Best: 0, Good: 0, Inaccuracy: 0, Mistake: 0, Blunder: 0 };
  let missedOpportunities = 0;
  for (const move of sideMoves) {
    counts[move.classification] += 1;
    try {
      if (move.bestMoveUci && new Chess(move.beforeFen).move(move.san)?.lan !== move.bestMoveUci) missedOpportunities += 1;
    } catch {
      // A malformed PGN move is excluded from the opportunity statistic.
    }
  }
  return { total: sideMoves.length, missedOpportunities, counts };
}

export type AccuracyEstimate = { value: number | null; scoredMoves: number; totalMoves: number };

export function calculateChessLensAccuracy(moves: ReviewMove[]): AccuracyEstimate {
  const weights: Record<MoveClassification, number> = { Best: 100, Good: 90, Inaccuracy: 70, Mistake: 40, Blunder: 0 };
  const scored = moves.filter((move) => move.beforeEvaluation?.kind === "cp" && move.afterEvaluation?.kind === "cp" && move.centipawnLoss !== null);
  if (!scored.length) return { value: null, scoredMoves: 0, totalMoves: moves.length };
  const average = scored.reduce((sum, move) => sum + weights[move.classification], 0) / scored.length;
  return { value: Math.round(average), scoredMoves: scored.length, totalMoves: moves.length };
}

export function getReviewKeyMoments(moves: ReviewMove[], limit = 5) {
  const rank: Record<MoveClassification, number> = { Best: 0, Good: 1, Inaccuracy: 2, Mistake: 3, Blunder: 4 };
  return moves
    .filter((move) => move.classification === "Blunder" || move.classification === "Mistake" || move.classification === "Inaccuracy")
    .sort((left, right) => rank[right.classification] - rank[left.classification] || (right.centipawnLoss ?? -1) - (left.centipawnLoss ?? -1) || left.ply - right.ply)
    .slice(0, limit)
    .sort((left, right) => left.ply - right.ply);
}
