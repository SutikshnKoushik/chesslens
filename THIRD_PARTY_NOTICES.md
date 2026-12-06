# Third-party notices

## Stockfish.js 19.0.1

ChessLens uses the Lite Single build of Stockfish.js 19.0.1 by default and can load the optional Full Single build on demand. Both come from the pinned npm package [`stockfish@19.0.1`](https://www.npmjs.com/package/stockfish), published by Nathan Rugg and contributors. The engine is licensed under GNU General Public License v3.0 (GPL-3.0). The corresponding license text is included at [`public/engine/Stockfish-COPYING.txt`](public/engine/Stockfish-COPYING.txt).

The upstream project and source code are available at [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js). Engine loaders, WASM assets, and the license text in `public/engine` are copied from the installed package by running `npm run copy:engine`. The Full Single WASM file is generated locally and ignored by Git because it is approximately 95 MB; deployments must run the copy script as part of asset preparation so the optional Deep profile can load it.
