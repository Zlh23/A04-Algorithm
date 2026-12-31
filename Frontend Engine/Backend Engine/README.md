# Algorithm B Node.js backend

The Algorithm B service is a Node.js HTTP server. It owns request validation, job scheduling and deduplication, progress snapshots, persistent hash caching, cache clearing, and health reporting. Layout work runs off the HTTP event loop in a `worker_threads` worker.

The worker loads the shared TypeScript Algorithm B layout and exact-routing implementation directly. Candidate batches are compiled with project-local CUDA NVRTC and scored on the NVIDIA device through the CUDA driver; exact routes and geometry acceptance remain in the shared TypeScript implementation. The health endpoint identifies the native CUDA executor, and score responses report the GPU candidate count and elapsed device execution time. Oversized graphs are rejected explicitly instead of returning fabricated invalid candidates.

## Development

From `Frontend Engine/`, run:

```sh
npm run dev
```

The launcher starts the Node.js service, waits for `/health`, and then starts Next.js. Ctrl+C stops both child processes. `npm run dev:next` starts only Next.js for frontend work when a Node.js backend is already running.

The backend listens on `127.0.0.1:3022` by default. Set `ALGORITHM_B_HOST` and `ALGORITHM_B_PORT` to configure its bind address. `ALGORITHM_B_BACKEND_URL` configures the Next.js proxy target.

Completed results are stored as one JSON file per normalized request hash under `Backend Engine/data/layout-cache/jobs/` by default. Set `ALGORITHM_B_CACHE_DIR` to place the local cache elsewhere. The hash includes the full graph, options, contract version, and Algorithm B cache version. Identical requests reuse the saved result. A cache miss is queued and returns immediately; queued and running jobs are deduplicated by hash. Queued or running jobs resume after a backend restart, and result writes use an atomic rename.

## API

- `GET /health` reports service readiness, Algorithm B identity, and the candidate-scoring executor.
- `POST /v1/algorithm-b/layout` accepts `contractVersion: 1`, a FreePort graph, and bounded search options; it immediately returns `{ hash, status, cacheHit, result?, error? }`. A cache hit returns `completed`; a miss returns `queued` or `running`.
- `GET /v1/algorithm-b/layout/{hash}` returns the saved job state and, when complete, the full Algorithm B snapshot and timing metadata.
- `POST /v1/algorithm-b/layout/cache/clear` clears one inactive request result.
- `POST /v1/algorithm-b/score-candidates` scores a bounded candidate batch in the Node.js worker.

The job becomes `failed` when Algorithm B cannot find a valid layout within its configured search budget. It does not substitute another algorithm.

## Run

From `Frontend Engine/`:

```sh
npm run backend:start
```

## CUDA setup

The backend needs an NVIDIA driver and Python 3. Install the pinned CUDA compiler/runtime wheels into the project-local vendor directory with:

```sh
python3 -m pip install --target vendor/cuda-nvrtc 'nvidia-cuda-nvrtc-cu12==12.9.86' 'nvidia-cuda-runtime-cu12==12.9.79'
```

The backend compiles its candidate kernel with NVRTC at runtime, so `nvcc` is not required. Set `PYTHON` to select a Python executable when `python3` is not the desired interpreter.
