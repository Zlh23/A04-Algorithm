import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

// Ship only the graph sources. Keep Worker URLs and CSS Module paths intact.
const source = "src/ArchitectureEngine/packages/algorithm";
const out = path.resolve("dist");
const pkg = await mkdtemp(path.join(tmpdir(), "a04-"));
try {
  await mkdir(out, { recursive: true });
  const manifest = JSON.parse(await readFile(source + "/package.json", "utf8"));
  await writeFile(path.join(pkg, "package.json"), JSON.stringify(manifest, null, 2));
  await cp(source + "/USAGE.md", path.join(pkg, "README.md"));
  await mkdir(path.join(pkg, "src"));
  for (const dir of ["Algorithms", "Layout"]) {
    await cp("src/" + dir, path.join(pkg, "src", dir), { recursive: true });
  }
  for (const file of await readdir(source + "/src")) {
    const entry = await readFile(source + "/src/" + file, "utf8");
    await writeFile(path.join(pkg, "src", file), entry.replaceAll("../../../../", "./"));
  }
  const [asset] = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", out], { cwd: pkg, encoding: "utf8" }));
  const digest = createHash("sha256").update(await readFile(path.join(out, asset.filename))).digest("hex");
  await writeFile(path.join(out, "SHA256SUMS"), digest + "  " + asset.filename + "\n");
  console.log(asset.filename, digest);
} finally {
  await rm(pkg, {recursive:true});
}
