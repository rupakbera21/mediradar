import { NextResponse } from "next/server";
import { z } from "zod";
import { readBoundedJsonBody } from "@/lib/server/admission";
import { runSupplyAnalysis, type EngineAnalysisResult } from "@/lib/planning/engine";
import { ScenarioSpecSchema } from "@/types/domain";
import type { LedgerState } from "@/lib/inventory/ledger";

export const runtime = "nodejs";

const AnalysisRequestSchema = z
  .object({
    spec: ScenarioSpecSchema,
    ledger: z
      .object({
        asOfDate: z.string(),
        revision: z.number().int().nonnegative(),
        batches: z.array(z.any()).max(2000),
        reservations: z.array(z.any()).max(500),
        inTransit: z.array(z.any()).max(500),
        supplierOrders: z.array(z.any()).max(500),
        events: z.array(z.any()).max(5000),
        processedEventIds: z.array(z.string()).max(5000),
        auditEvents: z.array(z.any()).max(1000),
        unmetDemandByFacilityProduct: z.record(z.number()),
      })
      .optional(),
  })
  .strict();

const MAX_CACHE_ENTRIES = 32;
const analysisCache = new Map<string, EngineAnalysisResult>();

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

  const result = runSupplyAnalysis(spec, ledger as unknown as LedgerState);
  return NextResponse.json(result, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
