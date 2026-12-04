"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Chess, type Square } from "chess.js";
import { createPositionSequence, createReviewReport, DEFAULT_REVIEW_DEPTH, DEFAULT_REVIEW_THRESHOLDS, getInitialFen, replayToPly, type MoveClassification, type ReviewReport, type ReviewThresholds } from "./lib/game-review";
import { StockfishUciAdapter, type EngineAnalysis, type EngineSnapshot } from "./lib/stockfish";

type PromotionChoice = "q" | "r" | "b" | "n";
type WorkspaceView = "board" | "review";
type ReviewUiStatus = "idle" | "running" | "complete" | "cancelled" | "error";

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

function EvaluationGraph({ evaluations }: { evaluations: ReviewReport["positionEvaluations"] }) {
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
  const engineRef = useRef<StockfishUciAdapter | null>(null);
  const reviewRunIdRef = useRef(0);
  const importRef = useRef<HTMLTextAreaElement>(null);
  const [, setRevision] = useState(0);
  const [selected, setSelected] = useState<Square | null>(null);
  const [promotionMove, setPromotionMove] = useState<{ from: Square; to: Square } | null>(null);
  const [pgnInput, setPgnInput] = useState("");
  const [showImport, setShowImport] = useState(false);
  const [notice, setNotice] = useState("Select a piece, then choose a highlighted square.");
  const [activeTab, setActiveTab] = useState<"moves" | "learn">("moves");
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>("board");
  const [engineEnabled, setEngineEnabled] = useState(true);
  const [engineRequest, setEngineRequest] = useState(0);
  const [engine, setEngine] = useState<EngineSnapshot>({ status: "loading", analysis: null, error: null });
  const [review, setReview] = useState<ReviewReport | null>(null);
  const [reviewStatus, setReviewStatus] = useState<ReviewUiStatus>("idle");
  const [reviewProgress, setReviewProgress] = useState({ completed: 0, total: 0 });
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewSelectedPly, setReviewSelectedPly] = useState<number | null>(null);
  const [reviewThresholds, setReviewThresholds] = useState<ReviewThresholds>({ ...DEFAULT_REVIEW_THRESHOLDS });

  const game = gameRef.current;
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
    const adapter = engineRef.current;
    if (!adapter) return;
    if (workspaceView === "review") return;
    if (!engineEnabled) {
      adapter.stop();
      return;
    }
    adapter.start();
    const timeout = window.setTimeout(() => adapter.analyze(fen), 220);
    return () => window.clearTimeout(timeout);
  }, [fen, engineEnabled, engineRequest, workspaceView]);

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

  function invalidateGameReview() {
    reviewRunIdRef.current += 1;
    engineRef.current?.cancelReview();
    setReview(null);
    setReviewSelectedPly(null);
    setReviewProgress({ completed: 0, total: 0 });
    setReviewStatus("idle");
    setReviewError(null);
  }

  async function analyzeGameReview() {
    const gameHistory = game.history({ verbose: true });
    if (gameHistory.length === 0) {
      setReviewStatus("error");
      setReviewError("Play or import at least one move before reviewing the game.");
      return;
    }
    const initialFen = getInitialFen(game);
    const positions = createPositionSequence(gameHistory, initialFen);
    const sourcePgn = game.pgn();
    const runId = ++reviewRunIdRef.current;
    setReview(null);
    setReviewSelectedPly(null);
    setReviewError(null);
    setReviewStatus("running");
    setReviewProgress({ completed: 0, total: positions.length });
    try {
      const adapter = engineRef.current;
      if (!adapter) throw new Error("The Stockfish worker is not ready yet.");
      const result = await adapter.reviewPositions(positions, DEFAULT_REVIEW_DEPTH, (completed, total) => {
        if (reviewRunIdRef.current === runId) setReviewProgress({ completed, total });
      });
      if (reviewRunIdRef.current !== runId || !result) return;
      if (result.status === "cancelled") {
        setReviewStatus("cancelled");
        return;
      }
      if (result.status === "error") {
        setReviewStatus("error");
        setReviewError(result.error ?? "Stockfish could not complete the review.");
        return;
      }
      const analyses: EngineAnalysis[] = result.analyses.map((item, index) => item ?? {
        fen: positions[index], depth: DEFAULT_REVIEW_DEPTH, evaluation: null,
        bestMove: null, bestMoveSan: null, from: null, to: null, variation: [],
      });
      const report = createReviewReport({
        sourcePgn,
        initialFen,
        history: gameHistory,
        analyses,
        depth: DEFAULT_REVIEW_DEPTH,
        thresholds: { ...reviewThresholds },
      });
      setReview(report);
      setReviewSelectedPly(report.moves[0]?.ply ?? null);
      setReviewStatus("complete");
      if (report.moves[0]) {
        const firstMovePosition = new Chess(report.initialFen);
        firstMovePosition.move(report.moves[0].san);
        gameRef.current = firstMovePosition;
        refresh(`Showing position after ${report.moves[0].san}.`);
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

  function jumpToReviewPly(ply: number) {
    if (!review) return;
    const replay = new Chess(review.initialFen);
    review.moves.slice(0, ply).forEach((move) => replay.move(move.san));
    gameRef.current = replay;
    setReviewSelectedPly(ply || null);
    refresh(ply === 0 ? "Showing the starting position." : `Showing position after ${review.moves[ply - 1]?.san ?? "the selected move"}.`);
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

  function refresh(message?: string) {
    setRevision((value) => value + 1);
    setSelected(null);
    setPromotionMove(null);
    if (message) setNotice(message);
  }

  function makeMove(from: Square, to: Square, promotion: PromotionChoice = "q") {
    try {
      const move = game.move({ from, to, promotion });
      invalidateGameReview();
      refresh(`${move.color === "w" ? "White" : "Black"} played ${move.san}.`);
    } catch {
      setNotice("That move is not legal. Choose one of the highlighted squares.");
      setSelected(null);
    }
  }

  function handleSquareClick(square: Square) {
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
    refresh("New game started. White moves first.");
  }

  function importPgn() {
    const candidate = new Chess();
    try {
      candidate.loadPgn(pgnInput.trim());
      gameRef.current = candidate;
      invalidateGameReview();
      refresh("PGN imported. You can step through the game by selecting moves in the history.");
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
    <main className="app-shell">
      <aside className="sidebar">
        <Link href="/" className="brand-lockup" aria-label="ChessLens home">
          <span className="brand-mark">♞</span>
          <span><strong>ChessLens</strong><small>PLAY · UNDERSTAND · IMPROVE</small></span>
        </Link>
        <div className="side-label">WORKSPACE</div>
        <button className={`nav-item ${workspaceView === "board" ? "active" : ""}`} onClick={() => setWorkspaceView("board")}><span>▦</span> Analysis board</button>
        <button className={`nav-item ${workspaceView === "review" ? "active" : ""}`} onClick={() => setWorkspaceView("review")}><span>◷</span> Game review</button>
        <Link href="/learn" className="nav-item"><span>◈</span> Learn chess <em>NEW</em></Link>
        <button className="nav-item muted-nav" onClick={() => setNotice("Puzzle training is planned for the next milestone.")}><span>◇</span> Tactical puzzles <small>SOON</small></button>
        <div className="sidebar-bottom">
          <div className="profile-orb">♙</div>
          <div><strong>Your training space</strong><small>Local session · no account needed</small></div>
        </div>
      </aside>

      <section className="main-area">
        <header className="topbar">
          <div><span className="eyebrow">CHESSLENS / WORKSPACE</span><h1>{workspaceView === "review" ? "Game Review" : "Analysis board"}</h1></div>
          <div className="topbar-right"><span className="status-dot" /> Local game <span className="version-pill">v0.3</span></div>
        </header>

        <div className={`workspace-grid ${workspaceView === "review" ? "review-workspace" : ""}`}>
          <section className="board-column">
            <div className="board-heading"><div><span className="eyebrow">LIVE POSITION</span><h2>{status}</h2></div><span className="turn-indicator">{game.turn() === "w" ? "WHITE" : "BLACK"}</span></div>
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
                  {board.map((row, rowIndex) => row.map((piece, colIndex) => {
                    const square = squareName(rowIndex, colIndex);
                    const isLight = (rowIndex + colIndex) % 2 === 0;
                    const isSelected = selected === square;
                    const isLastMove = lastMove?.from === square || lastMove?.to === square;
                    const isTarget = legalTargets.has(square);
                    const isCapture = isTarget && Boolean(piece);
                    return (
                      <button
                        key={square}
                        type="button"
                        role="gridcell"
                        aria-label={`${square}${piece ? ` ${piece.color === "w" ? "white" : "black"} ${piece.type}` : " empty"}`}
                        className={`square ${isLight ? "light" : "dark"} ${isSelected ? "selected" : ""} ${isLastMove ? "last-move" : ""}`}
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

          <aside className="right-column">
            {workspaceView === "board" ? <>
            <section className="panel position-panel">
              <div className="panel-title"><div><span className="eyebrow">POSITION TOOLS</span><h3>Game workspace</h3></div><span className="live-chip">● LIVE</span></div>
              <div className="panel-tabs"><button className={activeTab === "moves" ? "selected-tab" : ""} onClick={() => setActiveTab("moves")}>Move list</button><button className={activeTab === "learn" ? "selected-tab" : ""} onClick={() => setActiveTab("learn")}>Coach notes</button></div>
              {activeTab === "moves" ? <div className="move-list-wrap">
                <button className="move-start" onClick={() => jumpToMove(0)}><span>Starting position</span><small>0</small></button>
                {moveList.length === 0 ? <div className="empty-state"><span>♟</span><strong>Your game starts here</strong><p>Make a move on the board. Your notation will appear in this panel.</p></div> : <div className="move-list">{moveList.map((pair) => <div className="move-row" key={pair.number}><span className="move-number">{pair.number}.</span><button onClick={() => jumpToMove((pair.number - 1) * 2 + 1)}>{pair.white}</button>{pair.black && <button onClick={() => jumpToMove((pair.number - 1) * 2 + 2)}>{pair.black}</button>}</div>)}</div>}
              </div> : <div className="coach-notes"><div className="coach-icon">✦</div><strong>Think before you move</strong><p>Before choosing a move, pause and ask yourself:</p><ol><li>Is my king safe?</li><li>What is my opponent threatening?</li><li>Can I give check or capture something?</li><li>Will my move leave a piece undefended?</li></ol><div className="coach-footnote">The personal AI coach will turn these questions into interactive lessons in a later milestone.</div></div>}
            </section>

            <section className="panel engine-panel">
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
            </section>

            <section className="tip-card"><div className="tip-icon">✧</div><div><span className="eyebrow">BEGINNER REMINDER</span><strong>Don't memorise moves. Understand the position.</strong><p>At your current stage, spotting threats and keeping pieces safe will help more than memorising opening lines.</p><Link href="/learn">Start your first lesson <span>→</span></Link></div></section>
            </> : <>
              <section className="panel review-report-panel">
                <div className="panel-title"><div><span className="eyebrow">FULL GAME REVIEW</span><h3>Move-by-move report</h3></div><span className={`engine-state ${reviewStatus === "running" ? "analyzing" : reviewStatus === "error" ? "error" : "ready"}`}><span />{reviewStatus === "running" ? "Analyzing" : reviewStatus === "complete" ? "Complete" : reviewStatus === "error" ? "Unavailable" : reviewStatus === "cancelled" ? "Cancelled" : "Ready"}</span></div>
                <div className="review-actions">
                  <button className="action-button" onClick={analyzeGameReview} disabled={history.length === 0 || reviewStatus === "running"}>{review ? "Re-analyze game" : "Analyze game"}</button>
                  {reviewStatus === "running" && <button className="engine-stop-button" onClick={cancelGameReview}>Cancel analysis</button>}
                </div>
                {reviewStatus === "running" && <div className="review-progress"><progress value={reviewProgress.completed} max={Math.max(1, reviewProgress.total)} /><span>Analyzing positions {reviewProgress.completed}/{reviewProgress.total} · depth {DEFAULT_REVIEW_DEPTH}</span></div>}
                {reviewError && <p className="engine-error" role="alert">{reviewError}</p>}
                {review && <>
                  <div className="review-total"><strong>{review.moves.length}</strong><span>moves analyzed</span><small>Depth {review.depth} · {review.positionEvaluations.filter(Boolean).length}/{review.positions.length} positions returned engine data</small></div>
                  <div className="review-counts">{(["Best", "Good", "Inaccuracy", "Mistake", "Blunder"] as MoveClassification[]).map((label) => <div className={`review-count ${label.toLowerCase()}`} key={label}><strong>{review.counts[label]}</strong><span>{label}</span></div>)}</div>
                  <section className="review-graph-section"><div className="review-section-heading"><strong>Evaluation through the game</strong><span>White's perspective</span></div><EvaluationGraph evaluations={review.positionEvaluations} /></section>
                  <details className="threshold-settings"><summary>Classification thresholds</summary><p>Centipawn loss per move. Values apply after the next analysis.</p><div className="threshold-grid">
                    {(["best", "good", "inaccuracy", "mistake"] as (keyof ReviewThresholds)[]).map((key) => <label key={key}><span>{({best:"Best ≤",good:"Good ≤",inaccuracy:"Inaccuracy ≤",mistake:"Mistake ≤"})[key]}</span><input type="number" min="0" value={reviewThresholds[key]} onChange={(event) => updateReviewThreshold(key, Number(event.target.value))} /><small>cp</small></label>)}
                  </div><small>Above the mistake cutoff is a blunder. Mate transitions are classified separately.</small></details>
                </>}
              </section>

              <section className="panel review-moves-panel">
                <div className="panel-title"><div><span className="eyebrow">GAME TIMELINE</span><h3>Reviewed moves</h3></div><span className="live-chip">{review?.moves.length ?? history.length} PLY</span></div>
                {review ? <div className="review-move-list">
                  <button className={`review-move-item ${reviewSelectedPly === null ? "selected" : ""}`} onClick={() => jumpToReviewPly(0)}><span className="review-move-number">START</span><strong>Initial position</strong></button>
                  {review.moves.map((move) => <button key={move.ply} className={`review-move-item ${reviewSelectedPly === move.ply ? "selected" : ""}`} onClick={() => jumpToReviewPly(move.ply)}><span className="review-move-number">{Math.ceil(move.ply / 2)}{move.color === "w" ? "." : "..."}</span><strong>{move.san}</strong><span className={`classification-pill ${move.classification.toLowerCase()}`}>{move.classification}</span></button>)}
                </div> : <div className="review-empty">{reviewStatus === "running" ? "The move list will appear when the analysis finishes." : "Analyze the current game to see every move, its classification and the evaluation graph."}</div>}
              </section>

              <section className="panel review-move-detail">
                <div className="panel-title"><div><span className="eyebrow">SELECTED MOVE</span><h3>{reviewSelectedPly ? `Ply ${reviewSelectedPly}` : "Move details"}</h3></div>{selectedReviewMove && <span className={`classification-pill ${selectedReviewMove.classification.toLowerCase()}`}>{selectedReviewMove.classification}</span>}</div>
                {selectedReviewMove ? <div className="review-detail-content">
                  <div className="review-detail-grid"><div><span>Played move</span><strong>{selectedReviewMove.san}</strong></div><div><span>Engine best move</span><strong>{selectedReviewMove.bestMoveSan ?? "Unavailable"}</strong></div><div><span>Centipawn loss</span><strong>{selectedReviewMove.centipawnLoss === null ? "Not calculated" : `${selectedReviewMove.centipawnLoss} cp`}</strong></div><div><span>Evaluation before</span><strong>{reviewEvaluationText(selectedReviewMove.beforeEvaluation)}</strong></div><div><span>Evaluation after</span><strong>{reviewEvaluationText(selectedReviewMove.afterEvaluation)}</strong></div></div>
                  <div className="review-pv-line"><span>Engine principal variation</span><p>{selectedReviewMove.variation.join(" ") || "No principal variation returned."}</p></div>
                  <div className="review-explanation"><span>Engine data</span><p>{selectedReviewMove.mateNote ?? (selectedReviewMove.bestMoveSan === selectedReviewMove.san ? `The played move matches the first move in Stockfish's principal variation (${selectedReviewMove.variation.join(" ") || selectedReviewMove.bestMoveSan}).` : selectedReviewMove.centipawnLoss === null ? "The engine did not return comparable centipawn scores for both positions; no centipawn loss is reported." : `The engine's principal variation starts ${selectedReviewMove.bestMoveSan ?? "without a parsed move"}. The report records ${selectedReviewMove.centipawnLoss} cp loss from the mover's perspective.`)}</p></div>
                </div> : <div className="review-empty">Select a reviewed move to restore its board position and inspect the engine data.</div>}
              </section>
            </>}
          </aside>
        </div>
        <footer className="footer-line"><span>CHESSLENS · BUILT TO HELP YOU THINK</span><span>Milestone 03 / Full game review</span></footer>
      </section>
    </main>
  );
}
