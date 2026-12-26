import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const packageRoot = new URL("../src/ArchitectureEngine/packages/frontend-engine-ui/", import.meta.url);
const read = path => readFile(new URL(path, packageRoot), "utf8");

test("021 exposes graph entries and leaves workspace UI to A03", async () => {
  const [manifestText, graphCanvas, freePortCanvas, root, usage] = await Promise.all([
    read("package.json"),
    read("src/graph-canvas.ts"),
    read("src/free-port-graph-canvas.ts"),
    read("src/index.ts"),
    read("USAGE.md"),
  ]);
  const exports = JSON.parse(manifestText).exports;

  for (const key of ["./layout", "./controls", "./theme.css", "./transparent-scrollbars.css"]) assert.equal(exports[key], undefined);
  assert.equal(exports["./graph-canvas"], "./src/graph-canvas.ts");
  assert.equal(exports["./free-port-graph-canvas"], "./src/free-port-graph-canvas.ts");
  assert.doesNotMatch(root, /Controls|layout/);
  assert.match(graphCanvas, /export \{ GraphCanvas/);
  assert.doesNotMatch(graphCanvas, /FreePortGraphCanvas/);
  assert.match(freePortCanvas, /export \{ FreePortGraphCanvas/);
  assert.doesNotMatch(freePortCanvas, /(?<!FreePort)GraphCanvas/);
  assert.match(root, /\.\/graph-canvas/);
  assert.match(root, /\.\/free-port-graph-canvas/);
  assert.match(usage, /@a03\/workspace-ui\/layout/);
  assert.match(usage, /@021\/frontend-engine-ui\/graph-canvas/);
  assert.match(usage, /@021\/frontend-engine-ui\/free-port-graph-canvas/);
});
