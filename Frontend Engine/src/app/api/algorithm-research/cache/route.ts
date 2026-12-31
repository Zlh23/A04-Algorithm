import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { connection } from "next/server";
import { isCurrent } from "@/AlgorithmResearch/cache-contract";

export async function GET() {
  await connection();
  try {
    const raw = await readFile(join(process.cwd(), "artifacts/layout-experiments/current.json"), "utf8");
    if (isCurrent(JSON.parse(raw))) {
      return new Response(raw, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return Response.json({ error: "无法读取布局缓存" }, { status: 500 });
    }
  }
  return Response.json({ error: "后端正在准备布局" }, { status: 503 });
}
