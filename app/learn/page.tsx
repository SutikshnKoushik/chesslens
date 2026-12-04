import Link from "next/link";

const principles = [
  { number: "01", title: "Control the centre", description: "The central squares e4, d4, e5 and d5 are important because pieces placed near the centre can influence more of the board. A central pawn move can also open lines for your bishops and queen.", example: "A first move such as 1. e4 or 1. d4 fights for central space." },
  { number: "02", title: "Develop your pieces", description: "Bring your knights and bishops into the game. A piece on its starting square usually has fewer useful options than a developed piece controlling active squares.", example: "A common beginner-friendly sequence is Nf3 and Bc4, depending on Black's replies." },
  { number: "03", title: "Keep your king safe", description: "Castling usually moves your king away from the centre and brings a rook closer to the middle. Do not delay king safety just to make random pawn moves.", example: "After developing the pieces between your king and rook, look for a safe opportunity to castle." },
];

export default function LearnPage() {
  return (
    <main className="learn-shell">
      <header className="learn-header"><Link href="/" className="brand-lockup"><span className="brand-mark">♞</span><span><strong>ChessLens</strong><small>YOUR PERSONAL CHESS ACADEMY</small></span></Link><Link href="/" className="back-link">← Back to analysis</Link></header>
      <section className="lesson-hero"><span className="eyebrow">BEGINNER PATH · LESSON 01</span><h1>How to start a chess game</h1><p>You don't need to memorise an opening. Learn three principles that help you choose sensible moves in many different positions.</p><div className="lesson-meta"><span>◷ 5 min read</span><span>♟ Starting from zero</span><span className="lesson-status">FOUNDATION</span></div></section>
      <section className="lesson-content">
        <div className="lesson-main">
          <div className="lesson-intro"><strong>The opening is not a memorisation test.</strong><p>In the first part of a chess game, both players are trying to bring their pieces into useful positions, influence the centre and make their kings safer. These ideas are more important than remembering the name of an opening.</p></div>
          {principles.map((principle) => <article className="principle-card" key={principle.number}><div className="principle-number">{principle.number}</div><div><h2>{principle.title}</h2><p>{principle.description}</p><div className="example-box"><span>EXAMPLE</span>{principle.example}</div></div></article>)}
          <div className="lesson-check"><span className="eyebrow">YOUR MOVE CHECKLIST</span><h2>Before every move, ask:</h2><ol><li>What is my opponent threatening?</li><li>Are any of my pieces undefended?</li><li>Can I improve a piece or fight for the centre?</li><li>Is my king safe?</li></ol></div>
          <div className="lesson-footer"><div><span className="eyebrow">LESSON 01 COMPLETE</span><h2>Now put the ideas on the board.</h2><p>Open the analysis board and try a few opening moves. Think about the purpose of each move instead of trying to remember a sequence.</p></div><Link href="/" className="action-link">Open chessboard <span>→</span></Link></div>
        </div>
        <aside className="lesson-side"><div className="lesson-side-card"><span className="eyebrow">YOUR LEARNING PATH</span><div className="path-step active-step"><span>01</span><div><strong>Opening principles</strong><small>You're here · Beginner</small></div></div><div className="path-step"><span>02</span><div><strong>Piece safety</strong><small>Coming next</small></div></div><div className="path-step"><span>03</span><div><strong>Checks, captures & threats</strong><small>Coming next</small></div></div><div className="path-step"><span>04</span><div><strong>Basic tactics</strong><small>Coming next</small></div></div><div className="path-step"><span>05</span><div><strong>Checkmate patterns</strong><small>Coming next</small></div></div></div><div className="lesson-side-note"><span>✦</span><strong>One idea at a time</strong><p>Understanding one principle deeply is better than memorising ten moves without knowing why they work.</p></div></aside>
      </section>
      <footer className="footer-line"><span>CHESSLENS · LEARN TO SEE THE BOARD</span><span>Beginner path / Lesson 01</span></footer>
    </main>
  );
}
