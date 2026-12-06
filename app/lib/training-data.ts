import type { ReviewMove } from "./game-review";

export type MistakeTrainingRecord = {
  id: string;
  category: "Inaccuracy" | "Mistake" | "Blunder";
  sourceGameId: string;
  sourcePly: number;
  positionFen: string;
  playedMoveSan: string;
  solutionMoveUci: string | null;
  solutionSan: string | null;
  attempts: number;
  hintUsage: number;
  createdAt: string;
  lastReviewedAt: string | null;
  reviewDueAt: string;
};

export function createMistakeTrainingRecord(move: ReviewMove, sourceGameId: string, now = new Date()) : MistakeTrainingRecord {
  if (move.classification !== "Inaccuracy" && move.classification !== "Mistake" && move.classification !== "Blunder") {
    throw new Error("Training records can only be created from a reviewed error.");
  }
  return {
    id: `${sourceGameId}:ply-${move.ply}`,
    category: move.classification,
    sourceGameId,
    sourcePly: move.ply,
    positionFen: move.beforeFen,
    playedMoveSan: move.san,
    solutionMoveUci: move.bestMoveUci,
    solutionSan: move.bestMoveSan,
    attempts: 0,
    hintUsage: 0,
    createdAt: now.toISOString(),
    lastReviewedAt: null,
    reviewDueAt: now.toISOString(),
  };
}
