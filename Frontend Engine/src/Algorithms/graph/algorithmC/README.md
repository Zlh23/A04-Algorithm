# Algorithm C

Algorithm C owns its search loop and state pool. It calls Algorithm B's exact FreePort geometry, orthogonal routing, and hard-geometry evaluator for every proposal. Feasible candidates compete using Algorithm B's final objective; invalid candidates never enter the archive or incumbent.

`layoutFreePortGraphC(graph, options)` supports a complete `FreePortLayout` from B as a seed. C rebuilds the current Node/Port geometry and validates that seed's original complete route set before search begins. Without a seed, C uses B's exported sequence-pair and topology-placement seed generators only; it does not call B's full search. Initialization stops at the first hard-valid seed, then the scheduler alternates further structural-seed checks with C operations so seed comparison cannot consume the whole run budget.

An operation may propose Node positions, Port order, side hints, a complete set of routes, or a joint change. It must not author port anchors, Node bounds, or Group bounds. Proposals without explicit routes are routed again by B. Explicit route proposals are checked by B's `evaluateRoutes` against geometry reconstructed from the proposed positions, orders, and sides.

Each logged step records its operation reason, changed IDs, full before/proposed/after state, B final loss, acceptance decision, proposal-generation time, and elapsed time. `maxRuntimeMs` and `shouldPause` stop the loop while preserving the best hard-valid incumbent. Default target bounds are 700 × 700; any positive width and height are accepted as a soft score target and do not clip geometry.

The module is experimental and separate from the production B entry point and the paused GPU attempt. Its output is not used as a production fallback.
