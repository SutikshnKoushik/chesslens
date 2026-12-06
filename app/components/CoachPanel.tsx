"use client";

import { useState } from "react";
import type { CoachExercise, CoachProgress } from "../lib/coach";
import { COACH_LESSONS, LESSON_CATEGORIES, type CoachLesson } from "../lib/coach-lessons";
import { WorkspaceTabPanel, WorkspaceTabs } from "./WorkspaceTabs";

export type CoachPanelStatus = "idle" | "running" | "complete" | "cancelled" | "error";

type CoachPanelProps = {
  exercise: CoachExercise | null;
  selectedLessonId: string;
  progress: CoachProgress;
  hintIndex: number;
  status: CoachPanelStatus;
  candidateSan: string | null;
  candidateAccepted: boolean | null;
  demoPly: number;
  demoTotal: number;
  feedback: string | null;
  engineLine: string | null;
  explanation: string | null;
  solution: string | null;
  solutionRevealed: boolean;
  onSelectLesson: (lesson: CoachLesson) => void;
  onSubmit: () => void;
  onReveal: () => void;
  onNextHint: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onNext: () => void;
  onReplay: () => void;
  onStartDemo: () => void;
  onStepDemo: () => void;
  onStopDemo: () => void;
};

export function CoachPanel(props: CoachPanelProps) {
  const [activeTab, setActiveTab] = useState<"learn" | "demonstration" | "practice" | "why" | "progress">("learn");
  const { exercise, selectedLessonId, progress, hintIndex, status, candidateSan, candidateAccepted, feedback,
    engineLine, explanation, solution, solutionRevealed, demoPly, demoTotal, onSelectLesson, onSubmit, onReveal, onNextHint,
    onCancel, onRetry, onNext, onReplay, onStartDemo, onStepDemo, onStopDemo } = props;
  const lesson = COACH_LESSONS.find((item) => item.id === selectedLessonId) ?? COACH_LESSONS[0];
  const completedCount = progress.completedLessonIds.filter((id) => COACH_LESSONS.some((item) => item.id === id)).length;
  const hints = exercise?.hints ?? lesson.hints;
  const activeHint = hints[hintIndex];
  const title = exercise?.title ?? lesson.title;
  const canReplayDemo = exercise?.category === "Calculation" || exercise?.category === "Review practice"
    ? Boolean(engineLine)
    : Boolean(exercise?.visual.replayMoves?.length ?? lesson.visual.replayMoves?.length);

  return <div className="coach-workspace-tabs">
    <WorkspaceTabs id="learn-workspace" label="Learn and coach workspace" value={activeTab} onChange={setActiveTab} tabs={[{ id: "learn", label: "Learn" }, { id: "demonstration", label: "Demonstration" }, { id: "practice", label: "Practice" }, { id: "why", label: "Why?" }, { id: "progress", label: "Progress" }]} />
    <WorkspaceTabPanel id="learn-workspace" tabId={activeTab}>
    {activeTab === "learn" && <section className="panel coach-path-panel">
      <div className="panel-title"><div><span className="eyebrow">LEARN / BEGINNER PATH</span><h3>Choose a challenge</h3></div><span className="live-chip">{completedCount}/{COACH_LESSONS.length} DONE</span></div>
      <div className="coach-progress-summary"><div><strong>{completedCount}</strong><span>completed</span></div><div><strong>{progress.attempts}</strong><span>attempts</span></div><div><strong>{progress.successfulSolutions}</strong><span>solved</span></div><div><strong>{progress.hintUsage}</strong><span>hints</span></div></div>
      <div className="coach-category-list">
        {LESSON_CATEGORIES.map((category, index) => {
          const item = COACH_LESSONS.find((entry) => entry.category === category);
          if (!item) return null;
          const done = progress.completedLessonIds.includes(item.id);
          return <button key={category} className={`coach-category ${selectedLessonId === item.id ? "selected" : ""}`} onClick={() => onSelectLesson(item)} aria-current={selectedLessonId === item.id ? "step" : undefined}>
            <span className="coach-category-marker">{done ? "✓" : String(index + 1).padStart(2, "0")}</span>
            <span><strong>{category}</strong><small>{item.title}</small></span><span className="coach-category-arrow">›</span>
          </button>;
        })}
      </div>
    </section>}

    {activeTab === "practice" && <section className="panel coach-exercise-panel">
      <div className="panel-title"><div><span className="eyebrow">{exercise?.category ?? lesson.category} · CHALLENGE</span><h3>{title}</h3></div>{exercise?.category === "Review practice" && <span className="review-practice-chip">FROM REVIEW</span>}</div>
      <div className="coach-exercise-content">
        <div className="coach-mission"><span>MISSION</span><strong>{exercise?.mission ?? lesson.mission}</strong></div>
        <div className="coach-question"><span>YOUR MOVE</span><strong>{exercise?.question ?? lesson.question}</strong></div>
        <details className="coach-why"><summary>Why?</summary><p>{exercise?.explanation ?? lesson.explanation}</p></details>
        {candidateSan && <div className={`coach-candidate ${candidateAccepted === null ? "" : candidateAccepted ? "accepted" : "rejected"}`} role="status">
          <span>Your move</span><strong>{candidateSan}</strong><small>{candidateAccepted === null ? "Ready to check" : candidateAccepted ? "✓ Stockfish accepts this move" : "↻ Try another move"}</small>
        </div>}
        {status === "running" && <div className="coach-thinking" role="status"><span className="thinking-pulse" /> Stockfish is checking…</div>}
        {feedback && <div className={`coach-feedback ${status === "complete" ? candidateAccepted ? "complete" : "retry-feedback" : status === "error" ? "error" : ""}`} role="status"><strong>{status === "complete" ? candidateAccepted ? "Challenge complete" : "Keep looking" : status === "error" ? "Could not verify" : status === "cancelled" ? "Check cancelled" : "Engine check"}</strong><p>{feedback}</p>{engineLine && <small>PV · {engineLine}</small>}{explanation && <details className="coach-why coach-engine-why"><summary>Why this move?</summary><p>{explanation}</p></details>}</div>}
        {solutionRevealed && solution && <div className="coach-solution"><span>STOCKFISH LINE STARTS</span><strong>{solution}</strong><button className="coach-replay-button" onClick={onReplay}>↻ Replay on board</button></div>}
        {activeHint && <div className="coach-hint" aria-live="polite"><span>HINT {hintIndex + 1} / {hints.length}</span><p>{activeHint.text}</p></div>}
        {canReplayDemo && <div className="coach-demo-controls"><span>{demoTotal > 0 ? `DEMO · STEP ${demoPly}/${demoTotal}` : "BOARD DEMO"}</span>{demoTotal > 0 ? <><button className="coach-secondary-action" onClick={onStepDemo}>Next step</button><button className="coach-secondary-action" onClick={onStopDemo}>Close demo</button></> : <button className="coach-secondary-action" onClick={onStartDemo}>Replay line step by step</button>}</div>}
        <div className="coach-actions">
          <button className="action-button" onClick={onSubmit} disabled={!candidateSan || status === "running"}>Check move</button>
          <button className="coach-secondary-action" onClick={onNextHint} disabled={status === "running" || hintIndex >= hints.length - 1}>Hint</button>
          {!solutionRevealed && <button className="coach-secondary-action" onClick={onReveal} disabled={status === "running"}>Show solution</button>}
          {status === "running" && <button className="coach-secondary-action" onClick={onCancel}>Cancel</button>}
          <button className="coach-secondary-action" onClick={onRetry}>Retry</button>
          {(candidateAccepted || solutionRevealed) && <button className="coach-secondary-action" onClick={onNext}>Next challenge</button>}
        </div>
      </div>
    </section>}
    {activeTab === "demonstration" && <section className="panel coach-exercise-panel"><div className="panel-title"><div><span className="eyebrow">{lesson.category} · VISUAL DEMONSTRATION</span><h3>{lesson.title}</h3></div></div><div className="coach-exercise-content"><div className="coach-mission"><span>OBJECTIVE</span><strong>{lesson.mission}</strong></div><p className="coach-lesson-explanation">Follow the marked squares and arrows on the board. Moves are replayed from the validated lesson line.</p>{canReplayDemo ? <div className="coach-demo-controls"><span>{demoTotal > 0 ? `DEMO · STEP ${demoPly}/${demoTotal}` : "BOARD DEMO"}</span>{demoTotal > 0 ? <><button className="coach-secondary-action" onClick={onStepDemo}>Next step</button><button className="coach-secondary-action" onClick={onStopDemo}>Close demo</button></> : <button className="coach-secondary-action" onClick={onStartDemo}>Replay line step by step</button>}</div> : <p className="review-empty">No verified replay line is available for this exercise.</p>}</div></section>}
    {activeTab === "why" && <section className="panel coach-exercise-panel"><div className="panel-title"><div><span className="eyebrow">VERIFIED LESSON FACTS</span><h3>{title}</h3></div></div><div className="coach-exercise-content"><div className="coach-question"><span>THE IDEA</span><strong>{exercise?.explanation ?? lesson.explanation}</strong></div>{explanation && <div className="coach-feedback"><strong>Engine check</strong><p>{explanation}</p>{engineLine && <small>PV · {engineLine}</small>}</div>}</div></section>}
    {activeTab === "progress" && <section className="panel coach-path-panel"><div className="panel-title"><div><span className="eyebrow">LOCAL LEARNING RECORD</span><h3>Your progress</h3></div><span className="live-chip">{completedCount}/{COACH_LESSONS.length} DONE</span></div><div className="coach-progress-summary"><div><strong>{completedCount}</strong><span>completed lessons</span></div><div><strong>{progress.attempts}</strong><span>attempts</span></div><div><strong>{progress.successfulSolutions}</strong><span>successful solutions</span></div><div><strong>{progress.hintUsage}</strong><span>hints used</span></div></div><div className="coach-category-list">{COACH_LESSONS.map((item) => <div className="coach-category" key={item.id}><span className="coach-category-marker">{progress.completedLessonIds.includes(item.id) ? "✓" : "—"}</span><span><strong>{item.category}</strong><small>{item.title}</small></span></div>)}</div></section>}
    </WorkspaceTabPanel>
  </div>;
}
