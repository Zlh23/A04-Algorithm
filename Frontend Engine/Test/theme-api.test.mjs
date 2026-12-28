import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../src/", import.meta.url);

test("A04 demo owns its small theme and does not import A03 styles", async () => {
  const [globals, showcase, manifest, lock] = await Promise.all([
    readFile(new URL("app/globals.css", root), "utf8"),
    readFile(new URL("app/StyleShowcase.tsx", root), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../package-lock.json", import.meta.url), "utf8"),
  ]);
  assert.match(globals, /--ui-canvas:\s*#18181b/);
  assert.match(globals, /--ui-surface:\s*#11151b/);
  assert.match(globals, /--ui-text:\s*#f4f4f5/);
  assert.match(globals, /scrollbar-color:/);
  assert.doesNotMatch(globals, /@a03\/workspace-ui/);
  assert.doesNotMatch(showcase, /@a03\/workspace-ui/);
  assert.doesNotMatch(manifest, /@a03\/workspace-ui/);
  assert.doesNotMatch(lock, /@a03\/workspace-ui|vendor\/a03/);
});
