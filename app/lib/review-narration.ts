import { Chess, type Move, type Square } from "chess.js";
import type { EngineEvaluation } from "./stockfish";
import type { ReviewMove } from "./game-review";

const pieceName: Record<string, string> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

export type VerifiedMoveFacts = {
  san: string;
  color: "w" | "b";
  givesCheck: boolean;
  checkmates: boolean;
  capturedPiece: string | null;
  capturedSquare: string | null;
  promotedTo: string | null;
  castled: boolean;
};

export type ReviewExplanation = {
  playedMove: VerifiedMoveFacts | null;
  bestMove: VerifiedMoveFacts | null;
  beforeEvaluation: EngineEvaluation | null;
  afterEvaluation: EngineEvaluation | null;
  centipawnLoss: number | null;
  classification: ReviewMove["classification"];
  legalVariation: string[];
  playedVariation: string[];
  opponentVariation: string[];
  engineFacts: string[];
  strategicInference: string;
  shortText: string;
  extendedText: string;
};

function verifyMove(fen: string, san: string | null): { facts: VerifiedMoveFacts; move: Move } | null {
  if (!san) return null;
  try {
    const game = new Chess(fen);
    const move = game.move(san);
    let capturedSquare = move.isCapture() ? move.to : null;
    if (move.isEnPassant()) capturedSquare = `${move.to[0]}${move.from[1]}` as Square;
    return {
      move,
      facts: {
        san: move.san,
        color: move.color,
        givesCheck: game.isCheck(),
        checkmates: game.isCheckmate(),
        capturedPiece: move.captured ? pieceName[move.captured] : null,
        capturedSquare,
        promotedTo: move.promotion ? pieceName[move.promotion] : null,
        castled: move.isKingsideCastle() || move.isQueensideCastle(),
      },
    };
  } catch {
    return null;
  }
}

function legalVariation(move: ReviewMove) {
  const game = new Chess(move.beforeFen);
  const line: string[] = [];
  for (const san of move.variation) {
    try {
      line.push(game.move(san).san);
    } catch {
      break;
    }
  }
  return line;
}

function legalLine(fen: string, sans: string[]) {
  const game = new Chess(fen);
  const line: string[] = [];
  for (const san of sans) {
    try { line.push(game.move(san).san); } catch { break; }
  }
  return line;
}

function scoreText(score: EngineEvaluation | null) {
  if (!score) return "unavailable";
  if (score.kind === "mate") return `mate in ${Math.abs(score.value)} for ${score.value > 0 ? "White" : "Black"}`;
  const pawns = score.value / 100;
  return `${pawns > 0 ? "+" : ""}${pawns.toFixed(2)} pawns for White`;
}

function evaluationFact(before: EngineEvaluation | null, after: EngineEvaluation | null) {
  if (!before || !after) return "Stockfish did not return scores for both positions.";
  if (before.kind === "cp" && after.kind === "cp") {
    const shift = after.value - before.value;
    if (!shift) return `The White-perspective score stayed at ${scoreText(after)}.`;
    return `The White-perspective score changed from ${scoreText(before)} to ${scoreText(after)} (${Math.abs(shift)} centipawns toward ${shift > 0 ? "White" : "Black"}).`;
  }
  return `Stockfish scored the positions ${scoreText(before)} and ${scoreText(after)}. Mate scores are not converted to centipawns.`;
}

function describeMove(facts: VerifiedMoveFacts | null, prefix: string) {
  if (!facts) return `${prefix} could not be verified as a legal move from the recorded position.`;
  const side = facts.color === "w" ? "White" : "Black";
  const details = [`${side} played ${facts.san}`];
  if (facts.capturedPiece) details.push(`capturing a ${facts.color === "w" ? "black" : "white"} ${facts.capturedPiece} on ${facts.capturedSquare}`);
  if (facts.promotedTo) details.push(`promoting to a ${facts.promotedTo}`);
  if (facts.castled) details.push("castling");
  if (facts.checkmates) details.push("delivering checkmate");
  else if (facts.givesCheck) details.push("giving check");
  return `${prefix}: ${details.join(" and ")}.`;
}

export function generateReviewExplanation(move: ReviewMove): ReviewExplanation {
  const played = verifyMove(move.beforeFen, move.san);
  const deep = move.deepAnalysis;
  const bestSan = deep?.bestMoveSan ?? move.bestMoveSan;
  const best = verifyMove(move.beforeFen, bestSan);
  const line = legalLine(move.beforeFen, deep?.bestVariation.length ? deep.bestVariation : move.variation);
  const playedLine = played ? legalLine(move.beforeFen, deep?.playedVariation ?? []) : [];
  const opponentLine = played ? legalLine(move.afterFen, deep?.opponentVariation ?? []) : [];
  const engineFacts = [describeMove(played?.facts ?? null, "Played move")];
  if (played?.facts.capturedPiece) engineFacts.push(`Verified material change: ${played.facts.color === "w" ? "White" : "Black"} captured a ${played.facts.capturedPiece} on ${played.facts.capturedSquare}.`);
  if (played?.facts.promotedTo) engineFacts.push(`Verified material change: a pawn promoted to a ${played.facts.promotedTo}.`);
  if (played?.facts.checkmates) engineFacts.push("Verified result: the played move checkmates the position.");
  else if (played?.facts.givesCheck) engineFacts.push("Verified board fact: the played move gives check.");
  if (played && !played.facts.checkmates) {
    const postMove = new Chess(move.afterFen);
    const attacker = postMove.turn();
    const attackedAndUndefended = postMove.board().flatMap((rank, rankIndex) => rank.flatMap((piece, fileIndex) => {
      if (!piece || piece.color === attacker) return [];
      const square = `${"abcdefgh"[fileIndex]}${8 - rankIndex}` as Square;
      if (!postMove.isAttacked(square, attacker) || postMove.isAttacked(square, piece.color)) return [];
      return [`${pieceName[piece.type]} on ${square}`];
    }));
    if (attackedAndUndefended.length) engineFacts.push(`After the move, the opponent attacks these pieces with no same-color defender on their square: ${[...new Set(attackedAndUndefended)].join(", ")}.`);
  }
  engineFacts.push(evaluationFact(move.beforeEvaluation, move.afterEvaluation));
  engineFacts.push(`Classification: ${move.classification}${move.centipawnLoss === null ? "; no centipawn loss reported" : `; ${move.centipawnLoss} centipawns lost from the mover's perspective`}.`);
  if (best) engineFacts.push(describeMove(best.facts, move.bestMoveSan === move.san ? "Stockfish top move matches the played move" : "Strongest Stockfish alternative"));
  else engineFacts.push("No legal strongest alternative was available in the recorded engine data.");
  if (line.length) engineFacts.push(`Verified engine continuation: ${line.join(", ")}.`);
  else engineFacts.push("Stockfish returned no legal principal variation for this position.");
  if (playedLine.length) engineFacts.push(`Forced played-move search from the same root: ${playedLine.join(", ")}.`);
  if (opponentLine.length) engineFacts.push(`Stockfish's best reply after the played move: ${opponentLine.join(", ")}.`);

  const consequence = deep?.bestEvaluation?.kind === "cp" && deep.playedEvaluation?.kind === "cp"
    ? `From the same position, Stockfish scored its best move ${scoreText(deep.bestEvaluation)} and the forced played move ${scoreText(deep.playedEvaluation)}; the difference is ${deep.centipawnLoss ?? "unavailable"} cp from the mover's perspective.`
    : deep?.bestEvaluation?.kind === "mate" || deep?.playedEvaluation?.kind === "mate"
      ? `From the same position, Stockfish returned mate scores for the best and/or forced played line. These are reported separately and not converted to centipawns.${deep.mateNote ? ` ${deep.mateNote}` : ""}`
      : evaluationFact(move.beforeEvaluation, move.afterEvaluation);
  const alternative = best && bestSan !== move.san ? `Stockfish's strongest alternative is ${best.move.san}.` : best ? `The played move matches Stockfish's top move, ${best.move.san}.` : "Stockfish's alternative could not be verified.";
  const lineText = line.length ? `The legal engine continuation is ${line.join(", ")}.` : "No legal engine continuation was returned.";
  const opponentText = opponentLine.length ? `After the played move, the engine's best reply is ${opponentLine[0]}.` : "The opponent reply was not established by a completed legal line.";
  const shortText = `${describeMove(played?.facts ?? null, "Played move")} ${consequence} ${alternative} ${opponentText}`;
  const strategicInference = "These verified facts do not establish why the engine prefers one move strategically. Treat the engine preference as an evaluation-based conclusion, not an inferred tactical story.";
  const extendedText = `${engineFacts.join(" ")} Strategic inference: ${strategicInference}`;

  return {
    playedMove: played?.facts ?? null,
    bestMove: best?.facts ?? null,
    beforeEvaluation: move.beforeEvaluation,
    afterEvaluation: move.afterEvaluation,
    centipawnLoss: move.centipawnLoss,
    classification: move.classification,
    legalVariation: line,
    playedVariation: playedLine,
    opponentVariation: opponentLine,
    engineFacts,
    strategicInference,
    shortText,
    extendedText,
  };
}

export function generateReviewNarration(move: ReviewMove) {
  return generateReviewExplanation(move).extendedText;
}
