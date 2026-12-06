import type { ReviewMove } from "../lib/game-review";
import type { ReviewExplanation } from "../lib/review-narration";
import type { SpeechUiStatus } from "../lib/review-speech";

export type ReviewVoiceOption = { key: string; label: string };

type Props = {
  move: ReviewMove | null;
  explanation: ReviewExplanation | null;
  speechAvailable: boolean;
  speechStatus: SpeechUiStatus;
  autoNarration: boolean;
  speechRate: number;
  voiceOptions: ReviewVoiceOption[];
  selectedVoiceKey: string;
  expanded: boolean;
  showIdea: boolean;
  demoPly: number;
  demoLength: number;
  onSpeak: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onAutoNarration: (enabled: boolean) => void;
  onSpeechRate: (rate: number) => void;
  onVoice: (key: string) => void;
  onToggleExplanation: () => void;
  onToggleIdea: () => void;
  onBest: () => void;
  onShowLine: () => void;
  onRetry: () => void;
  onStepLine: (direction: -1 | 1) => void;
  onNextKeyMove: () => void;
  canNextKeyMove: boolean;
  retryAttempt: string | null;
  retryAttemptIsBest: boolean;
};

export function ReviewCoachPanel(props: Props) {
  const { move, explanation, speechAvailable, speechStatus, autoNarration, speechRate, voiceOptions,
    selectedVoiceKey, expanded, showIdea, demoPly, demoLength, onSpeak, onPause, onResume, onStop,
    onAutoNarration, onSpeechRate, onVoice, onToggleExplanation, onToggleIdea, onBest, onShowLine,
    onRetry, onStepLine, onNextKeyMove, canNextKeyMove, retryAttempt, retryAttemptIsBest } = props;
  const transcript = explanation ? expanded ? explanation.extendedText : explanation.shortText : "Select a move in the timeline to review its engine facts and continuation.";

  return <section className="panel review-coach-panel">
    <div className="panel-title"><div><span className="eyebrow">CHESSLENS COACH</span><h3>{move ? `Move ${move.ply}` : "Guided Review"}</h3></div>{move && <span className={`classification-pill ${move.classification.toLowerCase()}`}>{move.classification}</span>}</div>
    <div className="guided-primary-actions"><button onClick={onBest} disabled={!explanation?.bestMove}>Best</button><button onClick={onShowLine} disabled={!explanation?.legalVariation.length}>Show Moves</button><button onClick={onRetry} disabled={!move}>{retryAttempt ? "Try Again" : "Retry"}</button><button onClick={onNextKeyMove} disabled={!canNextKeyMove}>Next key move</button></div>
    <div className="review-voice-dock">
      <div className="review-narration-heading"><strong>Move explanation</strong><div><button className="review-speak-icon" onClick={onSpeak} disabled={!speechAvailable || !explanation} aria-label="Speak verified explanation" title="Speak explanation">◖))</button><span className="speech-state">{speechAvailable ? speechStatus : "Text only"}</span></div></div>
      <div className="speech-controls"><button onClick={onPause} disabled={!speechAvailable || speechStatus !== "speaking"}>Pause</button><button onClick={onResume} disabled={!speechAvailable || speechStatus !== "paused"}>Resume</button><button onClick={onStop} disabled={!speechAvailable || speechStatus === "idle"}>Stop</button></div>
      <div className="review-voice-options"><label className="speech-toggle"><input type="checkbox" checked={autoNarration} disabled={!speechAvailable} onChange={(event) => onAutoNarration(event.target.checked)} /><span>Auto-narrate moves</span></label><label className="review-voice-rate"><span>Rate {speechRate.toFixed(2)}×</span><input type="range" min="0.5" max="2" step="0.25" value={speechRate} onChange={(event) => onSpeechRate(Number(event.target.value))} /></label><label className="review-voice-select"><span>Voice</span><select value={selectedVoiceKey} onChange={(event) => onVoice(event.target.value)}><option value="">System default</option>{voiceOptions.map((voice) => <option key={voice.key} value={voice.key}>{voice.label}</option>)}</select></label></div>
      <p className="review-narration-transcript" aria-live="polite">{transcript}</p>
      {(!speechAvailable || speechStatus === "unavailable") && <small className="speech-fallback">Speech is unavailable. Read the transcript above.</small>}
    </div>
    {move && explanation ? <div className="review-coach-content">
      <div className="guided-move-facts"><div><span>PLAYED</span><strong>{move.san}</strong></div><div><span>ENGINE ALTERNATIVE</span><strong>{explanation.bestMove?.san ?? "Unavailable"}</strong></div><div><span>LOSS · MOVER POV</span><strong>{move.centipawnLoss === null ? "Mate / unavailable" : `${move.centipawnLoss} cp`}</strong></div></div>
      {retryAttempt && <p className={`review-attempt-feedback ${retryAttemptIsBest ? "matched" : ""}`}>Your move: <strong>{retryAttempt}</strong>. {retryAttemptIsBest ? "It matches Stockfish's top move." : `Stockfish's verified alternative is ${explanation.bestMove?.san ?? "unavailable"}.`}</p>}
      <p className="guided-engine-consequence">{explanation.engineFacts[0]} {explanation.engineFacts.find((fact) => fact.startsWith("The White-perspective") || fact.startsWith("Stockfish did not return scores"))}</p>
      <div className="guided-continuation"><strong>ENGINE CONTINUATION</strong><span>{explanation.legalVariation.length ? explanation.legalVariation.join(" · ") : "No legal principal variation returned."}</span></div>
      <div className="guided-actions"><button className={showIdea ? "selected" : ""} onClick={onToggleIdea}>Show Idea</button><button className={expanded ? "selected" : ""} onClick={onToggleExplanation}>{expanded ? "Less" : "Explain More"}</button></div>
      {demoLength > 0 && <div className="guided-line-controls"><span>LINE · {demoPly}/{demoLength}</span><button onClick={() => onStepLine(-1)} disabled={demoPly <= 0}>Previous</button><button onClick={() => onStepLine(1)} disabled={demoPly >= demoLength}>Next</button></div>}
      {showIdea && <div className="guided-idea"><strong>Verified engine and board facts</strong><ul>{explanation.engineFacts.map((fact, index) => <li key={`${index}-${fact}`}>{fact}</li>)}</ul><strong>Strategic inference</strong><p>{explanation.strategicInference}</p></div>}
      {expanded && <div className="guided-explain-more"><strong>Score perspective</strong><p>Evaluations are from White's perspective. Centipawn loss is from the mover's perspective; mate scores stay separate.</p></div>}
      {move.mateNote && <div className="guided-mate-note">{move.mateNote}</div>}
    </div> : <div className="review-empty">Analyze the game, then select a move below to see its played move, strongest alternative and verified line.</div>}
  </section>;
}
