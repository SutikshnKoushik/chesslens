# ChessLens v0.3 — Full game review

ChessLens is an analysis-first chess platform with a teaching system built into its product direction. v0.3 adds a sequential full-game review to the Stockfish analysis board while preserving board, PGN and lesson features.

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
- White-perspective centipawn loss, separate mate-score handling, progress and cancellation.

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
  learn/page.tsx     First beginner lesson
package.json
README.md
```

## Architecture decisions

- `chess.js` is the rules authority. The UI does not implement chess movement rules itself.
- The game is kept in a `Chess` instance; undo, PGN replay and imports use the library's state-aware operations.
- Stockfish.js 19.0.1 lite single-threaded WASM runs in a browser Worker through a reusable TypeScript UCI adapter. Current-position analysis, White-perspective evaluation, SAN principal variations, a best-move arrow and engine controls are included.
- Teaching explanations must be grounded in engine variations or curated lesson content. The language model should not invent legal moves or evaluations.
- Local analysis does not require a database, sign-in, or API key.

## Planned milestones

1. **v0.1 — Board foundation (this build):** legal chessboard, move history, PGN, beginner lesson.
2. **v0.2 — Engine analysis:** Stockfish WebAssembly in a Web Worker, evaluation, principal variation and best-move arrows.
3. **v0.3 — Game review (this build):** review every recorded move with engine comparisons and inspect each classification against returned analysis.
4. **v0.4 — Teaching mode:** guided questions, hints, tactical themes and beginner curriculum.
5. **v0.5 — Personal progress:** recurring mistake patterns, training recommendations and saved games.
6. **Later:** accounts, cloud storage, opening explorer, puzzle generator and multiplayer.

## Engine assets and license

The Stockfish 19.0.1 lite single-threaded JavaScript and WASM files are copied from the pinned npm dependency into `public/engine` by `npm run copy:engine`. Run this after installing dependencies if you need to regenerate the files. Stockfish.js is distributed under GPL-3.0; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the included license at `public/engine/Stockfish-COPYING.txt`.

## Review thresholds and limits

Review uses the centipawn loss from a move's mover perspective. The default, editable cutoffs are **Best ≤10 cp**, **Good ≤50 cp**, **Inaccuracy ≤100 cp**, **Mistake ≤200 cp**, and **Blunder >200 cp**. These are heuristics, not universal labels: they depend on Stockfish 19 lite's depth-8 search, may change with search settings, and do not measure practical difficulty or human intent. Mate scores are handled as outcome transitions and never converted to centipawns. When either position lacks a comparable centipawn score, no centipawn loss is reported.

## Known limitations

- PGN loading works for a single game and uses the parser defaults from `chess.js`.
- Live analysis uses depth 16; full-game review defaults to depth 8 and evaluates each recorded position sequentially to limit laptop load.
- The move labels are engine heuristics, not a measure of player intent or the difficulty of finding a move.
- There is no persistent storage yet. Refreshing the page starts a fresh game.
- This is a starter milestone, not a finished Chess.com replacement.
