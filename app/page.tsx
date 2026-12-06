"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Chess, type Square } from "chess.js";
import { CoachPanel, type CoachPanelStatus } from "./components/CoachPanel";
import { ReviewCoachPanel } from "./components/ReviewCoachPanel";
import { WorkspaceTabPanel, WorkspaceTabs } from "./components/WorkspaceTabs";
import { assessCandidateMove, completeCoachLesson, EMPTY_COACH_PROGRESS, engineExplanationService, lessonToExercise, loadCoachProgress, nextHintIndex, proposeCoachMove, reviewMoveToExercise, saveCoachProgress, type CoachCandidateMove, type CoachExercise, type CoachProgress } from "./lib/coach";
import { COACH_LESSONS, type CoachLesson } from "./lib/coach-lessons";
import { applyCriticalMoveAnalyses, classifyCriticalOutcome, createPositionSequence, createReviewReport, DEFAULT_REVIEW_DEPTH, DEFAULT_REVIEW_THRESHOLDS, findCriticalReviewMovePlies, getInitialFen, replayToPly, type CriticalMoveAnalysis, type MoveClassification, type ReviewReport, type ReviewThresholds } from "./lib/game-review";
import { DEFAULT_REVIEW_PROFILE, resolveSearchBudget, REVIEW_PROFILES, toGoCommand, type ReviewProfileId } from "./lib/analysis-profiles";
import { StockfishUciAdapter, type EngineAnalysis, type EngineSnapshot } from "./lib/stockfish";
import { buildVerifiedReviewLine, calculateChessLensAccuracy, clampReviewPly, createImportedGameContext, filterReviewMoves, getPlaybackAction, getReviewKeyMoments, getSideMoveStatistics, nextReviewPly, scheduleReviewPlaybackStep, setImportedPlayerSide, type ImportedGameContext, type ReviewMoveFilter, type ReviewPlayerSide } from "./lib/review-controls";
import { generateReviewExplanation } from "./lib/review-narration";
import { deduplicateSpeechVoices, getSpeechSynthesisPort, getSpeechVoiceKey, ReviewSpeechController, type SpeechUiStatus } from "./lib/review-speech";

type PromotionChoice = "q" | "r" | "b" | "n";
type WorkspaceView = "board" | "review" | "coach";
type ReviewUiStatus = "idle" | "running" | "complete" | "cancelled" | "error";
type ReviewStage = "highlights" | "guided";

const files = "abcdefgh";
const pieceGlyph: Record<string, string> = {
  wk: "♔", wq: "♕", wr: "♖", wb: "♗", wn: "♘", wp: "♙",
  bk: "♚", bq: "♛", br: "♜", bb: "♝", bn: "♞", bp: "♟",
};

function squareName(row: number, col: number): Square {
  return `${files[col]}${8 - row}` as Square;
}

function movePairs(sans: string[]) {
  const pairs: Array<{ number: number; white?: string; black?: string }> = [];
  for (let i = 0; i < sans.length; i += 2) {
    pairs.push({ number: Math.floor(i / 2) + 1, white: sans[i], black: sans[i + 1] });
  }
  return pairs;
}

function reviewEvaluationText(evaluation: { kind: "cp" | "mate"; value: number } | null | undefined) {
  if (!evaluation) return "—";
  if (evaluation.kind === "mate") return `${evaluation.value > 0 ? "+" : evaluation.value < 0 ? "−" : ""}M${Math.abs(evaluation.value)}`;
  return `${evaluation.value > 0 ? "+" : evaluation.value < 0 ? "−" : ""}${(Math.abs(evaluation.value) / 100).toFixed(2)}`;
}

function getMoveArrow(fen: string, san: string | null | undefined) {
  if (!san) return null;
  try {
    const move = new Chess(fen).move(san);
    return { from: move.from, to: move.to };
  } catch {
    return null;
  }
}

function EvaluationGraph({ evaluations, selectedPly }: { evaluations: ReviewReport["positionEvaluations"]; selectedPly?: number | null }) {
  const width = 800;
  const height = 220;
  const left = 34;
  const right = width - 20;
  const xFor = (index: number) => evaluations.length <= 1 ? width / 2 : left + (index / (evaluations.length - 1)) * (right - left);
  const yFor = (value: number) => height / 2 - (Math.max(-600, Math.min(600, value)) / 600) * 76;
  const paths: string[] = [];
  let path = "";
  evaluations.forEach((evaluation, index) => {
    if (!evaluation || evaluation.kind !== "cp") {
      if (path) paths.push(path);
      path = "";
      return;
    }
    path += `${path ? " L" : "M"}${xFor(index)} ${yFor(evaluation.value)}`;
  });
  if (path) paths.push(path);

  return <div className="review-graph-wrap">
    <div className="review-graph-labels"><span>White advantage</span><span>Even</span><span>Black advantage</span></div>
    <svg className="review-graph" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Evaluation graph, positive values favor White and negative values favor Black">
      <line x1={left} x2={right} y1={height / 2} y2={height / 2} className="graph-zero" />
      <line x1={left} x2={right} y1={height / 2 - 76} y2={height / 2 - 76} className="graph-boundary" />
      <line x1={left} x2={right} y1={height / 2 + 76} y2={height / 2 + 76} className="graph-boundary" />
      {paths.map((d, index) => <path key={index} d={d} className="graph-line" />)}
      {selectedPly !== undefined && selectedPly !== null && <line className="graph-current-position" x1={xFor(selectedPly)} x2={xFor(selectedPly)} y1="10" y2={height - 10} />}
      {evaluations.map((evaluation, index) => evaluation && <g key={index}>
        <circle cx={xFor(index)} cy={evaluation.kind === "mate" ? (evaluation.value >= 0 ? 18 : height - 18) : yFor(evaluation.value)} r={evaluation.kind === "mate" ? 6 : 3.5} className={evaluation.kind === "mate" ? "graph-mate-point" : "graph-point"} />
        <title>{`Position ${index}: ${reviewEvaluationText(evaluation)}${evaluation.kind === "mate" ? " (mate score, separate from pawn scale)" : ""}`}</title>
      </g>)}
    </svg>
    <div className="review-graph-axis"><span>Start</span><span>{evaluations.length - 1} plies</span></div>
    <small>Centipawn values are shown in pawns and clipped at ±6. Mate scores use separate markers.</small>
  </div>;
}

export default function HomePage() {
  const gameRef = useRef(new Chess());
  const coachGameRef = useRef(new Chess(COACH_LESSONS[0].positionFen));
  const engineRef = useRef<StockfishUciAdapter | null>(null);
  const speechControllerRef = useRef<ReviewSpeechController | null>(null);
  const reviewRunIdRef = useRef(0);
  const benchmarkRunIdRef = useRef(0);
  const reviewAlternativeRunIdRef = useRef(0);
  const coachRunIdRef = useRef(0);
  const importRef = useRef<HTMLTextAreaElement>(null);
  const [, setRevision] = useState(0);
  const [selected, setSelected] = useState<Square | null>(null);
  const [promotionMove, setPromotionMove] = useState<{ from: Square; to: Square } | null>(null);
  const [pgnInput, setPgnInput] = useState("");
  const [showImport, setShowImport] = useState(false);
  const [notice, setNotice] = useState("Select a piece, then choose a highlighted square.");
  const [activeTab, setActiveTab] = useState<"moves" | "engine" | "coach-notes">("moves");
  const [reviewWorkspaceTab, setReviewWorkspaceTab] = useState<"coach" | "moves" | "engine" | "statistics">("coach");
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>("board");
  const [engineEnabled, setEngineEnabled] = useState(true);
  const [engineRequest, setEngineRequest] = useState(0);
  const [engine, setEngine] = useState<EngineSnapshot>({ status: "loading", analysis: null, error: null, profile: "lite", loadingProgress: null });
  const [review, setReview] = useState<ReviewReport | null>(null);
  const [reviewStatus, setReviewStatus] = useState<ReviewUiStatus>("idle");
  const [reviewProgress, setReviewProgress] = useState({ phase: "scan" as "scan" | "critical", completed: 0, total: 0 });
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [benchmarkStatus, setBenchmarkStatus] = useState<"idle" | "running" | "complete" | "cancelled" | "error">("idle");
  const [benchmarkResult, setBenchmarkResult] = useState<{ nodes: number; timeMs: number; nodesPerSecond: number } | null>(null);
  const [reviewSelectedPly, setReviewSelectedPly] = useState<number | null>(null);
  const [reviewStage, setReviewStage] = useState<ReviewStage>("highlights");
  const [reviewProfileId, setReviewProfileId] = useState<ReviewProfileId>(DEFAULT_REVIEW_PROFILE);
  const [reviewScanBudget, setReviewScanBudget] = useState(REVIEW_PROFILES[0].scanBudget);
  const [reviewAlternatives, setReviewAlternatives] = useState<EngineAnalysis["alternatives"]>([]);
  const [reviewAlternativeStatus, setReviewAlternativeStatus] = useState<"idle" | "running" | "complete" | "cancelled" | "error">("idle");
  const [reviewPlaying, setReviewPlaying] = useState(false);
  const [reviewSpeed, setReviewSpeed] = useState(1);
  const [reviewMoveFilter, setReviewMoveFilter] = useState<ReviewMoveFilter>("both-sides");
  const [guidedSideFilter, setGuidedSideFilter] = useState<ReviewPlayerSide>("both");
  const [importedGameContext, setImportedGameContext] = useState<ImportedGameContext | null>(null);
  const [sidePromptOpen, setSidePromptOpen] = useState(false);
  const [autoNarration, setAutoNarration] = useState(false);
  const [speechAvailable, setSpeechAvailable] = useState(false);
  const [speechStatus, setSpeechStatus] = useState<SpeechUiStatus>("idle");
  const [speechRate, setSpeechRate] = useState(1);
  const [speechVoices, setSpeechVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [speechVoiceURI, setSpeechVoiceURI] = useState("");
  const [reviewBoardFen, setReviewBoardFen] = useState<string | null>(null);
  const [reviewRetryFen, setReviewRetryFen] = useState<string | null>(null);
  const [reviewRetryMode, setReviewRetryMode] = useState(false);
  const [reviewRetryAttempt, setReviewRetryAttempt] = useState<string | null>(null);
  const [reviewDemoPositions, setReviewDemoPositions] = useState<string[]>([]);
  const [reviewDemoLine, setReviewDemoLine] = useState<string[]>([]);
  const [reviewDemoPly, setReviewDemoPly] = useState(0);
  const [reviewExplainMore, setReviewExplainMore] = useState(false);
  const [reviewShowIdea, setReviewShowIdea] = useState(false);
  const [reviewThresholds, setReviewThresholds] = useState<ReviewThresholds>({ ...DEFAULT_REVIEW_THRESHOLDS });
  const [selectedLessonId, setSelectedLessonId] = useState(COACH_LESSONS[0].id);
  const [coachExercise, setCoachExercise] = useState<CoachExercise | null>(lessonToExercise(COACH_LESSONS[0]));
  const [coachCandidate, setCoachCandidate] = useState<CoachCandidateMove | null>(null);
  const [coachCandidateAccepted, setCoachCandidateAccepted] = useState<boolean | null>(null);
  const [coachStatus, setCoachStatus] = useState<CoachPanelStatus>("idle");
  const [coachFeedback, setCoachFeedback] = useState<string | null>(null);
  const [coachEngineLine, setCoachEngineLine] = useState<string | null>(null);
  const [coachVariation, setCoachVariation] = useState<string[]>([]);
  const [coachDemoPositions, setCoachDemoPositions] = useState<string[]>([]);
  const [coachDemoPly, setCoachDemoPly] = useState(0);
  const [coachExplanation, setCoachExplanation] = useState<string | null>(null);
  const [coachSolution, setCoachSolution] = useState<string | null>(null);
  const [coachSolutionRevealed, setCoachSolutionRevealed] = useState(false);
  const [coachSolutionPlayed, setCoachSolutionPlayed] = useState(false);
  const [coachHintIndex, setCoachHintIndex] = useState(-1);
  const [coachProgress, setCoachProgress] = useState<CoachProgress>({ ...EMPTY_COACH_PROGRESS, completedLessonIds: [] });
  const [coachProgressLoaded, setCoachProgressLoaded] = useState(false);

  const game = workspaceView === "coach"
    ? coachDemoPositions.length ? new Chess(coachDemoPositions[coachDemoPly]) : coachGameRef.current
    : workspaceView === "review" && reviewStage === "guided"
      ? new Chess(reviewDemoPositions.length ? reviewDemoPositions[reviewDemoPly] : reviewRetryFen ?? reviewBoardFen ?? gameRef.current.fen())
      : gameRef.current;
  const fen = game.fen();
  const board = game.board();
  const history = game.history({ verbose: true });
  const sanHistory = game.history();
  const lastMove = history[history.length - 1];
  const legalFromSelected = useMemo(() => {
    if (!selected) return [];
    return game.moves({ square: selected, verbose: true });
    // The revision forces this component to re-render after the mutable Chess instance changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, game, history.length]);
  const legalTargets = new Set(legalFromSelected.map((move) => move.to));
  const moveList = movePairs(sanHistory);

  let status = game.turn() === "w" ? "White to move" : "Black to move";
  if (game.isCheckmate()) status = `Checkmate — ${game.turn() === "w" ? "Black" : "White"} wins`;
  else if (game.isStalemate()) status = "Draw — stalemate";
  else if (game.isDraw()) status = "Draw — game drawn";
  else if (game.isCheck()) status += " · Check";
  const gameOver = game.isGameOver();

  useEffect(() => {
    const adapter = new StockfishUciAdapter(setEngine);
    engineRef.current = adapter;
    return () => {
      adapter.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("view") === "coach") setWorkspaceView("coach");
  }, []);

  useEffect(() => {
    try {
      setCoachProgress(loadCoachProgress(window.localStorage));
    } catch {
      setCoachProgress({ ...EMPTY_COACH_PROGRESS, completedLessonIds: [] });
    }
    setCoachProgressLoaded(true);
  }, []);

  useEffect(() => {
    if (!coachProgressLoaded) return;
    try {
      saveCoachProgress(window.localStorage, coachProgress);
    } catch {
      // Progress remains available in memory when local storage is disabled or full.
    }
  }, [coachProgress, coachProgressLoaded]);

  useEffect(() => {
    const adapter = engineRef.current;
    if (!adapter) return;
    if (workspaceView !== "board") return;
    if (!engineEnabled) {
      adapter.stop();
      return;
    }
    adapter.start("lite");
    const timeout = window.setTimeout(() => adapter.analyze(fen), 220);
    return () => window.clearTimeout(timeout);
  }, [fen, engineEnabled, engineRequest, workspaceView]);

  useEffect(() => {
    if (!reviewPlaying || !review || workspaceView !== "review") return;
    const currentPly = clampReviewPly(reviewSelectedPly ?? 0, review.moves.length);
    if (currentPly >= review.moves.length) {
      setReviewPlaying(false);
      return;
    }
    return scheduleReviewPlaybackStep(() => {
      const nextPly = nextReviewPly(currentPly, review.moves.length, 1);
      const replay = new Chess(review.initialFen);
      review.moves.slice(0, nextPly).forEach((move) => replay.move(move.san));
      gameRef.current = replay;
      if (reviewStage === "guided") setReviewBoardFen(review.moves[nextPly - 1]?.beforeFen ?? review.initialFen);
      setReviewSelectedPly(nextPly || null);
      setRevision((value) => value + 1);
      setSelected(null);
      if (nextPly >= review.moves.length) setReviewPlaying(false);
    }, 850 / reviewSpeed, window);
  }, [reviewPlaying, review, reviewSelectedPly, reviewSpeed, reviewStage, workspaceView]);

  useEffect(() => {
    if (workspaceView !== "review" || !review) setReviewPlaying(false);
  }, [workspaceView, review]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const isTyping = target instanceof HTMLElement && (target.isContentEditable || Boolean(target.closest("input, textarea, select, [contenteditable='true']")));
      const isTabNavigation = target instanceof HTMLElement && Boolean(target.closest("[role='tablist']"));
      const action = getPlaybackAction(event.key, isTyping, isTabNavigation);
      if (!action || workspaceView !== "review" || !review || sidePromptOpen) return;
      if (action === "toggle") {
        event.preventDefault();
        toggleReviewPlayback();
        return;
      }
      event.preventDefault();
      setReviewPlaying(false);
      const current = reviewSelectedPly ?? 0;
      const targetPly = action === "previous" ? nextReviewPly(current, review.moves.length, -1)
        : action === "next" ? nextReviewPly(current, review.moves.length, 1)
          : action === "start" ? 0 : review.moves.length;
      jumpToReviewPly(targetPly);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [workspaceView, review, reviewSelectedPly, reviewPlaying, sidePromptOpen]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof SpeechSynthesisUtterance === "undefined") return;
    const synthesisPort = getSpeechSynthesisPort(window);
    if (!synthesisPort) return;
    const synthesis = window.speechSynthesis;
    const controller = new ReviewSpeechController(synthesisPort, (text) => new SpeechSynthesisUtterance(text));
    const previousVoicesChanged = synthesis.onvoiceschanged;
    speechControllerRef.current = controller;
    setSpeechAvailable(true);
    const updateVoices = () => setSpeechVoices(deduplicateSpeechVoices(synthesis.getVoices()));
    updateVoices();
    synthesis.onvoiceschanged = updateVoices;
    return () => {
      controller.stop();
      speechControllerRef.current = null;
      if (synthesis.onvoiceschanged === updateVoices) synthesis.onvoiceschanged = previousVoicesChanged;
    };
  }, []);

  useEffect(() => {
    const controller = speechControllerRef.current;
    if (!controller) return;
    const move = review?.moves.find((item) => item.ply === reviewSelectedPly) ?? null;
    const narration = move ? generateReviewExplanation(move)[reviewExplainMore ? "extendedText" : "shortText"] : null;
    if (workspaceView !== "review" || reviewStage !== "guided" || !autoNarration || !move || !narration) {
      controller.stop();
      setSpeechStatus("idle");
      return;
    }
    const voice = speechVoices.find((item) => getSpeechVoiceKey(item) === speechVoiceURI) ?? null;
    controller.speak(narration, {
      rate: speechRate,
      voice,
      onStart: () => setSpeechStatus("speaking"),
      onEnd: () => setSpeechStatus("idle"),
      onError: () => setSpeechStatus("unavailable"),
    });
    return () => controller.stop();
  }, [workspaceView, reviewStage, autoNarration, review, reviewSelectedPly, reviewExplainMore, speechRate, speechVoices, speechVoiceURI]);

  const engineStatusText: Record<EngineSnapshot["status"], string> = {
    loading: "Loading engine",
    ready: "Ready",
    analyzing: "Analyzing",
    stopped: "Stopped",
    error: "Engine unavailable",
  };
  const analysis = engine.analysis;
  const evaluationText = analysis?.evaluation
    ? analysis.evaluation.kind === "mate"
      ? `${analysis.evaluation.value > 0 ? "+" : ""}M${analysis.evaluation.value}`
      : `${analysis.evaluation.value > 0 ? "+" : analysis.evaluation.value < 0 ? "−" : ""}${(Math.abs(analysis.evaluation.value) / 100).toFixed(2)}`
    : "—";
  const variationTurn = fen.split(" ")[1];
  const variationMoveNumber = Number(fen.split(" ")[5] ?? 1);
  const variationText = analysis?.variation.map((san, index) => {
    const blackMove = (variationTurn === "b" ? index % 2 === 0 : index % 2 === 1);
    const moveNumber = variationMoveNumber + Math.floor((index + (variationTurn === "b" ? 1 : 0)) / 2);
    return `${blackMove ? `${moveNumber}... ` : `${moveNumber}. `}${san}`;
  }).join(" ") ?? "";
  const selectedReviewMove = review?.moves.find((move) => move.ply === reviewSelectedPly) ?? null;
  const selectedReviewExplanation = selectedReviewMove ? generateReviewExplanation(selectedReviewMove) : null;
  const visibleReviewMoves = review ? filterReviewMoves(review.moves, importedGameContext?.playerSide ?? null, reviewMoveFilter) : [];
  const guidedVisibleMoves = review ? guidedSideFilter === "both" ? review.moves : review.moves.filter((move) => move.color === (guidedSideFilter === "white" ? "w" : "b")) : [];
  const visibleReviewCounts: Record<MoveClassification, number> = { Best: 0, Good: 0, Inaccuracy: 0, Mistake: 0, Blunder: 0 };
  visibleReviewMoves.forEach((move) => { visibleReviewCounts[move.classification] += 1; });
  const whiteStatistics = review ? getSideMoveStatistics(review.moves, "white") : null;
  const blackStatistics = review ? getSideMoveStatistics(review.moves, "black") : null;
  const selectedPlayerStatistics = importedGameContext?.playerSide === "white" ? whiteStatistics : importedGameContext?.playerSide === "black" ? blackStatistics : null;
  const reviewNarration = selectedReviewExplanation ? reviewExplainMore ? selectedReviewExplanation.extendedText : selectedReviewExplanation.shortText : null;
  const reviewAccuracy = review ? calculateChessLensAccuracy(review.moves) : null;
  const reviewKeyMoments = review ? getReviewKeyMoments(review.moves) : [];
  const nextKeyMove = getReviewKeyMoments(guidedVisibleMoves).find((move) => move.ply > (reviewSelectedPly ?? 0));
  const reviewHeaders = useMemo(() => {
    const source = new Chess();
    try { source.loadPgn(review?.sourcePgn ?? importedGameContext?.sourcePgn ?? gameRef.current.pgn()); } catch { /* Use the generic player labels when PGN metadata is unavailable. */ }
    const headers = source.getHeaders();
    const playerName = (name: string | undefined, fallback: string) => name && name !== "?" ? name : fallback;
    return { white: playerName(headers.White, "White"), black: playerName(headers.Black, "Black") };
  }, [review?.sourcePgn, importedGameContext?.sourcePgn]);
  const guidedEvaluation = review && review.positionEvaluations[Math.max(0, (reviewSelectedPly ?? 1) - 1)];
  const activeCoachHint = (coachExercise?.hints ?? [])[coachHintIndex];
  const coachHintArrow = coachHintIndex >= 1
    ? [...(coachExercise?.hints.slice(0, coachHintIndex + 1) ?? [])].reverse().find((hint) => hint.arrow)?.arrow
    : undefined;
  let coachSolutionArrow: { from: Square; to: Square } | undefined;
  if (workspaceView === "coach" && coachSolutionRevealed && coachSolution && coachExercise) {
    try {
      const solutionMove = new Chess(coachExercise.positionFen).move(coachSolution);
      coachSolutionArrow = { from: solutionMove.from, to: solutionMove.to };
    } catch { /* An unavailable or malformed engine move is never drawn. */ }
  }
  const visualArrows = coachSolutionArrow
    ? [coachSolutionArrow]
    : coachHintIndex >= 1 && coachExercise?.visual.arrows?.length
      ? coachExercise.visual.arrows as Array<{ from: Square; to: Square }>
      : coachHintArrow ? [coachHintArrow as { from: Square; to: Square }] : [];
  const reviewPlayedArrow = workspaceView === "review" && reviewStage === "guided" && selectedReviewMove && !reviewDemoPositions.length && !reviewRetryAttempt
    ? getMoveArrow(selectedReviewMove.beforeFen, selectedReviewMove.san)
    : null;
  const reviewBestArrow = workspaceView === "review" && reviewStage === "guided" && selectedReviewMove && !reviewDemoPositions.length && !reviewRetryAttempt
    ? getMoveArrow(selectedReviewMove.beforeFen, selectedReviewExplanation?.bestMove?.san)
    : null;
  const reviewAttemptArrow = workspaceView === "review" && reviewStage === "guided" && selectedReviewMove && reviewRetryAttempt
    ? getMoveArrow(selectedReviewMove.beforeFen, reviewRetryAttempt)
    : null;
  let reviewDemoArrow: { from: Square; to: Square } | null = null;
  if (workspaceView === "review" && reviewStage === "guided" && reviewDemoPositions.length && reviewDemoLine.length) {
    const arrowPly = reviewDemoPly < reviewDemoLine.length ? reviewDemoPly : reviewDemoPly - 1;
    reviewDemoArrow = getMoveArrow(reviewDemoPositions[arrowPly], reviewDemoLine[arrowPly]);
  }
  const reviewDangerSquares = new Set<string>();
  if (workspaceView === "review" && reviewStage === "guided" && selectedReviewExplanation?.playedMove && !reviewDemoPositions.length && !reviewRetryAttempt) {
    const playedFacts = selectedReviewExplanation.playedMove;
    if (playedFacts.capturedSquare) reviewDangerSquares.add(playedFacts.capturedSquare);
    if (playedFacts.givesCheck && selectedReviewMove) {
      const after = new Chess(selectedReviewMove.afterFen);
      const checkedColor = after.turn();
      after.board().forEach((row, rowIndex) => row.forEach((piece, colIndex) => {
        if (piece?.type === "k" && piece.color === checkedColor) reviewDangerSquares.add(squareName(rowIndex, colIndex));
      }));
    }
  }

  function invalidateGameReview() {
    reviewRunIdRef.current += 1;
    engineRef.current?.cancelReview();
    setReviewPlaying(false);
    speechControllerRef.current?.stop();
    setSpeechStatus("idle");
    setReview(null);
    setReviewSelectedPly(null);
    setReviewProgress({ phase: "scan", completed: 0, total: 0 });
    setReviewStatus("idle");
    setReviewError(null);
  }

  async function analyzeGameReview() {
    const sourceGame = new Chess();
    try {
      if (review?.sourcePgn) sourceGame.loadPgn(review.sourcePgn);
      else sourceGame.loadPgn(gameRef.current.pgn());
    } catch {
      sourceGame.loadPgn(gameRef.current.pgn());
    }
    const gameHistory = sourceGame.history({ verbose: true });
    if (gameHistory.length === 0) {
      setReviewStatus("error");
      setReviewError("Play or import at least one move before reviewing the game.");
      return;
    }
    const initialFen = getInitialFen(sourceGame);
    const positions = createPositionSequence(gameHistory, initialFen);
    const sourcePgn = sourceGame.pgn();
    const runId = ++reviewRunIdRef.current;
    setReview(null);
    setReviewSelectedPly(null);
    setReviewError(null);
    setReviewStatus("running");
    const selectedProfile = REVIEW_PROFILES.find((item) => item.id === reviewProfileId) ?? REVIEW_PROFILES[0];
    const budgets = resolveSearchBudget(selectedProfile, reviewScanBudget);
    setReviewProgress({ phase: "scan", completed: 0, total: positions.length });
    try {
      const adapter = engineRef.current;
      if (!adapter) throw new Error("The Stockfish worker is not ready yet.");
      adapter.start(selectedProfile.engine);
      const scanResult = await adapter.reviewSequence(positions.map((fen) => ({ fen, goCommand: toGoCommand(budgets.scan) })), (completed, total) => {
        if (reviewRunIdRef.current === runId) setReviewProgress({ phase: "scan", completed, total });
      });
      if (reviewRunIdRef.current !== runId) return;
      if (scanResult.status === "cancelled") {
        setReviewStatus("cancelled");
        return;
      }
      if (scanResult.status === "error") {
        setReviewStatus("error");
        setReviewError(scanResult.error ?? "Stockfish could not complete the quick scan.");
        return;
      }
      const analyses: EngineAnalysis[] = scanResult.analyses.map((item, index) => item ?? {
        fen: positions[index], depth: 0, evaluation: null,
        bestMove: null, bestMoveSan: null, from: null, to: null, variation: [], nodes: null, timeMs: null,
      });
      let report = createReviewReport({
        sourcePgn,
        initialFen,
        history: gameHistory,
        analyses,
        depth: Math.max(0, ...analyses.map((analysis) => analysis.depth)),
        thresholds: { ...reviewThresholds },
        profileId: selectedProfile.id,
        scanBudget: budgets.scan,
        criticalBudget: budgets.critical,
      });
      const criticalPlies = findCriticalReviewMovePlies(gameHistory, report);
      const criticalRequests = criticalPlies.flatMap((ply) => {
        const move = gameHistory[ply - 1];
        const reviewed = report.moves[ply - 1];
        return [
          { fen: reviewed.beforeFen, goCommand: toGoCommand(budgets.critical) },
          { fen: reviewed.beforeFen, goCommand: `${toGoCommand(budgets.critical)} searchmoves ${move.lan}` },
          { fen: reviewed.afterFen, goCommand: toGoCommand(budgets.critical) },
        ];
      });
      if (criticalRequests.length > 0) {
        setReviewProgress({ phase: "critical", completed: 0, total: criticalRequests.length });
        const criticalResult = await adapter.reviewSequence(criticalRequests, (completed, total) => {
          if (reviewRunIdRef.current === runId) setReviewProgress({ phase: "critical", completed, total });
        });
        if (reviewRunIdRef.current !== runId) return;
        if (criticalResult.status === "cancelled") {
          setReviewStatus("cancelled");
          return;
        }
        if (criticalResult.status === "error") {
          setReviewStatus("error");
          setReviewError(criticalResult.error ?? "Stockfish could not complete critical-move analysis.");
          return;
        }
        const critical: Record<number, CriticalMoveAnalysis> = {};
        criticalPlies.forEach((ply, index) => {
          const move = gameHistory[ply - 1];
          const best = criticalResult.analyses[index * 3];
          const forced = criticalResult.analyses[index * 3 + 1];
          const opponent = criticalResult.analyses[index * 3 + 2];
          const forcedIsLegalRoot = forced?.bestMove === move.lan;
          const outcome = classifyCriticalOutcome({
            bestEvaluation: best?.evaluation ?? null,
            playedEvaluation: forcedIsLegalRoot ? forced?.evaluation ?? null : null,
            bestMoveMatchesPlayed: best?.bestMove === move.lan,
            mover: move.color,
            thresholds: reviewThresholds,
          });
          critical[ply] = {
            bestEvaluation: best?.evaluation ?? null,
            bestMoveUci: best?.bestMove ?? null,
            bestMoveSan: best?.bestMoveSan ?? null,
            bestVariation: best?.variation ?? [],
            playedEvaluation: forcedIsLegalRoot ? forced?.evaluation ?? null : null,
            playedVariation: forcedIsLegalRoot ? forced?.variation ?? [] : [],
            opponentEvaluation: opponent?.evaluation ?? null,
            opponentBestMoveSan: opponent?.bestMoveSan ?? null,
            opponentVariation: opponent?.variation ?? [],
            bestNodes: best?.nodes ?? null,
            bestTimeMs: best?.timeMs ?? null,
            centipawnLoss: outcome.centipawnLoss,
            classification: outcome.classification,
            mateNote: outcome.mateNote,
          };
        });
        report = applyCriticalMoveAnalyses(report, critical);
      }
      if (reviewRunIdRef.current !== runId) return;
      setReview(report);
      setReviewStage("highlights");
      setReviewDemoPositions([]);
      setReviewDemoLine([]);
      setReviewBoardFen(null);
      const reportMoves = filterReviewMoves(report.moves, importedGameContext?.playerSide ?? null, reviewMoveFilter);
      setReviewSelectedPly(reportMoves[0]?.ply ?? null);
      setReviewStatus("complete");
      if (reportMoves[0]) {
        const firstMovePosition = new Chess(report.initialFen);
        reportMoves[0].ply && report.moves.slice(0, reportMoves[0].ply).forEach((move) => firstMovePosition.move(move.san));
        gameRef.current = firstMovePosition;
        refresh(`Showing position after ${reportMoves[0].san}.`);
      }
    } catch (error) {
      if (reviewRunIdRef.current !== runId) return;
      setReviewStatus("error");
      setReviewError(error instanceof Error ? error.message : "Could not build the game review.");
    }
  }

  function cancelGameReview() {
    reviewRunIdRef.current += 1;
    engineRef.current?.cancelReview();
    setReviewStatus("cancelled");
  }

  async function benchmarkSelectedEngine() {
    if (reviewStatus === "running" || benchmarkStatus === "running") return;
    const profile = REVIEW_PROFILES.find((item) => item.id === reviewProfileId) ?? REVIEW_PROFILES[0];
    const runId = ++benchmarkRunIdRef.current;
    setBenchmarkResult(null);
    setBenchmarkStatus("running");
    try {
      const adapter = engineRef.current;
      if (!adapter) throw new Error("The Stockfish worker is not available.");
      adapter.start(profile.engine);
      const result = await adapter.reviewSequence([{ fen: new Chess().fen(), goCommand: "go movetime 1200" }], () => {});
      if (benchmarkRunIdRef.current !== runId) return;
      if (result.status !== "complete") {
        setBenchmarkStatus(result.status === "cancelled" ? "cancelled" : "error");
        return;
      }
      const analysis = result.analyses[0];
      if (!analysis?.nodes || !analysis.timeMs) throw new Error("Stockfish did not return enough timing data for this benchmark.");
      setBenchmarkResult({ nodes: analysis.nodes, timeMs: analysis.timeMs, nodesPerSecond: Math.round(analysis.nodes * 1000 / analysis.timeMs) });
      setBenchmarkStatus("complete");
    } catch {
      if (benchmarkRunIdRef.current === runId) setBenchmarkStatus("error");
    }
  }

  function cancelBenchmark() {
    benchmarkRunIdRef.current += 1;
    engineRef.current?.cancelReview();
    setBenchmarkStatus("cancelled");
  }

  async function loadReviewAlternatives() {
    if (!selectedReviewMove || reviewStatus === "running" || benchmarkStatus === "running") return;
    const runId = ++reviewAlternativeRunIdRef.current;
    const profile = REVIEW_PROFILES.find((item) => item.id === reviewProfileId) ?? REVIEW_PROFILES[0];
    const { critical } = resolveSearchBudget(profile, reviewScanBudget);
    setReviewAlternatives([]);
    setReviewAlternativeStatus("running");
    try {
      const adapter = engineRef.current;
      if (!adapter) throw new Error("Stockfish is not available.");
      adapter.start(profile.engine);
      const result = await adapter.reviewSequence([{ fen: selectedReviewMove.beforeFen, goCommand: toGoCommand(critical), multiPv: 3 }], () => {});
      if (reviewAlternativeRunIdRef.current !== runId) return;
      if (result.status === "cancelled") { setReviewAlternativeStatus("cancelled"); return; }
      if (result.status !== "complete") { setReviewAlternativeStatus("error"); return; }
      setReviewAlternatives(result.analyses[0]?.alternatives ?? []);
      setReviewAlternativeStatus("complete");
    } catch {
      if (reviewAlternativeRunIdRef.current === runId) setReviewAlternativeStatus("error");
    }
  }

  function cancelReviewAlternatives() {
    reviewAlternativeRunIdRef.current += 1;
    engineRef.current?.cancelReview();
    setReviewAlternativeStatus("cancelled");
  }

  function jumpToReviewPly(ply: number, stopPlayback = true, guidedPosition = reviewStage === "guided") {
    if (!review) return;
    const boundedPly = clampReviewPly(ply, review.moves.length);
    if (stopPlayback) setReviewPlaying(false);
    speechControllerRef.current?.stop();
    setSpeechStatus("idle");
    reviewAlternativeRunIdRef.current += 1;
    if (reviewAlternativeStatus === "running") engineRef.current?.cancelReview();
    setReviewAlternatives([]);
    setReviewAlternativeStatus("idle");
    const replay = new Chess(review.initialFen);
    review.moves.slice(0, boundedPly).forEach((move) => replay.move(move.san));
    gameRef.current = replay;
    setReviewDemoPositions([]);
    setReviewDemoLine([]);
    setReviewDemoPly(0);
    setReviewRetryMode(false);
    setReviewRetryAttempt(null);
    setReviewRetryFen(null);
    setReviewBoardFen(guidedPosition ? review.moves[boundedPly - 1]?.beforeFen ?? review.initialFen : null);
    setReviewExplainMore(false);
    setReviewShowIdea(false);
    setReviewSelectedPly(boundedPly || null);
    refresh(boundedPly === 0 ? "Showing the starting position." : `Showing position after ${review.moves[boundedPly - 1]?.san ?? "the selected move"}.`);
  }

  function toggleReviewPlayback() {
    if (!review || workspaceView !== "review") return;
    if (reviewPlaying) {
      setReviewPlaying(false);
      return;
    }
    setReviewDemoPositions([]);
    setReviewDemoLine([]);
    setReviewDemoPly(0);
    if ((reviewSelectedPly ?? 0) >= review.moves.length) jumpToReviewPly(0);
    setReviewPlaying(true);
  }

  function changeReviewStage(stage: ReviewStage) {
    setReviewStage(stage);
    setReviewPlaying(false);
    speechControllerRef.current?.stop();
    setSpeechStatus("idle");
    setReviewDemoPositions([]);
    setReviewDemoLine([]);
    setReviewDemoPly(0);
    setReviewRetryMode(false);
    setReviewRetryAttempt(null);
    setReviewRetryFen(null);
    setReviewBoardFen(stage === "guided" && review
      ? selectedReviewMove?.beforeFen ?? review.initialFen
      : null);
  }

  function openGuidedMove(ply: number) {
    changeReviewStage("guided");
    jumpToReviewPly(ply, true, true);
  }

  function startReviewDemo(line: string[], initialPly = 0) {
    if (!selectedReviewMove || !line.length) return;
    const { legalMoves, positions } = buildVerifiedReviewLine(selectedReviewMove.beforeFen, line);
    if (!legalMoves.length) return;
    setReviewRetryMode(false);
    setReviewRetryAttempt(null);
    setReviewRetryFen(null);
    setReviewBoardFen(null);
    setReviewDemoLine(legalMoves);
    setReviewDemoPositions(positions);
    setReviewDemoPly(clampReviewPly(initialPly, legalMoves.length));
    setSelected(null);
    setPromotionMove(null);
  }

  function playBestReviewMove() {
    if (!selectedReviewExplanation?.bestMove) return;
    startReviewDemo([selectedReviewExplanation.bestMove.san], 1);
  }

  function showReviewLine() {
    if (!selectedReviewExplanation) return;
    startReviewDemo(selectedReviewExplanation.legalVariation, 0);
  }

  function retryReviewLine() {
    if (!selectedReviewMove) return;
    speechControllerRef.current?.stop();
    setSpeechStatus("idle");
    setReviewDemoPositions([]);
    setReviewDemoLine([]);
    setReviewDemoPly(0);
    setReviewRetryAttempt(null);
    setReviewRetryMode(true);
    setReviewRetryFen(selectedReviewMove.beforeFen);
    setReviewBoardFen(selectedReviewMove.beforeFen);
    setSelected(null);
  }

  function stepReviewLine(direction: -1 | 1) {
    if (!reviewDemoPositions.length) return;
    setReviewDemoPly((ply) => clampReviewPly(ply + direction, reviewDemoPositions.length - 1));
  }

  function moveToNextKeyMoment() {
    const next = getReviewKeyMoments(guidedVisibleMoves).find((move) => move.ply > (reviewSelectedPly ?? 0));
    if (next) openGuidedMove(next.ply);
  }

  function chooseImportedPlayerSide(side: ReviewPlayerSide) {
    if (importedGameContext) setImportedGameContext(setImportedPlayerSide(importedGameContext, side));
    setReviewMoveFilter(side === "both" ? "both-sides" : "my-moves");
    setGuidedSideFilter(side);
    const sideMoves = review ? filterReviewMoves(review.moves, side, side === "both" ? "both-sides" : "my-moves") : [];
    if (sideMoves[0]) jumpToReviewPly(sideMoves[0].ply);
    setSidePromptOpen(false);
  }

  function setReviewPerspective(side: ReviewPlayerSide) {
    if (importedGameContext) setImportedGameContext(setImportedPlayerSide(importedGameContext, side));
    setReviewMoveFilter(side === "both" ? "both-sides" : "my-moves");
    setGuidedSideFilter(side);
    const sideMoves = review ? filterReviewMoves(review.moves, side, side === "both" ? "both-sides" : "my-moves") : [];
    jumpToReviewPly(sideMoves[0]?.ply ?? 0);
  }

  function changeReviewMoveFilter(filter: ReviewMoveFilter) {
    setReviewMoveFilter(filter);
    setReviewPlaying(false);
    const moves = review ? filterReviewMoves(review.moves, importedGameContext?.playerSide ?? null, filter) : [];
    if (review && !moves.some((move) => move.ply === (reviewSelectedPly ?? 0))) jumpToReviewPly(moves[0]?.ply ?? 0);
  }

  function speakSelectedMove() {
    if (!reviewNarration || !speechControllerRef.current) {
      setSpeechStatus("unavailable");
      return;
    }
    const voice = speechVoices.find((item) => getSpeechVoiceKey(item) === speechVoiceURI) ?? null;
    speechControllerRef.current.speak(reviewNarration, {
      rate: speechRate,
      voice,
      onStart: () => setSpeechStatus("speaking"),
      onEnd: () => setSpeechStatus("idle"),
      onError: () => setSpeechStatus("unavailable"),
    });
  }

  function stopSpeech() {
    speechControllerRef.current?.stop();
    setSpeechStatus("idle");
  }

  function updateReviewThreshold(field: keyof ReviewThresholds, value: number) {
    if (!Number.isFinite(value)) return;
    setReviewThresholds((current) => {
      const next = { ...current };
      if (field === "best") next.best = Math.max(0, Math.min(value, current.good));
      else if (field === "good") next.good = Math.max(current.best, Math.min(value, current.inaccuracy));
      else if (field === "inaccuracy") next.inaccuracy = Math.max(current.good, Math.min(value, current.mistake));
      else next.mistake = Math.max(current.inaccuracy, value);
      return next;
    });
  }

  function resetCoachResponse() {
    setCoachCandidate(null);
    setCoachCandidateAccepted(null);
    setCoachStatus("idle");
    setCoachFeedback(null);
    setCoachEngineLine(null);
    setCoachVariation([]);
    setCoachExplanation(null);
    setCoachSolution(null);
    setCoachSolutionRevealed(false);
    setCoachSolutionPlayed(false);
    setCoachHintIndex(-1);
    setCoachDemoPositions([]);
    setCoachDemoPly(0);
  }

  function selectCoachLesson(lesson: CoachLesson) {
    coachRunIdRef.current += 1;
    engineRef.current?.cancelReview();
    setSelectedLessonId(lesson.id);
    const exercise = lessonToExercise(lesson);
    setCoachExercise(exercise);
    coachGameRef.current = new Chess(exercise.positionFen);
    resetCoachResponse();
    setSelected(null);
    setPromotionMove(null);
    setWorkspaceView("coach");
  }

  function cancelCoachAnalysis() {
    coachRunIdRef.current += 1;
    engineRef.current?.cancelReview();
    setCoachStatus("cancelled");
    setCoachFeedback("Engine analysis was cancelled.");
  }

  async function submitCoachCandidate() {
    if (!coachExercise || !coachCandidate || coachStatus === "running") return;
    const attemptGame = new Chess(coachExercise.positionFen);
    const played = attemptGame.move({ from: coachCandidate.from, to: coachCandidate.to, promotion: coachCandidate.promotion });
    if (!played) {
      setCoachStatus("error");
      setCoachFeedback("That candidate is not legal in this position.");
      return;
    }
    const runId = ++coachRunIdRef.current;
    const withReference = Boolean(coachExercise.reviewReference);
    const positions = withReference ? [attemptGame.fen()] : [coachExercise.positionFen, attemptGame.fen()];
    setCoachStatus("running");
    setCoachFeedback("Checking the candidate against Stockfish's engine line.");
    setCoachEngineLine(null);
    setCoachExplanation(null);
    setCoachProgress((current) => ({ ...current, attempts: current.attempts + 1 }));
    try {
      const adapter = engineRef.current;
      if (!adapter) throw new Error("The Stockfish worker is not available.");
      const result = await adapter.reviewPositions(positions, DEFAULT_REVIEW_DEPTH, () => {});
      if (coachRunIdRef.current !== runId) return;
      if (result.status === "cancelled") {
        setCoachStatus("cancelled");
        setCoachFeedback("Engine analysis was cancelled.");
        return;
      }
      if (result.status === "error") throw new Error(result.error ?? "Stockfish could not check this candidate.");
      const base = withReference ? null : result.analyses[0];
      const candidateAnalysis = result.analyses.at(-1) ?? null;
      const referenceEvaluation = coachExercise.reviewReference?.evaluation ?? base?.evaluation ?? null;
      const referenceBestUci = coachExercise.reviewReference?.bestMoveUci ?? base?.bestMove ?? null;
      const referenceBestSan = coachExercise.reviewReference?.bestMoveSan ?? base?.bestMoveSan ?? null;
      const referenceVariation = coachExercise.reviewReference?.variation ?? base?.variation ?? [];
      if (!candidateAnalysis) throw new Error("Stockfish returned no evaluation for the candidate position.");
      const assessment = assessCandidateMove({
        candidateUci: played.lan,
        bestMoveUci: referenceBestUci,
        mover: played.color,
        referenceEvaluation,
        candidateEvaluation: candidateAnalysis.evaluation,
      });
      const difference = assessment.centipawnLoss === null ? "Mate score compared separately; no centipawn loss is reported." : `Centipawn loss: ${assessment.centipawnLoss} cp from the mover's perspective.`;
      const verdict = assessment.accepted
        ? `Stockfish accepts ${played.san} as a sound candidate. ${difference}`
        : `Stockfish does not accept ${played.san} within the 0.40-pawn tolerance. ${difference}`;
      const referenceLine: string = referenceVariation.length ? referenceVariation.join(" ") : referenceBestSan ?? "No principal variation returned.";
      const candidateLine = candidateAnalysis.variation.join(" ") || "No continuation returned after the candidate.";
      setCoachFeedback(verdict);
      setCoachCandidateAccepted(assessment.accepted);
      setCoachEngineLine(`Reference: ${referenceLine} · After ${played.san}: ${candidateLine}`);
      setCoachVariation(referenceVariation);
      setCoachExplanation(engineExplanationService.explain({
        fen: coachExercise.positionFen,
        bestMoveSan: referenceBestSan,
        variation: referenceVariation,
      }));
      setCoachSolution(referenceBestSan);
      setCoachSolutionRevealed(true);
      setCoachStatus("complete");
      if (assessment.accepted) {
        setCoachProgress((current) => completeCoachLesson({
          ...current,
          successfulSolutions: current.successfulSolutions + 1,
        }, coachExercise.lessonId));
      }
    } catch (error) {
      if (coachRunIdRef.current !== runId) return;
      setCoachStatus("error");
      setCoachFeedback(error instanceof Error ? error.message : "The engine could not evaluate this move.");
    }
  }

  async function revealCoachSolution() {
    if (!coachExercise || coachStatus === "running") return;
    if (coachExercise.reviewReference) {
      const reference = coachExercise.reviewReference;
      setCoachSolution(reference.bestMoveSan);
      setCoachEngineLine(reference.variation.join(" ") || reference.bestMoveSan);
      setCoachVariation(reference.variation);
      setCoachExplanation(engineExplanationService.explain({
        fen: coachExercise.positionFen,
        bestMoveSan: reference.bestMoveSan,
        variation: reference.variation,
      }));
      setCoachSolutionRevealed(true);
      setCoachStatus("complete");
      return;
    }
    const runId = ++coachRunIdRef.current;
    setCoachStatus("running");
    setCoachFeedback("Asking Stockfish for the top move.");
    try {
      const adapter = engineRef.current;
      if (!adapter) throw new Error("The Stockfish worker is not available.");
      const result = await adapter.reviewPositions([coachExercise.positionFen], DEFAULT_REVIEW_DEPTH, () => {});
      if (coachRunIdRef.current !== runId) return;
      if (result.status === "cancelled") {
        setCoachStatus("cancelled");
        return;
      }
      if (result.status === "error") throw new Error(result.error ?? "Stockfish could not reveal the solution.");
      const engineResult = result.analyses[0];
      if (!engineResult) throw new Error("Stockfish returned no principal variation for this position.");
      setCoachSolution(engineResult.bestMoveSan);
      setCoachEngineLine(engineResult.variation.join(" ") || engineResult.bestMoveSan);
      setCoachVariation(engineResult.variation);
      setCoachExplanation(engineExplanationService.explain({ fen: coachExercise.positionFen, bestMoveSan: engineResult.bestMoveSan, variation: engineResult.variation }));
      setCoachFeedback("This solution is the first move in Stockfish's returned principal variation.");
      setCoachSolutionRevealed(true);
      setCoachStatus("complete");
    } catch (error) {
      if (coachRunIdRef.current !== runId) return;
      setCoachStatus("error");
      setCoachFeedback(error instanceof Error ? error.message : "Stockfish could not reveal the solution.");
    }
  }

  function advanceCoachHint() {
    if (!coachExercise || coachStatus === "running") return;
    const nextIndex = nextHintIndex(coachHintIndex, coachExercise.hints.length);
    if (nextIndex < 0 || nextIndex === coachHintIndex) return;
    setCoachHintIndex(nextIndex);
    setCoachProgress((current) => ({ ...current, hintUsage: current.hintUsage + 1 }));
  }

  function retryCoachChallenge() {
    if (!coachExercise) return;
    if (coachStatus === "running") cancelCoachAnalysis();
    coachGameRef.current = new Chess(coachExercise.positionFen);
    stopCoachDemo();
    resetCoachResponse();
    setSelected(null);
    setPromotionMove(null);
    setRevision((value) => value + 1);
    setNotice("Challenge reset. Choose a move on the board.");
  }

  function nextCoachChallenge() {
    const current = Math.max(0, COACH_LESSONS.findIndex((item) => item.id === selectedLessonId));
    selectCoachLesson(COACH_LESSONS[(current + 1) % COACH_LESSONS.length]);
  }

  function replayCoachSolution() {
    if (!coachExercise || !coachSolution) return;
    const replay = new Chess(coachExercise.positionFen);
    try {
      const move = replay.move(coachSolution);
      coachGameRef.current = replay;
      setCoachCandidate(null);
      setCoachCandidateAccepted(null);
      setCoachSolutionPlayed(true);
      setRevision((value) => value + 1);
      setNotice(`Replayed Stockfish's verified move ${move.san}. Retry to solve the challenge again.`);
    } catch {
      setNotice("The returned engine move could not be replayed from this position.");
    }
  }

  function startCoachDemo() {
    if (!coachExercise) return;
    const isEngineLine = coachExercise.category === "Calculation" || coachExercise.category === "Review practice";
    const moves = isEngineLine ? coachVariation : coachExercise.visual.replayMoves ?? [];
    if (moves.length === 0) return;
    const demo = new Chess(isEngineLine ? coachExercise.positionFen : undefined);
    const positions = [demo.fen()];
    try {
      for (const san of moves) {
        demo.move(san);
        positions.push(demo.fen());
      }
      setSelected(null);
      setCoachDemoPositions(positions);
      setCoachDemoPly(0);
    } catch {
      setNotice("This demonstration line could not be replayed legally.");
    }
  }

  function stepCoachDemo() {
    if (coachDemoPly + 1 >= coachDemoPositions.length) {
      setCoachDemoPositions([]);
      setCoachDemoPly(0);
      return;
    }
    setCoachDemoPly((ply) => ply + 1);
  }

  function stopCoachDemo() {
    setCoachDemoPositions([]);
    setCoachDemoPly(0);
  }

  function openCoachWithExercise(exercise: CoachExercise) {
    coachRunIdRef.current += 1;
    engineRef.current?.cancelReview();
    setCoachExercise(exercise);
    coachGameRef.current = new Chess(exercise.positionFen);
    resetCoachResponse();
    setSelected(null);
    setPromotionMove(null);
    setWorkspaceView("coach");
  }

  function practiceReviewMove() {
    if (!selectedReviewMove) return;
    openCoachWithExercise(reviewMoveToExercise(selectedReviewMove));
  }

  function switchWorkspaceView(view: WorkspaceView) {
    if (view !== "review" && reviewStatus === "running") cancelGameReview();
    if (view !== "review" && benchmarkStatus === "running") cancelBenchmark();
    if (view !== "review" && reviewAlternativeStatus === "running") cancelReviewAlternatives();
    if (view !== "coach" && coachStatus === "running") cancelCoachAnalysis();
    if (view !== "review") {
      setReviewPlaying(false);
      stopSpeech();
    }
    setSelected(null);
    setPromotionMove(null);
    setWorkspaceView(view);
  }

  function refresh(message?: string) {
    setRevision((value) => value + 1);
    setSelected(null);
    setPromotionMove(null);
    if (message) setNotice(message);
  }

  function makeMove(from: Square, to: Square, promotion: PromotionChoice = "q") {
    try {
      if (workspaceView === "coach") {
        const move = proposeCoachMove(game.fen(), from, to, promotion);
        if (!move) throw new Error("Illegal coach move.");
        setCoachCandidate(move);
        setCoachCandidateAccepted(null);
        setCoachStatus("idle");
        setCoachFeedback(null);
        setCoachEngineLine(null);
        setCoachVariation([]);
        setCoachExplanation(null);
        setCoachSolution(null);
        setCoachSolutionRevealed(false);
        setSelected(null);
        setPromotionMove(null);
        setNotice(`${move.san} selected. Submit it for an engine check.`);
        return;
      }
      if (workspaceView === "review" && reviewStage === "guided" && reviewRetryMode && selectedReviewMove) {
        const attempt = game.move({ from, to, promotion });
        const isBest = attempt.lan === selectedReviewMove.bestMoveUci;
        setReviewRetryAttempt(attempt.san);
        setReviewRetryMode(false);
        setReviewRetryFen(game.fen());
        setSelected(null);
        setPromotionMove(null);
        setNotice(isBest ? `${attempt.san} matches Stockfish's top move.` : `${attempt.san} is recorded. Compare it with Stockfish's verified alternative.`);
        setRevision((value) => value + 1);
        return;
      }
      const move = game.move({ from, to, promotion });
      invalidateGameReview();
      refresh(`${move.color === "w" ? "White" : "Black"} played ${move.san}.`);
    } catch {
      setNotice("That move is not legal. Choose one of the highlighted squares.");
      setSelected(null);
    }
  }

  function handleSquareClick(square: Square) {
    if (workspaceView === "review" && reviewStage === "guided" && !reviewRetryMode) return;
    if (workspaceView === "coach" && coachDemoPositions.length > 0) return;
    if (workspaceView === "coach" && coachStatus === "running") return;
    if (workspaceView === "coach" && coachSolutionPlayed) return;
    if (gameOver || promotionMove) return;
    const piece = game.get(square);

    if (selected) {
      const candidate = legalFromSelected.filter((move) => move.to === square);
      if (candidate.length > 0) {
        if (candidate.some((move) => move.promotion)) {
          setPromotionMove({ from: selected, to: square });
          setNotice("Choose the piece your pawn should promote to.");
          return;
        }
        makeMove(selected, square);
        return;
      }
    }

    if (piece && piece.color === game.turn()) {
      setSelected(square);
      setNotice(`${piece.color === "w" ? "White" : "Black"} ${piece.type} selected. Choose a highlighted destination.`);
    } else {
      setSelected(null);
      setNotice("Select one of your pieces first.");
    }
  }

  function undoMove() {
    const undone = game.undo();
    if (undone) {
      invalidateGameReview();
      refresh(`Undid ${undone.san}.`);
    }
  }

  function restartGame() {
    invalidateGameReview();
    game.reset();
    setImportedGameContext(null);
    setSidePromptOpen(false);
    setReviewMoveFilter("both-sides");
    refresh("New game started. White moves first.");
  }

  function importPgn() {
    const candidate = new Chess();
    try {
      candidate.loadPgn(pgnInput.trim());
      gameRef.current = candidate;
      const importedContext = createImportedGameContext(candidate.pgn());
      setImportedGameContext(importedContext);
      setSidePromptOpen(Boolean(importedContext));
      setReviewMoveFilter("both-sides");
      setReviewPlaying(false);
      invalidateGameReview();
      refresh(importedContext ? "PGN imported. Choose your side for a focused review." : "PGN imported. Add moves before reviewing this game.");
      setShowImport(false);
    } catch (error) {
      setNotice(error instanceof Error ? `Could not import PGN: ${error.message}` : "Could not import this PGN.");
    }
  }

  async function exportPgn() {
    const pgn = game.pgn();
    try {
      await navigator.clipboard.writeText(pgn);
      setNotice(pgn ? "PGN copied to clipboard." : "There are no moves to export yet.");
    } catch {
      setPgnInput(pgn);
      setShowImport(true);
      setNotice("Clipboard access was blocked. The PGN is in the text box below.");
    }
  }

  function jumpToMove(ply: number) {
    // Rebuild a fresh game through the selected ply so all chess state is restored correctly.
    invalidateGameReview();
    const replay = replayToPly(history, ply, getInitialFen(game));
    gameRef.current = replay;
    refresh(ply === 0 ? "Showing the starting position." : `Showing position after ${history[ply - 1]?.san ?? "the selected move"}.`);
  }

  return (
    <main className={`app-shell ${workspaceView === "coach" ? "coach-mode" : ""} ${workspaceView === "review" ? "review-mode" : ""}`}>
      <aside className="sidebar">
        <Link href="/" className="brand-lockup" aria-label="ChessLens home">
          <span className="brand-mark">♞</span>
          <span><strong>ChessLens</strong><small>PLAY · UNDERSTAND · IMPROVE</small></span>
        </Link>
        <div className="side-label">WORKSPACE</div>
        <button className={`nav-item ${workspaceView === "board" ? "active" : ""}`} onClick={() => switchWorkspaceView("board")}><span>▦</span> Analysis board</button>
        <button className={`nav-item ${workspaceView === "review" ? "active" : ""}`} onClick={() => switchWorkspaceView("review")}><span>◷</span> Game review</button>
        <button className={`nav-item ${workspaceView === "coach" ? "active" : ""}`} onClick={() => switchWorkspaceView("coach")}><span>◈</span> Learn &amp; coach</button>
        <button className="nav-item muted-nav" onClick={() => setNotice("Puzzle training is planned for the next milestone.")}><span>◇</span> Tactical puzzles <small>SOON</small></button>
        <div className="sidebar-bottom">
          <div className="profile-orb">♙</div>
          <div><strong>Your training space</strong><small>Local session · no account needed</small></div>
        </div>
      </aside>

      <section className={`main-area ${workspaceView === "review" ? "review-main" : ""}`}>
        <header className="topbar">
          <div><span className="eyebrow">CHESSLENS / WORKSPACE</span><h1>{workspaceView === "review" ? "Game Review" : workspaceView === "coach" ? "Learn & Coach" : "Analysis board"}</h1></div>
          <div className="topbar-right"><span className="status-dot" /> Local game <span className="version-pill">v0.4</span></div>
        </header>

        {(workspaceView === "review" || workspaceView === "board") && <WorkspaceTabs id="game-review-mode" label="Game review view" value={workspaceView === "board" ? "analysis" : reviewStage} onChange={(tab) => { if (tab === "analysis") switchWorkspaceView("board"); else { switchWorkspaceView("review"); changeReviewStage(tab); } }} tabs={[{ id: "highlights", label: "Highlights" }, { id: "guided", label: "Guided Review" }, { id: "analysis", label: "Analysis" }]} />}

        <div id="game-review-mode-panel" role={workspaceView === "coach" ? undefined : "tabpanel"} aria-labelledby={workspaceView === "coach" ? undefined : `game-review-mode-tab-${workspaceView === "board" ? "analysis" : reviewStage}`} tabIndex={workspaceView === "coach" ? undefined : 0} className={`workspace-grid ${workspaceView === "review" ? `review-workspace ${reviewStage === "guided" ? "review-guided" : "review-highlights"}` : workspaceView === "coach" ? "coach-workspace" : ""}`}>
          <section className="board-column">
            <div className="board-heading"><div><span className="eyebrow">{workspaceView === "coach" ? "COACH POSITION" : workspaceView === "review" && reviewStage === "guided" ? reviewDemoPositions.length ? "SUGGESTED LINE DEMO" : "POSITION BEFORE MOVE" : "LIVE POSITION"}</span><h2>{status}</h2></div><span className="turn-indicator">{game.turn() === "w" ? "WHITE" : "BLACK"}</span></div>
            <div className="board-frame">
              <div className="board-coordinates board-files top-files">{files.split("").map((file) => <span key={file}>{file}</span>)}</div>
              <div className="board-with-ranks">
                <div className="board-coordinates rank-labels">{[8,7,6,5,4,3,2,1].map((rank) => <span key={rank}>{rank}</span>)}</div>
                <div className="chessboard" role="grid" aria-label="Interactive chessboard">
                  {workspaceView === "board" && analysis?.fen === fen && analysis.from && analysis.to && <svg className="best-move-arrow" viewBox="0 0 800 800" aria-hidden="true">
                    <defs><marker id="best-move-head" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto"><path d="M0,0 L9,4.5 L0,9 Z" /></marker></defs>
                    <line
                      x1={files.indexOf(analysis.from[0]) * 100 + 50}
                      y1={(8 - Number(analysis.from[1])) * 100 + 50}
                      x2={files.indexOf(analysis.to[0]) * 100 + 50}
                      y2={(8 - Number(analysis.to[1])) * 100 + 50}
                      markerEnd="url(#best-move-head)"
                    />
                  </svg>}
                  {workspaceView === "review" && reviewStage === "guided" && (reviewPlayedArrow || reviewBestArrow || reviewDemoArrow || reviewAttemptArrow) && <svg className="review-visual-arrows" viewBox="0 0 800 800" aria-hidden="true">
                    <defs><marker id="review-played-head" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" refX="8" refY="5.5" orient="auto"><path d="M0,0 L11,5.5 L0,11 Z" /></marker><marker id="review-best-head" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" refX="8" refY="5.5" orient="auto"><path d="M0,0 L11,5.5 L0,11 Z" /></marker><marker id="review-demo-head" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" refX="8" refY="5.5" orient="auto"><path d="M0,0 L11,5.5 L0,11 Z" /></marker></defs>
                    {reviewPlayedArrow && <line className="review-played-arrow" x1={files.indexOf(reviewPlayedArrow.from[0]) * 100 + 50} y1={(8 - Number(reviewPlayedArrow.from[1])) * 100 + 50} x2={files.indexOf(reviewPlayedArrow.to[0]) * 100 + 50} y2={(8 - Number(reviewPlayedArrow.to[1])) * 100 + 50} markerEnd="url(#review-played-head)" />}
                    {reviewBestArrow && <line className="review-best-arrow" x1={files.indexOf(reviewBestArrow.from[0]) * 100 + 50} y1={(8 - Number(reviewBestArrow.from[1])) * 100 + 50} x2={files.indexOf(reviewBestArrow.to[0]) * 100 + 50} y2={(8 - Number(reviewBestArrow.to[1])) * 100 + 50} markerEnd="url(#review-best-head)" />}
                    {reviewDemoArrow && <line className="review-demo-arrow" x1={files.indexOf(reviewDemoArrow.from[0]) * 100 + 50} y1={(8 - Number(reviewDemoArrow.from[1])) * 100 + 50} x2={files.indexOf(reviewDemoArrow.to[0]) * 100 + 50} y2={(8 - Number(reviewDemoArrow.to[1])) * 100 + 50} markerEnd="url(#review-demo-head)" />}
                    {reviewAttemptArrow && <line className="review-attempt-arrow" x1={files.indexOf(reviewAttemptArrow.from[0]) * 100 + 50} y1={(8 - Number(reviewAttemptArrow.from[1])) * 100 + 50} x2={files.indexOf(reviewAttemptArrow.to[0]) * 100 + 50} y2={(8 - Number(reviewAttemptArrow.to[1])) * 100 + 50} markerEnd="url(#review-demo-head)" />}
                  </svg>}
                  {workspaceView === "coach" && visualArrows.length > 0 && <svg className="coach-move-arrow" viewBox="0 0 800 800" aria-hidden="true">
                    <defs><marker id="coach-move-head" markerWidth="11" markerHeight="11" refX="8" refY="5.5" orient="auto"><path d="M0,0 L11,5.5 L0,11 Z" /></marker></defs>
                    {visualArrows.map((arrow, index) => <line key={`${arrow.from}-${arrow.to}-${index}`} className="coach-arrow-line" x1={files.indexOf(arrow.from[0]) * 100 + 50} y1={(8 - Number(arrow.from[1])) * 100 + 50} x2={files.indexOf(arrow.to[0]) * 100 + 50} y2={(8 - Number(arrow.to[1])) * 100 + 50} markerEnd="url(#coach-move-head)" />)}
                  </svg>}
                  {board.map((row, rowIndex) => row.map((piece, colIndex) => {
                    const square = squareName(rowIndex, colIndex);
                    const isLight = (rowIndex + colIndex) % 2 === 0;
                    const isSelected = selected === square;
                    const isLastMove = lastMove?.from === square || lastMove?.to === square;
                    const isCandidateFrom = workspaceView === "coach" && coachCandidate?.from === square;
                    const isCandidateTo = workspaceView === "coach" && coachCandidate?.to === square;
                    const isTarget = legalTargets.has(square);
                    const isCapture = isTarget && Boolean(piece);
                    const hintSquares = workspaceView === "coach" ? (activeCoachHint?.squares ?? coachExercise?.visual.squares ?? []) : [];
                    const isHintSquare = hintSquares.includes(square);
                    const isReviewDanger = reviewDangerSquares.has(square);
                    const isFeedbackSquare = isCandidateFrom || isCandidateTo;
                    return (
                      <button
                        key={square}
                        type="button"
                        role="gridcell"
                        aria-label={`${square}${piece ? ` ${piece.color === "w" ? "white" : "black"} ${piece.type}` : " empty"}`}
                        className={`square ${isLight ? "light" : "dark"} ${isSelected ? "selected" : ""} ${isLastMove ? "last-move" : ""} ${isCandidateFrom ? "candidate-from" : ""} ${isCandidateTo ? "candidate-to" : ""} ${isHintSquare ? "coach-hint-square" : ""} ${isReviewDanger ? "review-danger-square" : ""} ${workspaceView === "coach" && isFeedbackSquare && coachCandidateAccepted === true ? "coach-success-square" : ""} ${workspaceView === "coach" && isFeedbackSquare && coachCandidateAccepted === false ? "coach-retry-square" : ""}`}
                        onClick={() => handleSquareClick(square)}
                      >
                        {piece && <span className={`piece ${piece.color === "w" ? "white-piece" : "black-piece"}`}>{pieceGlyph[`${piece.color}${piece.type}`]}</span>}
                        {isTarget && <span className={isCapture ? "capture-ring" : "legal-dot"} />}
                        {colIndex === 0 && <span className="square-rank">{8 - rowIndex}</span>}
                        {rowIndex === 7 && <span className="square-file">{files[colIndex]}</span>}
                      </button>
                    );
                  }))}
                </div>
              </div>
              <div className="board-coordinates board-files bottom-files">{files.split("").map((file) => <span key={file}>{file}</span>)}</div>
            </div>

            {workspaceView === "review" && reviewStage === "guided" && review && <section className="review-board-controls" aria-label="Game playback controls">
              <div className="review-board-score"><span>WHITE EVALUATION</span><strong>{reviewEvaluationText(guidedEvaluation)}</strong></div>
              <div className="review-board-steps"><button aria-label="Previous move" title="Previous move (Left Arrow)" onClick={() => jumpToReviewPly(nextReviewPly(reviewSelectedPly ?? 0, review.moves.length, -1))} disabled={(reviewSelectedPly ?? 0) <= 0}>‹</button><button className="review-play-button" aria-label={reviewPlaying ? "Pause replay" : "Play replay"} title="Play or pause (Space)" onClick={toggleReviewPlayback}>{reviewPlaying ? "Ⅱ" : "▶"}</button><button aria-label="Next move" title="Next move (Right Arrow)" onClick={() => jumpToReviewPly(nextReviewPly(reviewSelectedPly ?? 0, review.moves.length, 1))} disabled={(reviewSelectedPly ?? 0) >= review.moves.length}>›</button><button aria-label="Go to end" title="Go to end (End)" onClick={() => jumpToReviewPly(review.moves.length)}>End</button><label className="review-board-speed" aria-label="Playback speed"><select value={reviewSpeed} onChange={(event) => setReviewSpeed(Number(event.target.value))}><option value="0.5">0.5×</option><option value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option></select></label></div>
              <label className="review-board-progress"><span>MOVE {reviewSelectedPly ?? 0} / {review.moves.length}</span><input aria-label="Game move progress" type="range" min="0" max={review.moves.length} step="1" value={reviewSelectedPly ?? 0} onChange={(event) => jumpToReviewPly(Number(event.target.value))} /></label>
            </section>}

            {workspaceView === "review" && reviewStage === "guided" && review && <section className="review-board-timeline" aria-label="Game move timeline">
              <div className="review-section-heading"><strong>Game timeline</strong><span>{reviewSelectedPly ?? 0} / {review.moves.length} plies</span></div>
              <div className="review-guided-move-list"><button className={reviewSelectedPly === null ? "active" : ""} onClick={() => jumpToReviewPly(0)}><span>START</span><strong>Initial position</strong></button>{guidedVisibleMoves.map((move) => <button key={move.ply} className={reviewSelectedPly === move.ply ? "active" : ""} aria-current={reviewSelectedPly === move.ply ? "step" : undefined} onClick={() => openGuidedMove(move.ply)}><span>{Math.ceil(move.ply / 2)}{move.color === "w" ? "." : "..."}</span><strong>{move.san}</strong><em className={`classification-pill ${move.classification.toLowerCase()}`}>{move.classification}</em></button>)}</div>
            </section>}

            {promotionMove && <div className="promotion-picker"><strong>Promote pawn to</strong>{(["q", "r", "b", "n"] as PromotionChoice[]).map((choice) => <button key={choice} onClick={() => makeMove(promotionMove.from, promotionMove.to, choice)}>{pieceGlyph[`${game.turn()}${choice}`]}<small>{({q:"Queen",r:"Rook",b:"Bishop",n:"Knight"})[choice]}</small></button>)}<button className="cancel-promotion" onClick={() => setPromotionMove(null)}>Cancel</button></div>}

            <div className="board-toolbar">
              <button className="tool-button" onClick={undoMove} disabled={history.length === 0}>↶ <span>Undo</span></button>
              <button className="tool-button" onClick={restartGame}>⟳ <span>New game</span></button>
              <button className="tool-button" onClick={() => { setShowImport((value) => !value); setPgnInput(game.pgn()); }}>⇧ <span>PGN</span></button>
              <button className="tool-button primary-tool" onClick={exportPgn}>Copy PGN <span>↗</span></button>
            </div>
            {showImport && <div className="pgn-panel"><div className="panel-title"><strong>Import / export PGN</strong><button onClick={() => setShowImport(false)} aria-label="Close">×</button></div><textarea ref={importRef} value={pgnInput} onChange={(event) => setPgnInput(event.target.value)} placeholder={'Paste a PGN game here…\n\n[Event "Casual Game"]\n1. e4 e5 2. Nf3 Nc6'} /><button className="action-button" onClick={importPgn}>Load PGN</button></div>}
            <div className="notice-line"><span className="notice-icon">i</span>{notice}</div>
          </section>

          <aside className={`right-column ${workspaceView === "review" && reviewStage === "guided" ? `review-tab-${reviewWorkspaceTab}` : workspaceView === "board" ? `analysis-tab-${activeTab}` : ""}`}>
            {workspaceView === "board" ? <>
            <section className="panel position-panel">
              <div className="panel-title"><div><span className="eyebrow">POSITION TOOLS</span><h3>Game workspace</h3></div><span className="live-chip">● LIVE</span></div>
              <WorkspaceTabs id="analysis-workspace" label="Analysis workspace" value={activeTab} onChange={setActiveTab} tabs={[{ id: "moves", label: "Move List" }, { id: "engine", label: "Engine" }, { id: "coach-notes", label: "Coach Notes" }]} />
              <WorkspaceTabPanel id="analysis-workspace" tabId={activeTab}>
              {activeTab === "moves" ? <div className="move-list-wrap">
                <button className="move-start" onClick={() => jumpToMove(0)}><span>Starting position</span><small>0</small></button>
                {moveList.length === 0 ? <div className="empty-state"><span>♟</span><strong>Your game starts here</strong><p>Make a move on the board. Your notation will appear in this panel.</p></div> : <div className="move-list">{moveList.map((pair) => <div className="move-row" key={pair.number}><span className="move-number">{pair.number}.</span><button onClick={() => jumpToMove((pair.number - 1) * 2 + 1)}>{pair.white}</button>{pair.black && <button onClick={() => jumpToMove((pair.number - 1) * 2 + 2)}>{pair.black}</button>}</div>)}</div>}
              </div> : <div className="coach-notes"><div className="coach-icon">✦</div><strong>Think before you move</strong><p>Before choosing a move, pause and ask yourself:</p><ol><li>Is my king safe?</li><li>What is my opponent threatening?</li><li>Can I give check or capture something?</li><li>Will my move leave a piece undefended?</li></ol><div className="coach-footnote">The personal AI coach will turn these questions into interactive lessons in a later milestone.</div></div>}
              </WorkspaceTabPanel>
            </section>

            {activeTab === "engine" && <section className="panel engine-panel">
              <div className="panel-title"><div><span className="eyebrow">ENGINE ANALYSIS</span><h3>Stockfish 19</h3></div><span className={`engine-state ${engine.status}`}><span />{engineStatusText[engine.status]}</span></div>
              <div className="engine-content">
                <div className="engine-controls">
                  <button className="action-button" onClick={() => { setEngineEnabled(true); setEngineRequest((value) => value + 1); }} disabled={engineEnabled && engine.status !== "error"}>Start engine</button>
                  <button className="engine-stop-button" onClick={() => setEngineEnabled(false)} disabled={!engineEnabled && engine.status === "stopped"}>Stop</button>
                </div>
                {engine.error && <p className="engine-error" role="alert">{engine.error}</p>}
                <div className="engine-evaluation"><span>White evaluation</span><strong>{evaluationText}</strong><small>{analysis ? `Depth ${analysis.depth}` : "Depth —"}</small></div>
                <div className="engine-detail"><span>Best move</span><strong>{analysis?.bestMoveSan ?? (engine.status === "error" ? "Unavailable" : "—")}</strong></div>
                <div className="engine-detail variation-detail"><span>Principal variation</span><p>{variationText || "Waiting for analysis…"}</p></div>
                <small className="engine-footnote">Lite single-threaded WASM · Analysis runs in your browser</small>
              </div>
            </section>}

            <section className="tip-card"><div className="tip-icon">✧</div><div><span className="eyebrow">BEGINNER REMINDER</span><strong>Don't memorise moves. Understand the position.</strong><p>At your current stage, spotting threats and keeping pieces safe will help more than memorising opening lines.</p><Link href="/?view=coach">Start your first lesson <span>→</span></Link></div></section>
            </> : workspaceView === "review" ? <>
              {reviewStage === "guided" && <WorkspaceTabs id="review-workspace" label="Guided review workspace" value={reviewWorkspaceTab} onChange={setReviewWorkspaceTab} tabs={[{ id: "coach", label: "Coach" }, { id: "moves", label: "Moves" }, { id: "engine", label: "Engine" }, { id: "statistics", label: "Statistics" }]} />}
              {reviewStage === "highlights" ? <section className="panel review-report-panel">
                <div className="panel-title"><div><span className="eyebrow">GAME HIGHLIGHTS</span><h3>Review summary</h3></div><span className={`engine-state ${reviewStatus === "running" ? "analyzing" : reviewStatus === "error" ? "error" : "ready"}`}><span />{reviewStatus === "running" ? "Analyzing" : reviewStatus === "complete" ? "Complete" : reviewStatus === "error" ? "Unavailable" : reviewStatus === "cancelled" ? "Cancelled" : "Ready"}</span></div>
                <div className="review-actions"><button className="action-button" onClick={analyzeGameReview} disabled={history.length === 0 || reviewStatus === "running" || benchmarkStatus === "running"}>{review ? "Re-analyze game" : "Analyze game"}</button>{reviewStatus === "running" && <button className="engine-stop-button" onClick={cancelGameReview}>Cancel analysis</button>}<label className="review-depth-control"><span>Analysis profile</span><select value={reviewProfileId} disabled={reviewStatus === "running" || benchmarkStatus === "running"} onChange={(event) => { const next = REVIEW_PROFILES.find((item) => item.id === event.target.value); if (next) { setReviewProfileId(next.id); setReviewScanBudget(next.scanBudget); setBenchmarkStatus("idle"); setBenchmarkResult(null); } }}>{REVIEW_PROFILES.map((profile) => <option key={profile.id} value={profile.id}>{profile.label}</option>)}</select></label><label className="review-depth-control"><span>Pass A budget · {REVIEW_PROFILES.find((item) => item.id === reviewProfileId)?.budgetKind === "time" ? "ms" : "nodes"}</span><input type="number" min="1" step={REVIEW_PROFILES.find((item) => item.id === reviewProfileId)?.budgetKind === "time" ? "100" : "10000"} value={reviewScanBudget} disabled={reviewStatus === "running" || benchmarkStatus === "running"} onChange={(event) => setReviewScanBudget(Math.max(1, Number(event.target.value) || 1))} /></label></div>
                <div className="review-benchmark"><button className="coach-secondary-action" onClick={benchmarkSelectedEngine} disabled={reviewStatus === "running" || benchmarkStatus === "running"}>Benchmark selected engine · 1.2 s</button>{benchmarkStatus === "running" && <><span>{engine.profile === "full" && engine.status === "loading" ? `Loading Full Single · ${Math.round((engine.loadingProgress ?? 0) * 100)}%` : "Benchmark running…"}</span><button className="engine-stop-button" onClick={cancelBenchmark}>Cancel</button></>}{benchmarkResult && <span role="status">{benchmarkResult.nodesPerSecond.toLocaleString()} nodes/s · {benchmarkResult.nodes.toLocaleString()} nodes in {benchmarkResult.timeMs} ms</span>}{benchmarkStatus === "error" && <span role="alert">Benchmark unavailable for this profile.</span>}{benchmarkStatus === "cancelled" && <span role="status">Benchmark cancelled.</span>}</div>
                {reviewStatus === "running" && <div className="review-progress"><progress value={reviewProgress.completed} max={Math.max(1, reviewProgress.total)} /><span>{engine.status === "loading" && engine.profile === "full" ? `Loading Full Single · ${Math.round((engine.loadingProgress ?? 0) * 100)}%` : reviewProgress.phase === "scan" ? `Pass A · scanning positions ${reviewProgress.completed}/${reviewProgress.total}` : `Pass B · critical-move searches ${reviewProgress.completed}/${reviewProgress.total}`}</span></div>}
                {reviewError && <p className="engine-error" role="alert">{reviewError}</p>}
                {review && <>
                  <div className="review-player-match"><div className={importedGameContext?.playerSide === "white" ? "your-color" : ""}><span>WHITE</span><strong>{reviewHeaders.white}</strong>{importedGameContext?.playerSide === "white" && <em>YOU</em>}</div><b>VS</b><div className={importedGameContext?.playerSide === "black" ? "your-color" : ""}><span>BLACK</span><strong>{reviewHeaders.black}</strong>{importedGameContext?.playerSide === "black" && <em>YOU</em>}</div></div>
                  <div className="review-total"><strong>{review.moves.length}</strong><span>moves analyzed</span><small>{review.profileId ?? "Quick"} · scan depth up to {review.depth} · {review.positionEvaluations.filter(Boolean).length}/{review.positions.length} positions returned engine data · deeper checks on {review.moves.filter((move) => move.deepAnalysis).length} critical plies</small></div>
                  {importedGameContext && <label className="review-perspective-control"><span>Your side in this game</span><select value={importedGameContext.playerSide ?? "both"} onChange={(event) => setReviewPerspective(event.target.value as ReviewPlayerSide)}><option value="white">White</option><option value="black">Black</option><option value="both">Review both sides</option></select></label>}
                  <div className="review-filter-controls" role="group" aria-label="Filter reviewed moves"><button className={reviewMoveFilter === "my-moves" ? "selected" : ""} disabled={!importedGameContext?.playerSide || importedGameContext.playerSide === "both"} onClick={() => changeReviewMoveFilter("my-moves")}>My Moves</button><button className={reviewMoveFilter === "both-sides" ? "selected" : ""} onClick={() => changeReviewMoveFilter("both-sides")}>Both Sides</button></div>
                  <div className="review-highlights-grid"><div className="review-accuracy-card"><span>CHESSLENS ACCURACY ESTIMATE</span><strong>{reviewAccuracy?.value === null ? "—" : `${reviewAccuracy?.value}%`}</strong><small>{reviewAccuracy?.scoredMoves ?? 0}/{review.moves.length} moves with both position scores</small><details><summary>How this estimate works</summary><p>Original ChessLens estimate: average move-class points (Best 100, Good 90, Inaccuracy 70, Mistake 40, Blunder 0), using the selected review thresholds. It is a descriptive heuristic, not Stockfish's score or a universal accuracy formula.</p></details></div><div className="review-focus-card"><strong>{reviewMoveFilter === "my-moves" && selectedPlayerStatistics ? "Your move statistics" : "Review statistics"}</strong><span>{reviewMoveFilter === "my-moves" && selectedPlayerStatistics ? `${selectedPlayerStatistics.total} moves · ${selectedPlayerStatistics.counts.Mistake} mistakes · ${selectedPlayerStatistics.counts.Blunder} blunders` : `${visibleReviewMoves.length} moves in this view · White-perspective evaluations`}</span><span>{reviewMoveFilter === "my-moves" && selectedPlayerStatistics ? `${selectedPlayerStatistics.missedOpportunities} missed opportunities where Stockfish preferred another move` : "Opponent moves remain accessible in Both Sides."}</span></div></div>
                  {importedGameContext?.playerSide === "both" && <div className="review-player-stats"><strong>Side statistics</strong><span>White: {whiteStatistics?.total ?? 0} moves · {whiteStatistics?.counts.Mistake ?? 0} mistakes · {whiteStatistics?.counts.Blunder ?? 0} blunders · {whiteStatistics?.missedOpportunities ?? 0} missed alternatives</span><span>Black: {blackStatistics?.total ?? 0} moves · {blackStatistics?.counts.Mistake ?? 0} mistakes · {blackStatistics?.counts.Blunder ?? 0} blunders · {blackStatistics?.missedOpportunities ?? 0} missed alternatives</span></div>}
                  <div className="review-classification-label">Move classifications · {reviewMoveFilter === "both-sides" ? "both sides" : "your moves"}</div><div className="review-counts">{(["Best", "Good", "Inaccuracy", "Mistake", "Blunder"] as MoveClassification[]).map((label) => <div className={`review-count ${label.toLowerCase()}`} key={label}><strong>{visibleReviewCounts[label]}</strong><span>{label}</span></div>)}</div>
                  <section className="review-graph-section"><div className="review-section-heading"><strong>Evaluation through the game</strong><span>White's perspective</span></div><EvaluationGraph evaluations={review.positionEvaluations} selectedPly={reviewSelectedPly ?? 0} /></section>
                  <section className="review-key-moments"><div className="review-section-heading"><strong>Important moments</strong><span>{getReviewKeyMoments(visibleReviewMoves).length} moves</span></div>{getReviewKeyMoments(visibleReviewMoves).length ? getReviewKeyMoments(visibleReviewMoves).map((moment) => <button key={moment.ply} className="review-key-moment" onClick={() => openGuidedMove(moment.ply)}><span>{Math.ceil(moment.ply / 2)}{moment.color === "w" ? "." : "..."} {moment.san}</span><strong className={`classification-pill ${moment.classification.toLowerCase()}`}>{moment.classification}</strong><small>{moment.bestMoveSan ? `Engine alternative: ${moment.bestMoveSan}` : "No legal alternative returned"}</small></button>) : <p>No inaccuracies, mistakes or blunders were found in this view.</p>}</section>
                  <button className="review-start-button" onClick={() => openGuidedMove(getReviewKeyMoments(visibleReviewMoves)[0]?.ply ?? visibleReviewMoves[0]?.ply ?? 1)}>Start Review <span>→</span></button>
                  <details className="threshold-settings"><summary>Classification thresholds</summary><p>Centipawn loss per move. Values apply after the next analysis.</p><div className="threshold-grid">{(["best", "good", "inaccuracy", "mistake"] as (keyof ReviewThresholds)[]).map((key) => <label key={key}><span>{({best:"Best ≤",good:"Good ≤",inaccuracy:"Inaccuracy ≤",mistake:"Mistake ≤"})[key]}</span><input type="number" min="0" value={reviewThresholds[key]} onChange={(event) => updateReviewThreshold(key, Number(event.target.value))} /><small>cp</small></label>)}</div><small>Above the mistake cutoff is a blunder. Mate transitions are classified separately.</small></details>
                </>}
                {!review && <div className="review-empty">{reviewStatus === "running" ? "Stockfish is analyzing each game position in sequence." : "Analyze a played or imported game to create its highlights."}</div>}
              </section> : <ReviewCoachPanel
                move={selectedReviewMove}
                explanation={selectedReviewExplanation}
                speechAvailable={speechAvailable}
                speechStatus={speechStatus}
                autoNarration={autoNarration}
                speechRate={speechRate}
                voiceOptions={speechVoices.map((voice) => ({ key: getSpeechVoiceKey(voice), label: `${voice.name} · ${voice.lang}` }))}
                selectedVoiceKey={speechVoiceURI}
                expanded={reviewExplainMore}
                showIdea={reviewShowIdea}
                demoPly={reviewDemoPly}
                demoLength={reviewDemoLine.length}
                onSpeak={speakSelectedMove}
                onPause={() => { speechControllerRef.current?.pause(); setSpeechStatus("paused"); }}
                onResume={() => { speechControllerRef.current?.resume(); setSpeechStatus("speaking"); }}
                onStop={stopSpeech}
                onAutoNarration={setAutoNarration}
                onSpeechRate={setSpeechRate}
                onVoice={setSpeechVoiceURI}
                onToggleExplanation={() => setReviewExplainMore((value) => !value)}
                onToggleIdea={() => setReviewShowIdea((value) => !value)}
                onBest={playBestReviewMove}
                onShowLine={showReviewLine}
                onRetry={retryReviewLine}
                onStepLine={stepReviewLine}
                onNextKeyMove={moveToNextKeyMoment}
                canNextKeyMove={Boolean(nextKeyMove)}
                retryAttempt={reviewRetryAttempt}
                retryAttemptIsBest={Boolean(reviewRetryAttempt && selectedReviewMove?.bestMoveUci && new Chess(selectedReviewMove.beforeFen).move(reviewRetryAttempt)?.lan === selectedReviewMove.bestMoveUci)}
              />}
              {reviewStage === "guided" && review && <>
                <section className="review-compact-graph"><div className="review-section-heading"><strong>Evaluation</strong><span>White perspective</span></div><EvaluationGraph evaluations={review.positionEvaluations} selectedPly={Math.max(0, (reviewSelectedPly ?? 1) - 1)} /></section>
                <section className="review-side-moves">
                  <div className="review-section-heading"><strong>Move list</strong><span>{guidedVisibleMoves.length} plies</span></div>
                  <div className="review-filter-controls review-color-filters" role="group" aria-label="Review side filter"><button className={guidedSideFilter === "white" ? "selected" : ""} onClick={() => setGuidedSideFilter("white")}>White</button><button className={guidedSideFilter === "black" ? "selected" : ""} onClick={() => setGuidedSideFilter("black")}>Black</button><button className={guidedSideFilter === "both" ? "selected" : ""} onClick={() => setGuidedSideFilter("both")}>Both</button></div>
                  <div className="review-guided-move-list"><button className={reviewSelectedPly === null ? "active" : ""} onClick={() => jumpToReviewPly(0)}><span>START</span><strong>Initial position</strong></button>{guidedVisibleMoves.map((move) => <button key={move.ply} className={reviewSelectedPly === move.ply ? "active" : ""} aria-current={reviewSelectedPly === move.ply ? "step" : undefined} onClick={() => openGuidedMove(move.ply)}><span>{Math.ceil(move.ply / 2)}{move.color === "w" ? "." : "..."}</span><strong>{move.san}</strong><em className={`classification-pill ${move.classification.toLowerCase()}`}>{move.classification}</em></button>)}</div>
                </section>
                <section className="review-analysis-data panel">
                  <div className="panel-title"><div><span className="eyebrow">STOCKFISH 19</span><h3>Position analysis</h3></div><span className={`engine-state ${engine.status}`}><span />{engineStatusText[engine.status]}</span></div>
                  {selectedReviewMove ? <div className="review-detail-content"><div className="review-detail-grid"><div><span>Played move</span><strong>{selectedReviewMove.san}</strong></div><div><span>Best move · same root</span><strong>{selectedReviewMove.deepAnalysis?.bestMoveSan ?? selectedReviewMove.bestMoveSan ?? "Unavailable"}</strong></div><div><span>Quick before score</span><strong>{reviewEvaluationText(selectedReviewMove.beforeEvaluation)}</strong></div><div><span>Quick after score</span><strong>{reviewEvaluationText(selectedReviewMove.afterEvaluation)}</strong></div><div><span>Classification</span><strong>{selectedReviewMove.classification}{selectedReviewMove.centipawnLoss === null ? " · mate / unavailable" : ` · ${selectedReviewMove.centipawnLoss} cp mover loss`}</strong></div><div><span>Evaluation perspective</span><strong>White; loss is mover-relative</strong></div></div>{selectedReviewMove.deepAnalysis && <><div className="review-pv-line"><span>Best move continuation</span><p>{selectedReviewMove.deepAnalysis.bestVariation.join(" ") || "No legal line returned"}</p></div><div className="review-pv-line"><span>Forced played move and consequence</span><p>{selectedReviewMove.deepAnalysis.playedVariation.join(" ") || "Forced-move search did not return a verified line"}</p></div><div className="review-pv-line"><span>Opponent's strongest reply</span><p>{selectedReviewMove.deepAnalysis.opponentVariation.join(" ") || "No legal reply line returned"}</p></div><small className="engine-footnote">Observed search: {selectedReviewMove.deepAnalysis.bestNodes?.toLocaleString() ?? "—"} nodes / {selectedReviewMove.deepAnalysis.bestTimeMs ?? "—"} ms{selectedReviewMove.deepAnalysis.bestNodes && selectedReviewMove.deepAnalysis.bestTimeMs ? ` · ${Math.round(selectedReviewMove.deepAnalysis.bestNodes * 1000 / selectedReviewMove.deepAnalysis.bestTimeMs).toLocaleString()} nodes/s` : ""}. Search speed is per position, not a device-wide benchmark.</small></>}</div> : <div className="review-empty">Select a move to see its engine analysis.</div>}
                </section>
                <section className="review-alternatives panel">
                  <div className="panel-title"><div><span className="eyebrow">ON DEMAND · MULTIPV 3</span><h3>Alternative engine lines</h3></div></div>
                  <div className="review-alternative-controls"><button className="coach-secondary-action" onClick={loadReviewAlternatives} disabled={!selectedReviewMove || reviewAlternativeStatus === "running" || reviewStatus === "running"}>{reviewAlternativeStatus === "running" ? engine.profile === "full" && engine.status === "loading" ? `Loading Full Single · ${Math.round((engine.loadingProgress ?? 0) * 100)}%` : "Searching…" : "Find alternatives"}</button>{reviewAlternativeStatus === "running" && <button className="engine-stop-button" onClick={cancelReviewAlternatives}>Cancel</button>}{reviewAlternativeStatus === "error" && <span role="alert">Stockfish could not return alternatives.</span>}{reviewAlternativeStatus === "cancelled" && <span role="status">Search cancelled.</span>}</div>
                  {reviewAlternatives?.map((line) => <div className="review-pv-line" key={`${line.multipv}-${line.bestMove}`}><span>Line {line.multipv} · {line.evaluation?.kind === "mate" ? `Mate ${line.evaluation.value}` : line.evaluation ? `${(line.evaluation.value / 100).toFixed(2)} pawns · White perspective` : "Score unavailable"}</span><p>{line.variation.join(" ") || "No legal line returned"}</p></div>)}
                  {reviewAlternativeStatus === "complete" && !reviewAlternatives?.length && <p className="review-empty">No additional legal engine lines were returned.</p>}
                </section>
                <section className="review-statistics-data panel">
                  <div className="panel-title"><div><span className="eyebrow">GAME REVIEW</span><h3>Move statistics</h3></div></div>
                  <div className="review-counts">{(["Best", "Good", "Inaccuracy", "Mistake", "Blunder"] as MoveClassification[]).map((label) => <div className={`review-count ${label.toLowerCase()}`} key={label}><strong>{visibleReviewCounts[label]}</strong><span>{label}</span></div>)}</div>
                  <div className="review-stat-summary"><strong>{visibleReviewMoves.length} moves in selected filter</strong><span>Evaluation values are shown from White's perspective. Mate results remain separate from centipawn scores.</span></div>
                </section>
              </>}
            </> : <CoachPanel
              exercise={coachExercise}
              selectedLessonId={selectedLessonId}
              progress={coachProgress}
              hintIndex={coachHintIndex}
              status={coachStatus}
              candidateSan={coachCandidate?.san ?? null}
              feedback={coachFeedback}
              engineLine={coachEngineLine}
              explanation={coachExplanation}
              solution={coachSolution}
              solutionRevealed={coachSolutionRevealed}
              candidateAccepted={coachCandidateAccepted}
              demoPly={coachDemoPly}
              demoTotal={Math.max(0, coachDemoPositions.length - 1)}
              onSelectLesson={selectCoachLesson}
              onSubmit={submitCoachCandidate}
              onReveal={revealCoachSolution}
              onNextHint={advanceCoachHint}
              onCancel={cancelCoachAnalysis}
              onRetry={retryCoachChallenge}
              onNext={nextCoachChallenge}
              onReplay={replayCoachSolution}
              onStartDemo={startCoachDemo}
              onStepDemo={stepCoachDemo}
              onStopDemo={stopCoachDemo}
            />}
          </aside>
        </div>
        <footer className="footer-line"><span>CHESSLENS · BUILT TO HELP YOU THINK</span><span>Milestone 04 / Interactive chess coach</span></footer>
      </section>
      {sidePromptOpen && <div className="side-prompt-backdrop"><section className="side-prompt" role="dialog" aria-modal="true" aria-labelledby="side-prompt-title"><span className="eyebrow">PGN IMPORTED</span><h2 id="side-prompt-title">Which side did you play?</h2><p>Your review will focus on your moves. You can change this later.</p><div className="side-prompt-options"><button onClick={() => chooseImportedPlayerSide("white")}>White</button><button onClick={() => chooseImportedPlayerSide("black")}>Black</button><button onClick={() => chooseImportedPlayerSide("both")}>Review both sides</button></div></section></div>}
    </main>
  );
}
