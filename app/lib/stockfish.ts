import { Chess, type Square } from "chess.js";
import type { EngineVariant } from "./analysis-profiles";

export type EngineStatus = "loading" | "ready" | "analyzing" | "stopped" | "error";

export type EngineEvaluation = {
  kind: "cp" | "mate";
  value: number;
};

export type EngineVariation = {
  multipv: number;
  evaluation: EngineEvaluation | null;
  bestMove: string | null;
  bestMoveSan: string | null;
  variation: string[];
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
  nodes: number | null;
  timeMs: number | null;
  alternatives?: EngineVariation[];
};

export type EngineSnapshot = {
  status: EngineStatus;
  analysis: EngineAnalysis | null;
  error: string | null;
  profile: EngineVariant;
  loadingProgress: number | null;
};

type Listener = (snapshot: EngineSnapshot) => void;
export type ReviewBatchResult = {
  status: "complete" | "cancelled" | "error";
  analyses: Array<EngineAnalysis | null>;
  error?: string;
};

export type EngineSearchRequest = { fen: string; goCommand: string; multiPv?: number };

type ReviewSession = {
  requests: EngineSearchRequest[];
  analyses: Array<EngineAnalysis | null>;
  index: number;
  onProgress: (completed: number, total: number) => void;
  resolve: (result: ReviewBatchResult) => void;
};

const ENGINE_URLS: Record<EngineVariant, string> = {
  lite: "/engine/stockfish-19-lite-single.js",
  full: "/engine/stockfish-19-single.js",
};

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
    nodes: Number(line.match(/\bnodes (\d+)/)?.[1] ?? NaN) || null,
    timeMs: Number(line.match(/\btime (\d+)/)?.[1] ?? NaN) || null,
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
  private profile: EngineVariant = "lite";
  private loadingProgress: number | null = null;
  private progressPort: MessagePort | null = null;
  private activeMultiPv = 1;
  private multiPvLines = new Map<number, EngineVariation>();

  constructor(listener: Listener) {
    this.listener = listener;
  }

  start(profile: EngineVariant = this.profile) {
    if (this.disposed) return;
    if (this.worker && this.profile === profile) return;
    if (this.worker) {
      this.cancelReview();
      this.terminateWorker();
    }
    this.profile = profile;
    this.loadingProgress = profile === "full" ? 0 : null;
    this.status = "loading";
    this.error = null;
    this.analysis = null;
    this.publish();
    try {
      const worker = new Worker(ENGINE_URLS[profile]);
      this.worker = worker;
      worker.onmessage = (event: MessageEvent<string | { percent?: number }>) => this.handleMessage(event.data);
      worker.onerror = () => this.fail("Stockfish could not be loaded. Check that the engine files are available.");
      worker.onmessageerror = () => this.fail("Stockfish returned an unreadable worker message.");
      if (profile === "full") {
        const channel = new MessageChannel();
        this.progressPort = channel.port1;
        this.progressPort.onmessage = (event: MessageEvent<{ percent?: number }>) => {
          this.loadingProgress = typeof event.data?.percent === "number" ? Math.max(0, Math.min(1, event.data.percent)) : this.loadingProgress;
          this.publish();
        };
        this.progressPort.start();
        worker.postMessage({ progressPort: channel.port2 }, [channel.port2]);
        worker.postMessage("setoption name CanOutputEngineDownloadProgress");
      }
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
    return this.reviewSequence(positions.map((fen) => ({ fen, goCommand: `go depth ${depth}` })), onProgress);
  }

  reviewSequence(requests: EngineSearchRequest[], onProgress: (completed: number, total: number) => void) {
    this.cancelReview();
    if (requests.length === 0) return Promise.resolve({ status: "complete", analyses: [] } satisfies ReviewBatchResult);
    return new Promise<ReviewBatchResult>((resolve) => {
      this.reviewSession = { requests, analyses: Array(requests.length).fill(null), index: 0, onProgress, resolve };
      onProgress(0, requests.length);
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
    if (!this.ready && this.worker) {
      this.terminateWorker();
      this.status = "stopped";
      this.publish();
    } else if (this.searching && this.activeKind === "review") {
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
      this.terminateWorker();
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
    this.terminateWorker();
  }

  private handleMessage(data: string | { percent?: number }) {
    if (typeof data !== "string") {
      this.loadingProgress = typeof data.percent === "number" ? Math.max(0, Math.min(1, data.percent)) : this.loadingProgress;
      this.publish();
      return;
    }
    const line = data;
    if (line === "uciok") {
      this.worker?.postMessage("isready");
      return;
    }
    if (line === "readyok") {
      if (this.readyTimer !== null) window.clearTimeout(this.readyTimer);
      this.readyTimer = null;
      this.ready = true;
      this.loadingProgress = null;
      this.progressPort?.close();
      this.progressPort = null;
      this.status = "ready";
      this.publish();
      if (this.pendingFen || this.reviewSession) this.beginNextSearch();
      return;
    }
    if (line.startsWith("info ") && this.activeFen && (!this.pendingFen || this.activeKind === "review")) {
      const parsed = parseInfo(line, this.activeFen);
      if (parsed) {
        const multiPv = Number(line.match(/\bmultipv (\d+)/)?.[1] ?? 1);
        if (this.activeMultiPv > 1) {
          this.multiPvLines.set(multiPv, { multipv: multiPv, evaluation: parsed.evaluation, bestMove: parsed.bestMove, bestMoveSan: parsed.bestMoveSan, variation: parsed.variation });
          const primary = this.multiPvLines.get(1) ?? { multipv: 1, evaluation: parsed.evaluation, bestMove: parsed.bestMove, bestMoveSan: parsed.bestMoveSan, variation: parsed.variation };
          this.analysis = { ...parsed, ...primary, alternatives: [...this.multiPvLines.values()].sort((a, b) => a.multipv - b.multipv), fen: this.activeFen, depth: parsed.depth, from: parsed.from, to: parsed.to, nodes: parsed.nodes, timeMs: parsed.timeMs };
        } else this.analysis = parsed;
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
                nodes: this.analysis?.nodes ?? null,
                timeMs: this.analysis?.timeMs ?? null,
                alternatives: this.analysis?.alternatives,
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
      this.activeMultiPv = 1;
      this.multiPvLines.clear();
      if (completedKind === "review" && completedReviewSession && completedReviewSession === this.reviewSession && completedReviewIndex !== null) {
        const session = completedReviewSession;
        session.analyses[completedReviewIndex] = this.analysis;
        session.index += 1;
        session.onProgress(session.index, session.requests.length);
        if (session.index >= session.requests.length) {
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
    let goCommand = `go depth ${this.pendingDepth}`;
    if (this.reviewSession) {
      this.activeKind = "review";
      this.activeReviewSession = this.reviewSession;
      this.activeReviewIndex = this.reviewSession.index;
      const request = this.reviewSession.requests[this.reviewSession.index];
      fen = request?.fen ?? null;
      goCommand = request?.goCommand ?? goCommand;
    } else if (this.pendingFen) {
      this.activeKind = "live";
      this.activeReviewSession = null;
      this.activeReviewIndex = null;
      fen = this.pendingFen;
      this.pendingFen = null;
    }
    if (!fen) return;
    const request = this.reviewSession?.requests[this.reviewSession.index];
    this.activeMultiPv = Math.max(1, Math.min(5, Math.floor(request?.multiPv ?? 1)));
    this.multiPvLines.clear();
    this.activeFen = fen;
    this.searching = true;
    this.status = "analyzing";
    this.analysis = null;
    this.publish();
    this.worker.postMessage(`setoption name MultiPV value ${this.activeMultiPv}`);
    this.worker.postMessage(`position fen ${fen}`);
    this.worker.postMessage(goCommand);
  }

  private fail(message: string) {
    this.terminateWorker();
    this.pendingFen = null;
    const session = this.reviewSession;
    this.reviewSession = null;
    session?.resolve({ status: "error", analyses: session.analyses, error: message });
    this.status = "error";
    this.error = message;
    this.publish();
  }

  private publish() {
    this.listener({ status: this.status, analysis: this.analysis, error: this.error, profile: this.profile, loadingProgress: this.loadingProgress });
  }

  private terminateWorker() {
    this.worker?.terminate();
    this.worker = null;
    this.progressPort?.close();
    this.progressPort = null;
    if (this.readyTimer !== null) window.clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.searching = false;
    this.ready = false;
    this.activeFen = null;
    this.activeKind = null;
    this.activeReviewIndex = null;
    this.activeReviewSession = null;
    this.activeMultiPv = 1;
    this.multiPvLines.clear();
    this.loadingProgress = null;
  }
}
