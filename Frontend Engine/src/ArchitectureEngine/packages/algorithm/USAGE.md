# @a04/algorithm

`@a04/algorithm` is an independent React package for graph layout, routing, Worker execution, and graph canvases. It does not require A03 or the A04 demo application. Runtime dependency: `elkjs`. The host provides React 19 or later and a bundler that can compile the package's TypeScript, CSS Modules, and Worker entries.

## Install and build

From `Frontend Engine/`, run `npm ci`, `npm run typecheck`, `npm test`, and `npm run build`. Create the distributable with `npm run pack:algorithm`; the archive and SHA-256 file are written to `dist/`. Verify them with `cd dist && sha256sum -c SHA256SUMS`.

## Public entries

- `@a04/algorithm` exports all public graph APIs.
- `@a04/algorithm/algorithms` exports graph data types, measurement helpers, and layout clients.
- `@a04/algorithm/graph-canvas` exports `GraphCanvas` and its public types.
- `@a04/algorithm/free-port-graph-canvas` exports `FreePortGraphCanvas` and its public types.

## Example

```tsx
import { GraphCanvas, type GraphLayoutRequest } from "@a04/algorithm";

const request: GraphLayoutRequest = {
  mode: "project",
  viewport: { width: 900, height: 520 },
  candidates: [candidate],
};

<GraphCanvas request={request} renderNode={renderNode} />
```

For an independently installed package, use the archive generated in `dist/` and let the host bundler compile its TypeScript and Worker sources. The A04 demo frontend uses local CSS and browser-native controls; it is not included in the package.
