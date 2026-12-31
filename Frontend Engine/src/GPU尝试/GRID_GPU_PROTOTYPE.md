# Isolated all-GPU grid layout prototype

Long-term research context, formal Algorithm B loss and hard geometry contract, native-019 port/group reference, route-order history, strict-grid distinctions, and future experiment boundaries are recorded in [GRID_GPU_RESEARCH.md](./GRID_GPU_RESEARCH.md).

Run from `Frontend Engine` with:

```sh
node scripts/grid-gpu-prototype.mjs
node --experimental-strip-types scripts/grid-gpu-prototype-diagnose.mjs
```

This experiment is isolated from the production Algorithm B search and cache. It uses the native `Test/fixtures/superwork-backend-019.json` FreePortGraph: 8 Nodes, 20 declared Ports, 10 single-target relations, and one Backend container Group. Source Port IDs, labels, ownership, order, and exact boundary anchors are kept. Outputs use East and inputs use West. This fixture has no fanout, so the prototype does not yet cover fanout trees.

Placement and routing use an 8 px lattice. The Group header is 24 px so its top frame also lands on the lattice. Each CUDA chain retains Node cells, per-edge route-option choices, generated full orthogonal paths, and the complete route-contact/bend/length score. Proposals rotate through a one-cell Node move, one-edge route-option change, and a GPU conflict-component rip-up/reroute. All geometry checks, route generation, objective evaluation, SA acceptance/rollback, and incumbent updates run on the GPU. The host uploads the frozen graph/config, launches GPU kernels, and reads back results; it does not run a final CPU optimizer. JavaScript/Python oracles are offline diagnostics only.

The deterministic route-move probe starts from the diagnosed fixed-Node greedy assignment and submits the known route-option vector from the bounded exact menu study. The GPU rebuilds all ten paths, recomputes the complete objective, and accepts the downhill proposal. With the current Group header, it changes 17 contacts / 22 bends / 3,416 px to 10 contacts / 26 bends / 3,768 px (score 10,006,368). This proves that route choices participate in GPU state and acceptance for this assignment; it does not establish a global optimum or prove the full search always finds the probe assignment.

Latest full-search snapshot: `gridgpu-1798617634442-a61db8ed`, 64 chains × 2,048 proposals, seed 90210, RTX 3070 Laptop GPU. The incumbent has 10 route contacts, 18 bends, and 4,232 px; an independent route-pair audit agrees (10 contacts, zero overlaps). Endpoint, orthogonality, 8 px alignment, Node overlap/obstruction, Group boundary, and objective checks all pass. The winner-chain trace has 2,048 proposals and zero independent oracle mismatches. That replay accepted 165 single-edge route moves and 432 conflict-group moves. See `artifacts/grid-gpu-prototype/diagnostics/019-diagnostic-1798617428093-1821c4b5.json` and its `.ndjson` trace.

The fixed-node probe and full-search incumbent are different states: both have 10 contacts, while the probe is shorter and has more bends. The prototype remains a research experiment, not a replacement for Algorithm B: it does not support fanout, and its route menu is a finite set of orthogonal patterns rather than exhaustive grid-path enumeration. No GPU-vs-CPU quality or speed claim is made from the non-equivalent prior hybrid benchmark.
