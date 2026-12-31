import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { NextResponse } from "next/server";

export async function GET() {
  try {
    const artifactPath = resolve(process.cwd(), "artifacts/grid-joint-human/v1/native-019-human-journey.json");
    const artifact = JSON.parse(await readFile(artifactPath, "utf8"));
    const stages = artifact.stages.map((stage: Record<string, unknown>) => ({
      ...stage,
      attempts: Array.isArray(stage.attempts) ? stage.attempts.map((attempt: Record<string, unknown>) => {
        const { layout: _layout, ...summary } = attempt;
        return summary;
      }) : [],
    }));
    return NextResponse.json({ ...artifact, stages }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "research artifact unavailable";
    return NextResponse.json({ error: message }, { status: 503 });
  }
}
