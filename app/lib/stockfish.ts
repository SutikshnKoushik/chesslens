import { Chess, type Square } from "chess.js";

export type EngineStatus = "loading" | "ready" | "analyzing" | "stopped" | "error";

export type EngineEvaluation = {
  kind: "cp" | "mate";
  value: number;
};

export type EngineAnalysis = {
  fen: string;
  depth: number;
  evaluation: EngineEvaluation | null;
  bestMove: string | null;
  bestMoveSan: string | null;
  from: Square | null;
  to: Square | null;
  variation: string[];
};

export type EngineSnapshot = {
  status: EngineStatus;
  analysis: EngineAnalysis | null;
  error: string | null;
};

type Listener = (snapshot: EngineSnapshot) => void;
export type ReviewBatchResult = {
  status: "complete" | "cancelled" | "error";
  analyses: Array<EngineAnalysis | null>;
  error?: string;
};

type ReviewSession = {
  positions: string[];
  analyses: Array<EngineAnalysis | null>;
  index: number;
  depth: number;
  onProgress: (completed: number, total: number) => void;
  resolve: (result: ReviewBatchResult) => void;
};

const ENGINE_URL = "/engine/stockfish-19-lite-single.js";

export function normalizeUciEvaluation(kind: "cp" | "mate", value: number, sideToMove: "w" | "b"): EngineEvaluation {
  return { kind, value: value * (sideToMove === "b" ? -1 : 1) };
}

function parseInfo(line: string, fen: string): EngineAnalysis | null {
  if (!line.startsWith("info ")) return null;
  const depthMatch = line.match(/\bdepth (\d+)/);
  const scoreMatch = line.match(/\bscore (cp|mate) (-?\d+)/);
  const pvMatch = line.match(/\bpv (.+)$/);
  if (!depthMatch || (!scoreMatch && !pvMatch)) return null;
  const turn = fen.split(" ")[1] === "b" ? "b" : "w";
  const score = scoreMatch ? normalizeUciEvaluation(scoreMatch[1] as "cp" | "mate", Number(scoreMatch[2]), turn) : null;
  const variation: string[] = [];
  let bestMoveSan: string | null = null;
  let from: Square | null = null;
  let to: Square | null = null;

  if (pvMatch) {
    const replay = new Chess(fen);
    for (const uci of pvMatch[1].trim().split(/\s+/)) {
      const match = uci.match(/^([a-h][1-8])([a-h][1-8])([qrbn])?$/);
      if (!match) break;
      try {
        const move = replay.move({ from: match[1] as Square, to: match[2] as Square, promotion: match[3] });
        if (!move) break;
        variation.push(move.san);
        if (!bestMoveSan) {
          bestMoveSan = move.san;
          from = move.from;
          to = move.to;
        }
      } catch {
        break;
      }
    }
  }

  return {
    fen,
    depth: Number(depthMatch[1]),
    evaluation: score,
    bestMove: pvMatch?.[1].trim().split(/\s+/)[0] ?? null,
    bestMoveSan,
    from,
    to,
    variation,
  };
}

export class StockfishUciAdapter {
  private worker: Worker | null = null;
  private listener: Listener;
  private status: EngineStatus = "stopped";
  private analysis: EngineAnalysis | null = null;
  private error: string | null = null;
  private ready = false;
  private searching = false;
  private pendingFen: string | null = null;
  private pendingDepth = 16;
  private activeFen: string | null = null;
  private activeKind: "live" | "review" | null = null;
  private activeReviewIndex: number | null = null;
  private activeReviewSession: ReviewSession | null = null;
  private reviewSession: ReviewSession | null = null;
  private disposed = false;
  private readyTimer: number | null = null;

  constructor(listener: Listener) {
    this.listener = listener;
  }

  start() {
    if (this.worker || this.disposed) return;
    this.status = "loading";
    this.error = null;
    this.publish();
    try {
      const worker = new Worker(ENGINE_URL);
      this.worker = worker;
      worker.onmessage = (event: MessageEvent<string>) => this.handleMessage(String(event.data));
      worker.onerror = () => this.fail("Stockfish could not be loaded. Check that the engine files are available.");
      worker.onmessageerror = () => this.fail("Stockfish returned an unreadable worker message.");
      worker.postMessage("uci");
      this.readyTimer = window.setTimeout(() => {
        if (!this.ready) this.fail("Stockfish took too long to initialize.");
      }, 20000);
    } catch {
      this.fail("Stockfish could not be started in this browser.");
    }
  }

  analyze(fen: string) {
    if (!this.worker || this.status === "error" || this.disposed) return;
    this.cancelReview();
    this.pendingFen = fen;
    this.pendingDepth = 16;
    this.analysis = null;
    this.publish();
    if (!this.ready || this.searching) {
      if (this.ready && this.searching) this.worker.postMessage("stop");
      return;
    }
    this.beginNextSearch();
  }

  reviewPositions(positions: string[], depth: number, onProgress: (completed: number, total: number) => void) {
    this.cancelReview();
    if (positions.length === 0) return Promise.resolve({ status: "complete", analyses: [] } satisfies ReviewBatchResult);
    return new Promise<ReviewBatchResult>((resolve) => {
      this.reviewSession = { positions, analyses: Array(positions.length).fill(null), index: 0, depth, onProgress, resolve };
      onProgress(0, positions.length);
      this.start();
      if (this.ready && !this.searching) this.beginNextSearch();
      else if (this.searching) this.worker?.postMessage("stop");
    });
  }

  cancelReview() {
    const session = this.reviewSession;
    if (!session) return;
    this.reviewSession = null;
    this.analysis = null;
    session.resolve({ status: "cancelled", analyses: session.analyses });
    if (this.searching && this.activeKind === "review") {
      this.worker?.postMessage("stop");
    } else if (!this.searching) {
      this.beginNextSearch();
    }
  }

  stop() {
    this.cancelReview();
    this.pendingFen = null;
    if (!this.worker) {
      this.status = "stopped";
      this.analysis = null;
      this.publish();
      return;
    }
    if (this.searching) {
      this.status = "stopped";
      this.worker.postMessage("stop");
    } else {
      this.worker.terminate();
      this.worker = null;
      if (this.readyTimer !== null) window.clearTimeout(this.readyTimer);
      this.readyTimer = null;
      this.ready = false;
      this.status = "stopped";
      this.analysis = null;
      this.publish();
    }
  }

  dispose() {
    const session = this.reviewSession;
    this.reviewSession = null;
    session?.resolve({ status: "cancelled", analyses: session.analyses });
    this.disposed = true;
    this.pendingFen = null;
    this.worker?.terminate();
    this.worker = null;
    if (this.readyTimer !== null) window.clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.searching = false;
    this.ready = false;
  }

  private handleMessage(line: string) {
    if (line === "uciok") {
      this.worker?.postMessage("isready");
      return;
    }
    if (line === "readyok") {
      if (this.readyTimer !== null) window.clearTimeout(this.readyTimer);
      this.readyTimer = null;
      this.ready = true;
      this.status = "ready";
      this.publish();
      if (this.pendingFen || this.reviewSession) this.beginNextSearch();
      return;
    }
    if (line.startsWith("info ") && this.activeFen && (!this.pendingFen || this.activeKind === "review")) {
      const parsed = parseInfo(line, this.activeFen);
      if (parsed) {
        this.analysis = parsed;
        this.status = "analyzing";
        this.publish();
      }
      return;
    }
    if (line.startsWith("bestmove ")) {
      const bestMove = line.split(/\s+/)[1];
      if (this.activeFen && bestMove && bestMove !== "(none)") {
        const match = bestMove.match(/^([a-h][1-8])([a-h][1-8])([qrbn])?$/);
        if (match) {
          try {
            const game = new Chess(this.activeFen);
            const move = game.move({ from: match[1] as Square, to: match[2] as Square, promotion: match[3] });
            if (move) {
              this.analysis = {
                fen: this.activeFen,
                depth: this.analysis?.depth ?? 0,
                evaluation: this.analysis?.evaluation ?? null,
                bestMove,
                bestMoveSan: move.san,
                from: move.from,
                to: move.to,
                variation: this.analysis?.variation ?? [move.san],
              };
            }
          } catch {
            // A malformed or illegal engine move is ignored; the last valid info line remains visible.
          }
        }
      }
      this.searching = false;
      this.activeFen = null;
      const completedKind = this.activeKind;
      const completedReviewIndex = this.activeReviewIndex;
      const completedReviewSession = this.activeReviewSession;
      this.activeKind = null;
      this.activeReviewIndex = null;
      this.activeReviewSession = null;
      if (completedKind === "review" && completedReviewSession && completedReviewSession === this.reviewSession && completedReviewIndex !== null) {
        const session = completedReviewSession;
        session.analyses[completedReviewIndex] = this.analysis;
        session.index += 1;
        session.onProgress(session.index, session.positions.length);
        if (session.index >= session.positions.length) {
          this.reviewSession = null;
          session.resolve({ status: "complete", analyses: session.analyses });
        }
      }
      if (this.pendingFen || this.reviewSession) {
        this.beginNextSearch();
      } else if (this.status !== "stopped") {
        this.status = "ready";
        this.publish();
      } else {
        this.worker?.terminate();
        this.worker = null;
        this.ready = false;
        this.analysis = null;
        this.publish();
      }
    }
  }

  private beginNextSearch() {
    if (!this.worker || !this.ready || this.searching) return;
    let fen: string | null = null;
    let depth = this.pendingDepth;
    if (this.reviewSession) {
      this.activeKind = "review";
      this.activeReviewSession = this.reviewSession;
      this.activeReviewIndex = this.reviewSession.index;
      fen = this.reviewSession.positions[this.reviewSession.index] ?? null;
      depth = this.reviewSession.depth;
    } else if (this.pendingFen) {
      this.activeKind = "live";
      this.activeReviewSession = null;
      this.activeReviewIndex = null;
      fen = this.pendingFen;
      this.pendingFen = null;
    }
    if (!fen) return;
    this.activeFen = fen;
    this.searching = true;
    this.status = "analyzing";
    this.analysis = null;
    this.publish();
    this.worker.postMessage(`position fen ${fen}`);
    this.worker.postMessage(`go depth ${depth}`);
  }

  private fail(message: string) {
    this.worker?.terminate();
    this.worker = null;
    if (this.readyTimer !== null) window.clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.ready = false;
    this.searching = false;
    this.pendingFen = null;
    const session = this.reviewSession;
    this.reviewSession = null;
    session?.resolve({ status: "error", analyses: session.analyses, error: message });
    this.status = "error";
    this.error = message;
    this.publish();
  }

  private publish() {
    this.listener({ status: this.status, analysis: this.analysis, error: this.error });
  }
}
