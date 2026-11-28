# png-squeeze entry — minotaur (pure TypeScript)

Pure TypeScript/Node PNG re-encoder: colour-type selection (palette / grey / grey-alpha / RGB / RGBA
with alpha preserved), filter selection by probe (per-row min-sum heuristic + all five global filter
types, probed with level-1 deflate, top-2 re-probed at level 6), best-of zlib strategies. No binaries,
no child processes, no network. Deterministic: fixed options, no clock reads.
