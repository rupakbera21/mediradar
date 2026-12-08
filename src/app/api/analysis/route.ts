import { NextResponse } from "next/server";
import { z } from "zod";
import { readBoundedJsonBody } from "@/lib/server/admission";
import { runSupplyAnalysis, type EngineAnalysisResult } from "@/lib/planning/engine";
import { LedgerStateSchema, ScenarioSpecSchema } from "@/types/domain";

export const runtime = "nodejs";

const AnalysisRequestSchema = z
  .object({
    spec: ScenarioSpecSchema,
    ledger: LedgerStateSchema.optional(),
  })
  .strict();

const MAX_CACHE_ENTRIES = 32;
const analysisCache = new Map<string, EngineAnalysisResult>();

/**
 * Recomputes authoritative forecast, risk, redistribution, and procurement plans
 * from a validated ScenarioSpec and optional client LedgerState snapshot.
 */
export async function POST(request: Request) {
  const bodyRes = await readBoundedJsonBody(request, 256 * 1024);
  if (!bodyRes.ok) {
    return NextResponse.json({ error: bodyRes.error }, { status: bodyRes.status });
  }

  const parsed = AnalysisRequestSchema.safeParse(bodyRes.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid analysis request", details: parsed.error.issues.slice(0, 5) },
      { status: 400 }
    );
  }

  const { spec, ledger } = parsed.data;
  if (!ledger) {
    const cacheKey = JSON.stringify(spec);
    const cached = analysisCache.get(cacheKey);
    if (cached) {
      return NextResponse.json(cached, {
        status: 200,
        headers: { "Cache-Control": "private, max-age=30" },
      });
    }
    const result = runSupplyAnalysis(spec);
    if (analysisCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = analysisCache.keys().next().value;
      if (oldestKey) analysisCache.delete(oldestKey);
    }
    analysisCache.set(cacheKey, result);
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "private, max-age=30" },
    });
  }

  const result = runSupplyAnalysis(spec, ledger);
  return NextResponse.json(result, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
