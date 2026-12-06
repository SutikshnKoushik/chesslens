# ChessLens v0.4 — Interactive chess coach

ChessLens is an analysis-first chess platform with a teaching system built into its product direction. v0.4 adds beginner lessons with engine-checked candidate moves, hints, local progress and review-to-practice exercises.

## Included

- Interactive 8×8 chessboard with legal moves powered by `chess.js`.
- Select a piece and see legal destinations.
- Automatic queen promotion with a choice of queen, rook, bishop or knight.
- Undo and restart.
- Move list with clickable positions; jumping to a move replays the game to restore the complete position state.
- Import PGN and copy/export the current game as PGN.
- Beginner lesson: opening principles, without memorising variations.
- Coach reminder panel to establish the think-before-you-move habit.
- Browser-based Stockfish evaluation, principal variation and best-move arrow.
- Full-game review with an evaluation graph, move classifications and clickable position history.
- Review playback with move stepping, speed controls, a progress slider and keyboard navigation.
- PGN player-side selection with own-move filters and side-specific mistake and missed-alternative statistics.
- ChessLens Coach narration based on verified played-move facts, Stockfish evaluations and legal principal variations, with browser speech controls and a text transcript.
- White-perspective centipawn loss, separate mate-score handling, progress and cancellation.
- Six beginner lesson categories: Fundamentals, Tactics, Calculation, Opening Principles, Strategy and Endgames.
- Interactive candidate move checks, progressive hints and engine-sourced solution lines.
- Mistake and blunder positions can be practiced from their original pre-move positions.
- Lesson attempts, successful solutions, completions and hint usage persist in browser local storage.

## Requirements

- Node.js 20.9 or newer.
- npm.

## Run locally (Windows PowerShell)

```powershell
cd path\to\chesslens-v0.1
npm install
npm run dev
```

Open http://localhost:3000.

## Verify a production build

```powershell
npm run typecheck
npm test
npm run build
```

## Project structure

```text
app/
  globals.css        App and board styling
  layout.tsx         Root layout and metadata
  page.tsx           Interactive analysis board
  components/        Reusable coach panel
  lib/               Engine, game review, lesson and progress logic
  learn/page.tsx     Beginner lesson introduction
tests/
  game-review.test.mjs
package.json
README.md
```

## Architecture decisions

- `chess.js` is the rules authority. The UI does not implement chess movement rules itself.
- The game is kept in a `Chess` instance; undo, PGN replay and imports use the library's state-aware operations.
- Stockfish.js 19.0.1 lite single-threaded WASM runs in a browser Worker through a reusable TypeScript UCI adapter. Current-position analysis, White-perspective evaluation, SAN principal variations, a best-move arrow and engine controls are included.
- Live board analysis, game review and coach checks share one adapter and serialize searches through the same worker.
- Review narration generation is separate from the browser SpeechSynthesis controller; chess facts and PV moves are verified with `chess.js` before narration.
- Lesson setup sequences and positions are validated by `chess.js`; candidate move acceptance compares the played continuation with the engine reference.
- The default coach explanation provider describes only facts derived from a legal first move and the returned principal variation. An explanation-service interface is available for a future AI provider, but v0.4 requires no API key.
- Teaching explanations must be grounded in engine variations or curated lesson content. The language model should not invent legal moves or evaluations.
- Local analysis does not require a database, sign-in, or API key.

## Planned milestones

1. **v0.1 — Board foundation (this build):** legal chessboard, move history, PGN, beginner lesson.
2. **v0.2 — Engine analysis:** Stockfish WebAssembly in a Web Worker, evaluation, principal variation and best-move arrows.
3. **v0.3 — Game review:** review every recorded move with engine comparisons and inspect each classification against returned analysis.
4. **v0.4 — Interactive chess coach (this build):** beginner lessons, engine-checked candidate moves, hints, progress and review-to-practice.
5. **v0.5 — Personal progress:** recurring mistake patterns, training recommendations and saved games.
6. **Later:** accounts, cloud storage, opening explorer, puzzle generator and multiplayer.

## Engine assets and license

The Stockfish 19.0.1 lite single-threaded JavaScript and WASM files are copied from the pinned npm dependency into `public/engine` by `npm run copy:engine`. Run this after installing dependencies if you need to regenerate the files. Stockfish.js is distributed under GPL-3.0; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the included license at `public/engine/Stockfish-COPYING.txt`.

## Review thresholds and limits

Review uses the centipawn loss from a move's mover perspective. The default, editable cutoffs are **Best ≤10 cp**, **Good ≤50 cp**, **Inaccuracy ≤100 cp**, **Mistake ≤200 cp**, and **Blunder >200 cp**. These are heuristics, not universal labels: they depend on Stockfish 19 lite's depth-8 search, may change with search settings, and do not measure practical difficulty or human intent. Mate scores are handled as outcome transitions and never converted to centipawns. When either position lacks a comparable centipawn score, no centipawn loss is reported.

Game Highlights includes an original ChessLens accuracy estimate: each move with comparable centipawn scores earns 100/90/70/40/0 points for Best/Good/Inaccuracy/Mistake/Blunder, and the report shows their rounded average plus the number of included moves. Mate-only and unscored positions are excluded. This is a transparent category-weighted summary, not a Stockfish metric and not a reproduction of another site's scoring formula. Game Review defaults to depth 8 for modest hardware; the Highlights view allows depth 6, 8, 10, or 12 and searches positions sequentially through the shared worker.

## Engine profiles and two-pass review

Quick is the default and uses Stockfish 19 Lite Single. Balanced uses the same lite engine with a larger node budget. Deep loads Stockfish 19 Full Single only when selected; its default scan budget is 400 ms per position. The Pass A budget is configurable, and Pass B uses a profile multiplier on suspicious moves and selected critical positions. Pass B searches the root for the best move, forces the actual played UCI move from that same root with `searchmoves`, and searches the resulting position for the opponent's best response. The shared worker serializes all searches; MultiPV is 1 for primary analysis and alternatives are searched on demand.

The interface includes a 1.2-second benchmark action that reports nodes/s from the current browser and selected profile. No benchmark figure is assumed or claimed by the project. Results vary by browser, CPU, power mode and thermal conditions. Full Single's approximately 95 MB WASM file is generated locally from the exact `stockfish@19.0.1` package by `npm run copy:engine`; the generated binary is ignored by Git. No cross-origin isolation is required. Stockfish remains GPL-3.0; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Review labels remain heuristic and depend on search budget and engine version. Mate outcomes are compared separately from centipawns. UCI principal variations are replayed and truncated at the first illegal move using `chess.js`. Training records now have a reusable local data shape for the source game and position, mistake category, candidate solution, attempts, hint usage and review date; this milestone does not schedule or personalize training.

## Known limitations

- PGN loading works for a single game and uses the parser defaults from `chess.js`.
- Live analysis uses depth 16; full-game review defaults to depth 8 and evaluates each recorded position sequentially to limit laptop load. The Guided Review presents White-relative evaluation facts, mover-relative loss, legal replayable PV moves and verified board facts; when these facts do not establish an explanation, Coach says the engine prefers its alternative without guessing why.
- Coach move checks also use depth 8. Other legal moves within 40 cp of the engine reference are accepted; this fixed tolerance is a lightweight heuristic, not a guarantee of strategic equivalence. Mate scores are compared by outcome and never converted to cp.
- Lessons are curated starter exercises, one per category. Local progress is stored only in this browser and does not sync across devices.
- Coach explanations describe the verified engine line and its legal move facts; they do not provide free-form strategic narration in this release.
- The move labels are engine heuristics, not a measure of player intent or the difficulty of finding a move.
- Games and review reports are not persisted. Refreshing the page starts a fresh game, while coach counters remain local.
- The imported game's selected player side is kept with that game in the current browser session; it is not persisted after refresh. Speech availability and voices depend on the browser and installed system voices.
- This is a starter milestone, not a finished Chess.com replacement.
