import { Chess, type Square } from "chess.js";
import type { EngineEvaluation } from "./stockfish";
import type { CoachHint, CoachLesson, CoachVisual, LessonCategory } from "./coach-lessons";
import type { ReviewMove } from "./game-review";
import { calculateCentipawnLoss, classifyMateTransition } from "./game-review";

export type CoachCandidateMove = { from: Square; to: Square; promotion?: "q" | "r" | "b" | "n"; san: string; uci: string; nextFen: string; color: "w" | "b" };

export function proposeCoachMove(fen: string, from: Square, to: Square, promotion: "q" | "r" | "b" | "n" = "q"): CoachCandidateMove | null {
  const position = new Chess(fen);
  try {
    const move = position.move({ from, to, promotion });
    return { from, to, promotion, san: move.san, uci: move.lan, nextFen: position.fen(), color: move.color };
  } catch {
    return null;
  }
}

export type CandidateAssessment = {
  accepted: boolean;
  centipawnLoss: number | null;
  reason: "engine-best" | "within-tolerance" | "mate-line" | "outside-tolerance" | "no-comparable-score";
};

export type CoachExercise = {
  id: string;
  lessonId: string;
  category: LessonCategory | "Review practice";
  title: string;
  explanation: string;
  positionFen: string;
  question: string;
  mission: string;
  visual: CoachVisual;
  hints: CoachHint[];
  reviewReference?: {
    evaluation: EngineEvaluation | null;
    bestMoveUci: string | null;
    bestMoveSan: string | null;
    variation: string[];
    playedMoveSan: string;
  };
};

export function lessonToExercise(lesson: CoachLesson): CoachExercise {
  return {
    id: lesson.id,
    lessonId: lesson.id,
    category: lesson.category,
    title: lesson.title,
    explanation: lesson.explanation,
    positionFen: lesson.positionFen,
    question: lesson.question,
    mission: lesson.mission,
    visual: lesson.visual,
    hints: lesson.hints,
  };
}

export function reviewMoveToExercise(move: ReviewMove): CoachExercise {
  if (move.classification !== "Mistake" && move.classification !== "Blunder") {
    throw new Error("Only mistakes and blunders can be converted to review practice.");
  }
  new Chess(move.beforeFen);
  return {
    id: `review-practice-ply-${move.ply}`,
    lessonId: `review-practice-ply-${move.ply}`,
    category: "Review practice",
    title: `Find a stronger move for ply ${move.ply}`,
    explanation: "This exercise returns to the position before the selected review move. Compare your candidate with the original Stockfish analysis.",
    positionFen: move.beforeFen,
    question: `Find a better move than the played ${move.san}.`,
    mission: "Find a stronger move than the reviewed move.",
    visual: { squares: [], arrows: move.bestMoveUci ? [{ from: move.bestMoveUci.slice(0, 2), to: move.bestMoveUci.slice(2, 4) }] : [], replayMoves: move.variation },
    hints: [
      { kind: "squares", text: "Inspect the target squares in the reviewed engine line." },
      ...(move.bestMoveUci ? [{ kind: "arrow" as const, text: "Follow Stockfish's best-move arrow.", arrow: { from: move.bestMoveUci.slice(0, 2), to: move.bestMoveUci.slice(2, 4) } }] : []),
      { kind: "idea", text: "Compare your move with the stored Stockfish evaluation and principal variation." },
    ],
    reviewReference: {
      evaluation: move.beforeEvaluation,
      bestMoveUci: move.bestMoveUci,
      bestMoveSan: move.bestMoveSan,
      variation: [...move.variation],
      playedMoveSan: move.san,
    },
  };
}

export type VerifiedEngineLine = {
  fen: string;
  bestMoveSan: string | null;
  variation: string[];
};

export interface EngineExplanationService {
  explain(line: VerifiedEngineLine): string;
}

export class VerifiedPvExplanationService implements EngineExplanationService {
  explain(line: VerifiedEngineLine) {
    if (!line.bestMoveSan) return "Stockfish did not return a principal variation for this position.";
    const game = new Chess(line.fen);
    try {
      const move = game.move(line.bestMoveSan);
      const pieceNames: Record<string, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
      const action = move.flags.includes("k") || move.flags.includes("q")
        ? "castles"
        : move.san.includes("#")
          ? "delivers checkmate"
          : move.san.includes("+")
            ? "gives check"
            : move.captured
              ? `captures a ${pieceNames[move.captured]}`
              : move.piece === "p"
                ? `moves the pawn to ${move.to}`
                : `moves the ${pieceNames[move.piece]} to ${move.to}`;
      const continuation = line.variation.length > 0 ? line.variation.join(" ") : line.bestMoveSan;
      return `Stockfish's verified line starts ${move.san}: it ${action}. The returned principal variation is ${continuation}.`;
    } catch {
      return `Stockfish's returned principal variation is ${line.variation.join(" ") || line.bestMoveSan}.`;
    }
  }
}

export const engineExplanationService: EngineExplanationService = new VerifiedPvExplanationService();

export function assessCandidateMove(args: {
  candidateUci: string;
  bestMoveUci: string | null;
  mover: "w" | "b";
  referenceEvaluation: EngineEvaluation | null;
  candidateEvaluation: EngineEvaluation | null;
  toleranceCp?: number;
}): CandidateAssessment {
  const tolerance = args.toleranceCp ?? 40;
  if (args.bestMoveUci && args.candidateUci === args.bestMoveUci) {
    return {
      accepted: true,
      centipawnLoss: calculateCentipawnLoss(args.referenceEvaluation, args.candidateEvaluation, args.mover),
      reason: "engine-best",
    };
  }

  const mate = classifyMateTransition(args.referenceEvaluation, args.candidateEvaluation, args.mover);
  if (mate) {
    return { accepted: mate.classification !== "Blunder", centipawnLoss: null, reason: "mate-line" };
  }

  const centipawnLoss = calculateCentipawnLoss(args.referenceEvaluation, args.candidateEvaluation, args.mover);
  if (centipawnLoss === null) return { accepted: false, centipawnLoss: null, reason: "no-comparable-score" };
  return {
    accepted: centipawnLoss <= tolerance,
    centipawnLoss,
    reason: centipawnLoss <= tolerance ? "within-tolerance" : "outside-tolerance",
  };
}

export function nextHintIndex(currentIndex: number, hintCount: number) {
  if (hintCount <= 0) return -1;
  return Math.min(currentIndex + 1, hintCount - 1);
}

export type CoachProgress = {
  completedLessonIds: string[];
  attempts: number;
  successfulSolutions: number;
  hintUsage: number;
};

export type ProgressStorage = Pick<Storage, "getItem" | "setItem">;
export const COACH_PROGRESS_KEY = "chesslens:coach-progress:v1";
export const EMPTY_COACH_PROGRESS: CoachProgress = {
  completedLessonIds: [],
  attempts: 0,
  successfulSolutions: 0,
  hintUsage: 0,
};

export function parseCoachProgress(raw: string | null): CoachProgress {
  if (!raw) return { ...EMPTY_COACH_PROGRESS, completedLessonIds: [] };
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object") return { ...EMPTY_COACH_PROGRESS, completedLessonIds: [] };
    const candidate = data as Partial<CoachProgress>;
    return {
      completedLessonIds: Array.isArray(candidate.completedLessonIds) ? candidate.completedLessonIds.filter((id): id is string => typeof id === "string") : [],
      attempts: validCount(candidate.attempts),
      successfulSolutions: validCount(candidate.successfulSolutions),
      hintUsage: validCount(candidate.hintUsage),
    };
  } catch {
    return { ...EMPTY_COACH_PROGRESS, completedLessonIds: [] };
  }
}

export function loadCoachProgress(storage: ProgressStorage): CoachProgress {
  return parseCoachProgress(storage.getItem(COACH_PROGRESS_KEY));
}

export function saveCoachProgress(storage: ProgressStorage, progress: CoachProgress) {
  storage.setItem(COACH_PROGRESS_KEY, JSON.stringify(progress));
}

export function completeCoachLesson(progress: CoachProgress, lessonId: string): CoachProgress {
  return progress.completedLessonIds.includes(lessonId)
    ? progress
    : { ...progress, completedLessonIds: [...progress.completedLessonIds, lessonId] };
}

function validCount(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}
