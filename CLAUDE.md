# Yomeru — Compute & Coordination Notes (for Claude Code)

Read `DESIGN.md` for architecture. GitHub repository, public: quinzdom/yomeru (code and documents only; never commit `data/`, the packs or fonts). This file documents local compute safeguards set up on 2026-12-23 so agents don't thrash the 16 GB / 8-core fanless M3 MacBook Air.

## Active Compute Safeguards
- **Always wrap heavy commands (>20s CPU or >500 MB RAM) in `tools/heavy.sh`.**
  - `tools/heavy.sh` now uses an atomic kernel `fcntl.flock` (fixed the old `mkdir`/`rm -rf` race), runs at `nice 5`, and exports `YOMERU_MAX_JOBS=4` + `UV_THREADPOOL_SIZE=4` (matches the M3's 4 performance cores).
- **Live governor (`tools/governor.py`)** may be running in the background during heavy multi-agent sessions.
  - It serializes un-timed heavy `node`/`python3` jobs (`MAX_ACTIVE=1`, FIFO, prioritizing `heavy.lock` holders) via `SIGSTOP`/`SIGCONT` so RAM stays out of swap.
  - It **never** pauses `timeout`-wrapped commands, `node --test`, or short (<8s) scripts, and auto-exits after 15 min idle.
  - Check status: `python3 tools/governor.py --status`
  - Resume all & stop: `python3 tools/governor.py --resume-all`
- **Do not run 4 heavy pipelines simultaneously on this Mac.** Keep at most 1 heavy compute pipeline active; queue the rest.

## Recent Infra Optimizations (do not duplicate)
- `tools/heavy.sh`: atomic `flock` + `YOMERU_MAX_JOBS=4` default.
- `tools/bench/{bench.js,race.js}` & `tools/feedbench/feedbench.js`: honor `YOMERU_MAX_JOBS` (capped at 4 locally via `heavy.sh`, scales up to `nproc` on cloud).
- `tools/bench/score.js`: zero-alloc `bootstrapComposites()` (exact same output; `selftest.test.js` passes).
- `tools/feedbench/run.js`: persistent warm worker pool + mtime-keyed `loadPool()` cache + single main-thread `checkContract()`.
- `tools/cloud_run.sh`: rsync/SSH offloader for a 16–32 vCPU Linux box (`YOMERU_REMOTE=user@host`; excludes `ios/`, `data/local/`, `data/raw/` by default).

## Pending Code Speedups (left untouched to avoid colliding with active edits)
Apply these once your current edits on these files settle:
1. **`tools/build_sentences.mjs` (~2.5–3 GB RAM savings)**: in the `for await (const r of analysed(...))` loop, `seen.set(key, r)` retains ~350K full sentence objects in memory forever, even though only `kaishi`/`eggrolls` (`isDeck(r)`) ever have `r.audio`. Store `isDeck(r) ? r : null` in `seen` and call `seen.clear()` right after the loop.
2. **`tools/build_sentences.choose.mjs` (`margins()`, ~3× faster)**: precompute `hira(q.read || '\u0000')` once per `p.alt` entry before the `for (const [...] of toks)` loop instead of recomputing per token.
3. **`engine/candidates/main.js` (~77% of `bench.js` runtime, ~3–5× speedup possible)**: `refit()` currently runs full Fisher scoring (`fit(h, 12)`) on all 54 grid points on every question `n < 200`, even points with posterior weight `h.w < 1e-6`, and allocates fresh `Float64Array`s in `fit()`/`shape()`/`moments()`. Pruning negligible grid points (with periodic refresh) and reusing scratch buffers cuts `candMs` sharply.
