# A04 Algorithm

A04 provides graph layout, routing, Worker execution, and React graph canvases. Its `Frontend Engine/` demo uses local styles and browser-native controls and has no dependency on A03. The reusable `@a04/algorithm` package is built independently and consumed by B01.

Run the demo with `cd "Frontend Engine" && npm ci && npm run dev`. Run `npm test`, `npm run typecheck`, and `npm run build` from the same directory. Create the standalone graph package with `npm run pack:algorithm`.
