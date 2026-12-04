import Link from "next/link";

const challenges = [
  ["01", "Fundamentals", "Find the center."],
  ["02", "Tactics", "Spot a forcing move."],
  ["03", "Calculation", "Choose a candidate. Follow the engine line."],
  ["04", "Opening principles", "Develop while watching king safety."],
  ["05", "Strategy", "Improve a piece."],
  ["06", "Endgames", "Bring the king toward its target."],
];

export default function LearnPage() {
  return <main className="learn-shell">
    <header className="learn-header"><Link href="/" className="brand-lockup"><span className="brand-mark">♞</span><span><strong>ChessLens</strong><small>YOUR PERSONAL CHESS ACADEMY</small></span></Link><Link href="/" className="back-link">← Back to analysis</Link></header>
    <section className="lesson-hero"><span className="eyebrow">LEARN / BEGINNER PATH</span><h1>Learn by moving.</h1><p>One board. One mission at a time.</p><div className="lesson-meta"><span>Interactive challenges</span><span>Stockfish checked</span><span className="lesson-status">BEGINNER</span></div></section>
    <section className="coach-learn-grid" aria-label="Challenge categories">
      {challenges.map(([number, title, mission]) => <Link key={number} href={`/?view=coach`} className="coach-learn-card"><span>{number}</span><div><strong>{title}</strong><small>{mission}</small></div><b aria-hidden="true">→</b></Link>)}
    </section>
    <div className="lesson-footer"><div><span className="eyebrow">READY?</span><h2>Start with the board.</h2><p>Select a move. Get an immediate engine check.</p></div><Link href="/?view=coach" className="action-link">Start a challenge <span>→</span></Link></div>
    <footer className="footer-line"><span>CHESSLENS · LEARN TO SEE THE BOARD</span><span>Six beginner challenge types</span></footer>
  </main>;
}
