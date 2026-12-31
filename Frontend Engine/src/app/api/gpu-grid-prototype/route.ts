import { connection } from "next/server";

export async function GET() {
  await connection();
  const backend = process.env.ALGORITHM_B_BASE_URL || "http://127.0.0.1:3022";
  try {
    const response = await fetch(`${backend}/v1/prototypes/grid-gpu`, { cache: "no-store" });
    const body = await response.text();
    if (response.ok) {
      const snapshot = JSON.parse(body);
      if (snapshot.inputContract !== "native-free-port-graph-v1" || snapshot.checks?.groupBoundaryClean !== true || snapshot.checks?.metricErrors !== 0) return Response.json({ error: "该 CUDA snapshot 尚未通过原生 Port、Group 边界与独立 route-contact 审计，暂不展示。" }, { status: 409, headers: { "Cache-Control": "no-store" } });
    }
    return new Response(body, { status: response.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json({ error: `GPU prototype backend unavailable: ${error instanceof Error ? error.message : String(error)}` }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
