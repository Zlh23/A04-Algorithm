import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const packageRoot = new URL("../src/ArchitectureEngine/packages/algorithm/", import.meta.url);
const read = path => readFile(new URL(path, packageRoot), "utf8");

test("A04 exposes independent graph entries without a workspace UI dependency", async () => {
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
  assert.match(usage, /@a04\/algorithm\/graph-canvas/);
  assert.match(usage, /@a04\/algorithm\/free-port-graph-canvas/);
  assert.doesNotMatch(usage, /@a03\/workspace-ui/);
});

test("the demo and packed graph consumers do not depend on A03", async () => {
  const manifest = JSON.parse(await read("package.json"));
  assert.equal(manifest.name, "@a04/algorithm");
  assert.deepEqual(Object.keys(manifest.dependencies), ["elkjs"]);
  const demoManifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(demoManifest.dependencies?.["@a03/workspace-ui"], undefined);
  assert.equal(demoManifest.devDependencies?.["@a03/workspace-ui"], undefined);
  for (const entry of Object.values(manifest.exports)) {
    assert.doesNotMatch(await read(entry), /@a03|WorkspaceLayout|Controls/);
  }
});
