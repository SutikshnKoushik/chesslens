import { Chess } from "chess.js";

export type LessonCategory = "Fundamentals" | "Tactics" | "Calculation" | "Opening Principles" | "Strategy" | "Endgames";

export type CoachVisual = {
  squares: string[];
  arrows?: Array<{ from: string; to: string }>;
  replayMoves?: string[];
};

export type CoachHint = {
  kind: "squares" | "arrow" | "idea";
  text: string;
  squares?: string[];
  arrow?: { from: string; to: string };
};

export type CoachLesson = {
  id: string;
  category: LessonCategory;
  title: string;
  difficulty: "Beginner";
  explanation: string;
  setupFen: string;
  setupMoves: string[];
  positionFen: string;
  question: string;
  mission: string;
  visual: CoachVisual;
  hints: CoachHint[];
};

type LessonSeed = Omit<CoachLesson, "positionFen"> & { setupFen?: string };

const standardFen = new Chess().fen();

const lessonSeeds: LessonSeed[] = [
  {
    id: "fundamentals-safe-development",
    category: "Fundamentals",
    title: "Choose a useful first move",
    difficulty: "Beginner",
    explanation: "Central pawns influence key squares and open lines for the bishops and queen.",
    setupFen: standardFen,
    setupMoves: [],
    question: "Which central pawn move will you play?",
    mission: "Play a move that challenges the center.",
    visual: { squares: ["d4", "e4", "d5", "e5"] },
    hints: [
      { kind: "squares", text: "Look at the four central squares.", squares: ["d4", "e4", "d5", "e5"] },
      { kind: "arrow", text: "Move a center pawn forward.", arrow: { from: "e2", to: "e4" } },
      { kind: "idea", text: "A central pawn move can occupy a central square and open a diagonal for a bishop." },
    ],
  },
  {
    id: "tactics-f7-pressure",
    category: "Tactics",
    title: "Look for a forcing move",
    difficulty: "Beginner",
    explanation: "The king's nearby defenders and attacked squares matter when considering checks.",
    setupFen: standardFen,
    setupMoves: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6"],
    question: "Can White give check?",
    mission: "Find a legal check for White.",
    visual: { squares: ["f7"], arrows: [{ from: "h5", to: "f7" }, { from: "c4", to: "f7" }] },
    hints: [
      { kind: "squares", text: "Inspect the king's nearby target square.", squares: ["f7"] },
      { kind: "arrow", text: "Trace the queen's diagonal toward f7.", arrow: { from: "h5", to: "f7" } },
      { kind: "idea", text: "Check the legal checks and the opponent's replies before choosing." },
    ],
  },
  {
    id: "calculation-candidate-line",
    category: "Calculation",
    title: "Calculate before you commit",
    difficulty: "Beginner",
    explanation: "Compare candidate moves by looking at legal replies in the resulting position.",
    setupFen: standardFen,
    setupMoves: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"],
    question: "Choose a move, then inspect the engine line.",
    mission: "Submit one candidate and review its continuation.",
    visual: { squares: [] },
    hints: [
      { kind: "squares", text: "Look for checks and captures first." },
      { kind: "arrow", text: "Develop the kingside knight.", arrow: { from: "g1", to: "f3" } },
      { kind: "idea", text: "After your move, use Stockfish's returned line to inspect a reply." },
    ],
  },
  {
    id: "opening-principles-center",
    category: "Opening Principles",
    title: "Support the center",
    difficulty: "Beginner",
    explanation: "Developing a minor piece can add pressure to the center.",
    setupFen: standardFen,
    setupMoves: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O", "Nf6"],
    question: "Which minor piece can White develop?",
    mission: "Develop a piece from its starting square.",
    visual: { squares: ["e4", "d5"], replayMoves: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O", "Nf6"] },
    hints: [
      { kind: "squares", text: "Notice the central squares occupied by pawns.", squares: ["e4", "d5"] },
      { kind: "arrow", text: "Bring a knight toward the center.", arrow: { from: "g1", to: "f3" } },
      { kind: "idea", text: "A developed piece can support central squares and open lines." },
    ],
  },
  {
    id: "strategy-improve-worst-piece",
    category: "Strategy",
    title: "Improve a piece",
    difficulty: "Beginner",
    explanation: "Look at the routes available to White's undeveloped pieces.",
    setupFen: standardFen,
    setupMoves: ["Nf3", "d5", "g3", "Nf6", "Bg2", "e6", "O-O", "Be7"],
    question: "Which piece can White improve?",
    mission: "Choose a legal move that improves a piece's activity.",
    visual: { squares: ["f3", "g2"], replayMoves: ["Nf3", "d5", "g3", "Nf6", "Bg2", "e6", "O-O", "Be7"] },
    hints: [
      { kind: "squares", text: "Inspect the squares occupied by White's developed pieces.", squares: ["f3", "g2"] },
      { kind: "arrow", text: "Consider a developing move for the queenside knight.", arrow: { from: "b1", to: "c3" } },
      { kind: "idea", text: "Compare legal destinations and choose a move that improves a piece's position." },
    ],
  },
  {
    id: "endgames-pawn-support",
    category: "Endgames",
    title: "Bring the king closer",
    difficulty: "Beginner",
    explanation: "The king can move toward the pawn's route; chess.js validates each legal step.",
    setupFen: "8/8/8/3k4/8/6K1/4P3/8 w - - 0 1",
    setupMoves: [],
    question: "Can the king step closer to the pawn?",
    mission: "Move the king toward the pawn before advancing it.",
    visual: { squares: ["f3", "e3"], arrows: [{ from: "g3", to: "f3" }] },
    hints: [
      { kind: "squares", text: "Trace nearby squares on the king's route to the pawn.", squares: ["f3", "e3"] },
      { kind: "arrow", text: "Consider the legal step toward e-file.", arrow: { from: "g3", to: "f3" } },
      { kind: "idea", text: "In this position, the king can approach the pawn's route. Check legality before moving." },
    ],
  },
];

function buildLesson(seed: LessonSeed): CoachLesson {
  const replay = new Chess(seed.setupFen);
  for (const san of seed.setupMoves) {
    if (!replay.move(san)) throw new Error(`Invalid setup move ${san} in lesson ${seed.id}.`);
  }
  return { ...seed, positionFen: replay.fen() };
}

export const COACH_LESSONS: CoachLesson[] = lessonSeeds.map(buildLesson);
export const LESSON_CATEGORIES: LessonCategory[] = ["Fundamentals", "Tactics", "Calculation", "Opening Principles", "Strategy", "Endgames"];

export function validateCoachLessons(lessons: CoachLesson[] = COACH_LESSONS) {
  const ids = new Set<string>();
  for (const lesson of lessons) {
    if (ids.has(lesson.id)) throw new Error(`Duplicate lesson id: ${lesson.id}`);
    ids.add(lesson.id);
    const replay = new Chess(lesson.setupFen);
    for (const san of lesson.setupMoves) {
      const move = replay.move(san);
      if (!move) throw new Error(`Illegal setup sequence in lesson ${lesson.id}: ${san}`);
    }
    if (replay.fen() !== lesson.positionFen) throw new Error(`Position mismatch in lesson ${lesson.id}.`);
    for (const square of lesson.visual.squares) {
      if (!/^[a-h][1-8]$/.test(square)) throw new Error(`Invalid visual square ${square} in lesson ${lesson.id}.`);
    }
    for (const arrow of [...(lesson.visual.arrows ?? []), ...lesson.hints.flatMap((hint) => hint.arrow ? [hint.arrow] : [])]) {
      if (!/^[a-h][1-8]$/.test(arrow.from) || !/^[a-h][1-8]$/.test(arrow.to)) throw new Error(`Invalid visual arrow in lesson ${lesson.id}.`);
    }
    if (lesson.visual.replayMoves?.length) {
      const demo = new Chess();
      for (const san of lesson.visual.replayMoves) {
        if (!demo.move(san)) throw new Error(`Illegal visual demonstration move ${san} in lesson ${lesson.id}.`);
      }
    }
  }
  return true;
}

validateCoachLessons();
