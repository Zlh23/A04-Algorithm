import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { connection } from "next/server";

export async function GET() {
  await connection();
  try {
    const raw = await readFile(join(process.cwd(), "artifacts/algorithm-c/current.json"), "utf8");
    const parsed = JSON.parse(raw) as { schemaVersion?: number; runs?: unknown[] };
    if (parsed.schemaVersion === 1 && Array.isArray(parsed.runs)) {
      return new Response(raw, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    return Response.json({ error: "Algorithm C 缓存格式与当前版本不匹配" }, { status: 422 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Response.json({ error: "Algorithm C 后端实验尚未生成缓存" }, { status: 503 });
    return Response.json({ error: "无法读取 Algorithm C 缓存" }, { status: 500 });
  }
}
