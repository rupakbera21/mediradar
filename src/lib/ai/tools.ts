import { z } from "zod";
import { getFacilityProductStockSummary } from "@/lib/inventory/ledger";
import { runSupplyAnalysis, type EngineAnalysisResult } from "@/lib/planning/engine";

export const ALLOWED_TOOL_NAMES = [
  "getStock",
  "getForecast",
  "listAtRisk",
  "getBatches",
  "compareFacilities",
  "getProposal",
  "previewScenario",
] as const;

export type AllowedToolName = (typeof ALLOWED_TOOL_NAMES)[number];

export interface ToolCallTrace {
  toolName: AllowedToolName;
  args: Record<string, unknown>;
  ok: boolean;
  summary: string;
  evidenceIds: string[];
}

export interface ToolExecutionOutput {
  ok: boolean;
  data: unknown;
  summary: string;
  evidenceIds: string[];
}

const GetStockArgs = z.object({
  facilityId: z.string().min(1),
  productId: z.string().min(1),
});

const GetForecastArgs = z.object({
  facilityId: z.string().min(1),
  productId: z.string().min(1),
});

const ListAtRiskArgs = z.object({
  limit: z.number().int().min(1).max(15).optional(),
  tier: z.enum(["critical", "high", "moderate", "low"]).optional(),
});

const GetBatchesArgs = z.object({
  facilityId: z.string().min(1),
  productId: z.string().min(1),
});

const CompareFacilitiesArgs = z.object({
  productId: z.string().min(1),
});

const GetProposalArgs = z.object({
  proposalId: z.string().min(1),
});

const PreviewScenarioArgs = z.object({
  demandMultiplier: z.number().min(0.25).max(4).optional(),
  supplierDelayDays: z.number().int().min(0).max(30).optional(),
  targetFacilityIds: z.array(z.string()).max(10).optional(),
  targetProductIds: z.array(z.string()).max(10).optional(),
});

export function executeWhitelistedTool(
  toolName: string,
  rawArgs: unknown,
  analysis: EngineAnalysisResult
): ToolExecutionOutput {
  const validFacIds = new Set(analysis.facilities.map((f) => f.id));
  const validProdIds = new Set(analysis.products.map((p) => p.id));

  if (!ALLOWED_TOOL_NAMES.includes(toolName as AllowedToolName)) {
    return {
      ok: false,
      data: { error: `Tool '${toolName}' is not whitelisted.` },
      summary: `Rejected non-whitelisted tool '${toolName}'.`,
      evidenceIds: [],
    };
  }

  switch (toolName as AllowedToolName) {
    case "getStock": {
      const parsed = GetStockArgs.safeParse(rawArgs);
      if (!parsed.success) {
        return { ok: false, data: { error: "Invalid arguments" }, summary: "Invalid arguments", evidenceIds: [] };
      }
      const { facilityId, productId } = parsed.data;
      if (!validFacIds.has(facilityId) || !validProdIds.has(productId)) {
        return { ok: false, data: { error: "Unknown facilityId or productId" }, summary: "Unknown ID", evidenceIds: [] };
      }
      const prod = analysis.products.find((p) => p.id === productId)!;
      const stock = getFacilityProductStockSummary(analysis.ledger, facilityId, productId);
      const risk = analysis.risks.find((r) => r.facilityId === facilityId && r.productId === productId);
      const evidenceIds = [`RISK-${facilityId}-${productId}`];
      return {
        ok: true,
        data: {
          facilityId,
          productId,
          unit: prod.baseUnit,
          asOfDate: analysis.ledger.asOfDate,
          revision: analysis.revision,
          ...stock,
          expectedCoverDays: risk?.expectedCoverDays ?? null,
          riskTier: risk?.riskTier ?? "low",
        },
        summary: `${facilityId}/${productId}: ATP ${stock.availableToPromise} ${prod.baseUnit}, cover ${risk?.expectedCoverDays ?? "N/A"} days`,
        evidenceIds,
      };
    }

    case "getForecast": {
      const parsed = GetForecastArgs.safeParse(rawArgs);
      if (!parsed.success) {
        return { ok: false, data: { error: "Invalid arguments" }, summary: "Invalid arguments", evidenceIds: [] };
      }
      const { facilityId, productId } = parsed.data;
      if (!validFacIds.has(facilityId) || !validProdIds.has(productId)) {
        return { ok: false, data: { error: "Unknown facilityId or productId" }, summary: "Unknown ID", evidenceIds: [] };
      }
      const forecast = analysis.forecasts.find(
        (f) => f.facilityId === facilityId && f.productId === productId
      );
      if (!forecast) {
        return { ok: false, data: { error: "Forecast not available for pair" }, summary: "Not available", evidenceIds: [] };
      }
      return {
        ok: true,
        data: {
          facilityId,
          productId,
          asOfDate: forecast.asOfDate,
          revision: analysis.revision,
          method: forecast.method,
          demandRegime: forecast.demandRegime,
          meanDailyDemand: forecast.meanDailyDemand,
          trainingWindowDays: forecast.trainingWindowDays,
          dataQualityFlags: forecast.dataQualityFlags,
          uncertaintyRangeLabel: forecast.uncertaintyRangeLabel,
        },
        summary: `${facilityId}/${productId}: ${forecast.meanDailyDemand}/day (${forecast.method}, ${forecast.demandRegime})`,
        evidenceIds: [`RISK-${facilityId}-${productId}`],
      };
    }

    case "listAtRisk": {
      const parsed = ListAtRiskArgs.safeParse(rawArgs ?? {});
      const limit = parsed.success ? (parsed.data.limit ?? 8) : 8;
      const tier = parsed.success ? parsed.data.tier : undefined;
      const filtered = analysis.risks
        .filter((r) => (tier ? r.riskTier === tier : r.riskTier === "critical" || r.riskTier === "high"))
        .slice(0, limit);
      return {
        ok: true,
        data: {
          asOfDate: analysis.ledger.asOfDate,
          revision: analysis.revision,
          items: filtered.map((r) => ({
            facilityId: r.facilityId,
            productId: r.productId,
            riskTier: r.riskTier,
            availableToPromiseUnits: r.availableToPromiseUnits,
            expectedCoverDays: r.expectedCoverDays,
            probUnmetWithinLeadTime: r.probUnmetWithinLeadTime,
            firstUnmetDemandDateP50: r.firstUnmetDemandDateP50,
            expectedUnmetUnits: r.expectedUnmetUnits,
          })),
        },
        summary: `Returned ${filtered.length} at-risk facility-product pairs`,
        evidenceIds: filtered.map((r) => `RISK-${r.facilityId}-${r.productId}`),
      };
    }

    case "getBatches": {
      const parsed = GetBatchesArgs.safeParse(rawArgs);
      if (!parsed.success) {
        return { ok: false, data: { error: "Invalid arguments" }, summary: "Invalid arguments", evidenceIds: [] };
      }
      const { facilityId, productId } = parsed.data;
      if (!validFacIds.has(facilityId) || !validProdIds.has(productId)) {
        return { ok: false, data: { error: "Unknown ID" }, summary: "Unknown ID", evidenceIds: [] };
      }
      const batches = analysis.ledger.batches.filter(
        (b) => b.facilityId === facilityId && b.productId === productId
      );
      return {
        ok: true,
        data: {
          asOfDate: analysis.ledger.asOfDate,
          revision: analysis.revision,
          batches,
        },
        summary: `Found ${batches.length} batch(es) at ${facilityId} for ${productId}`,
        evidenceIds: [`RISK-${facilityId}-${productId}`],
      };
    }

    case "compareFacilities": {
      const parsed = CompareFacilitiesArgs.safeParse(rawArgs);
      if (!parsed.success || !validProdIds.has(parsed.data.productId)) {
        return { ok: false, data: { error: "Invalid or unknown productId" }, summary: "Invalid productId", evidenceIds: [] };
      }
      const { productId } = parsed.data;
      const rows = analysis.risks
        .filter((r) => r.productId === productId)
        .map((r) => ({
          facilityId: r.facilityId,
          availableToPromiseUnits: r.availableToPromiseUnits,
          blockedUnits: r.blockedUnits,
          expectedCoverDays: r.expectedCoverDays,
          expectedExpiringUnits: r.expectedExpiringUnits,
          riskTier: r.riskTier,
        }));
      const blocked = analysis.blockedNeeds.filter((b) => b.productId === productId);
      return {
        ok: true,
        data: { productId, asOfDate: analysis.ledger.asOfDate, revision: analysis.revision, facilities: rows, blockedTransfers: blocked },
        summary: `Compared ${rows.length} facilities for ${productId}`,
        evidenceIds: [
          ...rows.map((r) => `RISK-${r.facilityId}-${productId}`),
          ...blocked.map((b) => `BLOCKED-${b.recipientFacilityId}-${productId}`),
        ],
      };
    }

    case "getProposal": {
      const parsed = GetProposalArgs.safeParse(rawArgs);
      if (!parsed.success) {
        return { ok: false, data: { error: "Invalid proposalId" }, summary: "Invalid proposalId", evidenceIds: [] };
      }
      const trf = analysis.transferProposals.find((t) => t.id === parsed.data.proposalId);
      if (trf) {
        return {
          ok: true,
          data: { type: "transfer", proposal: trf, revision: analysis.revision },
          summary: `Transfer ${trf.id}: ${trf.quantity} units ${trf.donorFacilityId} -> ${trf.recipientFacilityId}`,
          evidenceIds: [`PROP-${trf.id}`],
        };
      }
      const pur = analysis.purchaseProposals.find((p) => p.id === parsed.data.proposalId);
      if (pur) {
        return {
          ok: true,
          data: { type: "purchase", proposal: pur, revision: analysis.revision },
          summary: `Purchase ${pur.id}: ${pur.quantity} units for ${pur.facilityId}`,
          evidenceIds: [],
        };
      }
      return { ok: false, data: { error: "Proposal not found" }, summary: "Not found", evidenceIds: [] };
    }

    case "previewScenario": {
      const parsed = PreviewScenarioArgs.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { ok: false, data: { error: "Invalid scenario parameters" }, summary: "Invalid scenario params", evidenceIds: [] };
      }
      const previewSpec = {
        ...analysis.spec,
        demandMultiplier: parsed.data.demandMultiplier ?? analysis.spec.demandMultiplier,
        supplierDelayDays: parsed.data.supplierDelayDays ?? analysis.spec.supplierDelayDays,
        targetFacilityIds: parsed.data.targetFacilityIds ?? analysis.spec.targetFacilityIds,
        targetProductIds: parsed.data.targetProductIds ?? analysis.spec.targetProductIds,
      };
      const preview = runSupplyAnalysis(previewSpec);
      return {
        ok: true,
        data: {
          previewSpec,
          baselineSummary: analysis.summary,
          previewSummary: preview.summary,
          topAtRisk: preview.risks.slice(0, 5).map((r) => ({
            facilityId: r.facilityId,
            productId: r.productId,
            riskTier: r.riskTier,
            expectedCoverDays: r.expectedCoverDays,
            expectedUnmetUnits: r.expectedUnmetUnits,
          })),
        },
        summary: `Previewed scenario (demand x${previewSpec.demandMultiplier}, delay +${previewSpec.supplierDelayDays}d): ${preview.summary.criticalCount} critical, ${preview.summary.totalExpectedUnmetUnits} expected unmet units`,
        evidenceIds: preview.risks.slice(0, 5).map((r) => `RISK-${r.facilityId}-${r.productId}`),
      };
    }
  }
}
