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
  /** Bounded structured payload returned by the tool for claim grounding */
  resultData?: unknown;
}

export interface ToolExecutionOutput {
  ok: boolean;
  data: unknown;
  summary: string;
  evidenceIds: string[];
}

export interface SharedToolDefinition {
  name: AllowedToolName;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: "string" | "integer" | "number" }>;
    required?: string[];
  };
}

export const SHARED_TOOL_DEFINITIONS: SharedToolDefinition[] = [
  {
    name: "getStock",
    description:
      "Get current usable, reserved, available-to-promise, and cover days for a facility and product.",
    parameters: {
      type: "object",
      properties: {
        facilityId: { type: "string" },
        productId: { type: "string" },
      },
      required: ["facilityId", "productId"],
    },
  },
  {
    name: "getForecast",
    description: "Get demand forecast method, regime, mean daily demand, and data quality flags.",
    parameters: {
      type: "object",
      properties: {
        facilityId: { type: "string" },
        productId: { type: "string" },
      },
      required: ["facilityId", "productId"],
    },
  },
  {
    name: "listAtRisk",
    description: "List top at-risk facility-product pairs ordered by severity.",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer" },
        tier: { type: "string" },
      },
    },
  },
  {
    name: "getBatches",
    description: "Inspect physical batches, expiry dates, and status at a facility for a product.",
    parameters: {
      type: "object",
      properties: {
        facilityId: { type: "string" },
        productId: { type: "string" },
      },
      required: ["facilityId", "productId"],
    },
  },
  {
    name: "compareFacilities",
    description:
      "Compare stock, cover, expiring units, and blocked transfers across facilities for a product.",
    parameters: {
      type: "object",
      properties: {
        productId: { type: "string" },
      },
      required: ["productId"],
    },
  },
  {
    name: "getProposal",
    description: "Inspect details and constraints of a transfer or purchase proposal by ID.",
    parameters: {
      type: "object",
      properties: {
        proposalId: { type: "string" },
      },
      required: ["proposalId"],
    },
  },
  {
    name: "previewScenario",
    description:
      "Preview a bounded counterfactual scenario (demandMultiplier, supplierDelayDays) using the current workspace ledger.",
    parameters: {
      type: "object",
      properties: {
        demandMultiplier: { type: "number" },
        supplierDelayDays: { type: "integer" },
      },
    },
  },
];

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

/**
 * Executes one of the 7 whitelisted read-only or scenario-preview tools against
 * the current EngineAnalysisResult, validating all facility and product IDs.
 */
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
        return {
          ok: false,
          data: { error: "Invalid arguments" },
          summary: "Invalid arguments",
          evidenceIds: [],
        };
      }
      const { facilityId, productId } = parsed.data;
      if (!validFacIds.has(facilityId) || !validProdIds.has(productId)) {
        return {
          ok: false,
          data: { error: "Unknown facilityId or productId" },
          summary: "Unknown ID",
          evidenceIds: [],
        };
      }
      const prod = analysis.products.find((p) => p.id === productId)!;
      const stock = getFacilityProductStockSummary(analysis.ledger, facilityId, productId);
      const risk = analysis.risks.find(
        (r) => r.facilityId === facilityId && r.productId === productId
      );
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
          expectedUnmetUnits: risk?.expectedUnmetUnits ?? 0,
          expectedExpiringUnits: risk?.expectedExpiringUnits ?? 0,
          riskTier: risk?.riskTier ?? "low",
        },
        summary: `${facilityId}/${productId}: ATP ${stock.availableToPromise} ${prod.baseUnit}, cover ${risk?.expectedCoverDays ?? "N/A"} days`,
        evidenceIds,
      };
    }

    case "getForecast": {
      const parsed = GetForecastArgs.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          ok: false,
          data: { error: "Invalid arguments" },
          summary: "Invalid arguments",
          evidenceIds: [],
        };
      }
      const { facilityId, productId } = parsed.data;
      if (!validFacIds.has(facilityId) || !validProdIds.has(productId)) {
        return {
          ok: false,
          data: { error: "Unknown facilityId or productId" },
          summary: "Unknown ID",
          evidenceIds: [],
        };
      }
      const forecast = analysis.forecasts.find(
        (f) => f.facilityId === facilityId && f.productId === productId
      );
      const prod = analysis.products.find((p) => p.id === productId)!;
      if (!forecast) {
        return {
          ok: false,
          data: { error: "Forecast not available for pair" },
          summary: "Not available",
          evidenceIds: [],
        };
      }
      return {
        ok: true,
        data: {
          facilityId,
          productId,
          unit: prod.baseUnit,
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
        .filter((r) =>
          tier ? r.riskTier === tier : r.riskTier === "critical" || r.riskTier === "high"
        )
        .slice(0, limit);
      return {
        ok: true,
        data: {
          asOfDate: analysis.ledger.asOfDate,
          revision: analysis.revision,
          items: filtered.map((r) => {
            const prod = analysis.products.find((p) => p.id === r.productId);
            return {
              facilityId: r.facilityId,
              productId: r.productId,
              unit: prod?.baseUnit ?? "units",
              riskTier: r.riskTier,
              usableOnHandUnits: r.usableOnHandUnits,
              reservedUnits: r.reservedUnits,
              availableToPromiseUnits: r.availableToPromiseUnits,
              expectedCoverDays: r.expectedCoverDays,
              probUnmetWithinLeadTime: r.probUnmetWithinLeadTime,
              firstUnmetDemandDateP50: r.firstUnmetDemandDateP50,
              expectedUnmetUnits: r.expectedUnmetUnits,
            };
          }),
        },
        summary: `Returned ${filtered.length} at-risk facility-product pairs`,
        evidenceIds: filtered.map((r) => `RISK-${r.facilityId}-${r.productId}`),
      };
    }

    case "getBatches": {
      const parsed = GetBatchesArgs.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          ok: false,
          data: { error: "Invalid arguments" },
          summary: "Invalid arguments",
          evidenceIds: [],
        };
      }
      const { facilityId, productId } = parsed.data;
      if (!validFacIds.has(facilityId) || !validProdIds.has(productId)) {
        return { ok: false, data: { error: "Unknown ID" }, summary: "Unknown ID", evidenceIds: [] };
      }
      const prod = analysis.products.find((p) => p.id === productId)!;
      const batches = analysis.ledger.batches.filter(
        (b) => b.facilityId === facilityId && b.productId === productId
      );
      return {
        ok: true,
        data: {
          facilityId,
          productId,
          unit: prod.baseUnit,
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
        return {
          ok: false,
          data: { error: "Invalid or unknown productId" },
          summary: "Invalid productId",
          evidenceIds: [],
        };
      }
      const { productId } = parsed.data;
      const prod = analysis.products.find((p) => p.id === productId)!;
      const rows = analysis.risks
        .filter((r) => r.productId === productId)
        .map((r) => ({
          facilityId: r.facilityId,
          unit: prod.baseUnit,
          usableOnHandUnits: r.usableOnHandUnits,
          reservedUnits: r.reservedUnits,
          availableToPromiseUnits: r.availableToPromiseUnits,
          blockedUnits: r.blockedUnits,
          expectedCoverDays: r.expectedCoverDays,
          expectedExpiringUnits: r.expectedExpiringUnits,
          expectedUnmetUnits: r.expectedUnmetUnits,
          riskTier: r.riskTier,
        }));
      const blocked = analysis.blockedNeeds.filter((b) => b.productId === productId);
      return {
        ok: true,
        data: {
          productId,
          unit: prod.baseUnit,
          asOfDate: analysis.ledger.asOfDate,
          revision: analysis.revision,
          facilities: rows,
          blockedTransfers: blocked,
        },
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
        return {
          ok: false,
          data: { error: "Invalid proposalId" },
          summary: "Invalid proposalId",
          evidenceIds: [],
        };
      }
      const trf = analysis.transferProposals.find((t) => t.id === parsed.data.proposalId);
      if (trf) {
        const prod = analysis.products.find((p) => p.id === trf.productId);
        return {
          ok: true,
          data: {
            type: "transfer",
            unit: prod?.baseUnit ?? "units",
            proposal: trf,
            revision: analysis.revision,
          },
          summary: `Transfer ${trf.id}: ${trf.quantity} ${prod?.baseUnit ?? "units"} ${trf.donorFacilityId} -> ${trf.recipientFacilityId} (${trf.status})`,
          evidenceIds: [`PROP-${trf.id}`],
        };
      }
      const pur = analysis.purchaseProposals.find((p) => p.id === parsed.data.proposalId);
      if (pur) {
        const prod = analysis.products.find((p) => p.id === pur.productId);
        return {
          ok: true,
          data: {
            type: "purchase",
            unit: prod?.baseUnit ?? "units",
            proposal: pur,
            revision: analysis.revision,
          },
          summary: `Purchase ${pur.id}: ${pur.quantity} ${prod?.baseUnit ?? "units"} for ${pur.facilityId} (${pur.status})`,
          evidenceIds: [`RISK-${pur.facilityId}-${pur.productId}`],
        };
      }
      return {
        ok: false,
        data: { error: "Proposal not found" },
        summary: "Not found",
        evidenceIds: [],
      };
    }

    case "previewScenario": {
      const parsed = PreviewScenarioArgs.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return {
          ok: false,
          data: { error: "Invalid scenario parameters" },
          summary: "Invalid scenario params",
          evidenceIds: [],
        };
      }
      const previewSpec = {
        ...analysis.spec,
        demandMultiplier: parsed.data.demandMultiplier ?? analysis.spec.demandMultiplier,
        supplierDelayDays: parsed.data.supplierDelayDays ?? analysis.spec.supplierDelayDays,
        targetFacilityIds: parsed.data.targetFacilityIds ?? analysis.spec.targetFacilityIds,
        targetProductIds: parsed.data.targetProductIds ?? analysis.spec.targetProductIds,
      };
      // Use current workspace ledger so previews never discard active stock/workflow state
      const preview = runSupplyAnalysis(previewSpec, analysis.ledger);
      return {
        ok: true,
        data: {
          isPreview: true,
          previewSpec,
          effectiveSupplierOrders: preview.ledger.supplierOrders.map((o) => ({
            id: o.id,
            facilityId: o.facilityId,
            productId: o.productId,
            status: o.status,
            expectedArrivalDate: o.expectedArrivalDate,
          })),
          baselineSummary: analysis.summary,
          previewSummary: preview.summary,
          topAtRisk: preview.risks.slice(0, 5).map((r) => {
            const prod = preview.products.find((p) => p.id === r.productId);
            return {
              facilityId: r.facilityId,
              productId: r.productId,
              unit: prod?.baseUnit ?? "units",
              riskTier: r.riskTier,
              expectedCoverDays: r.expectedCoverDays,
              expectedUnmetUnits: r.expectedUnmetUnits,
            };
          }),
        },
        summary: `Previewed scenario (demand x${previewSpec.demandMultiplier}, delay +${previewSpec.supplierDelayDays}d): ${preview.summary.criticalCount} critical, ${preview.summary.totalExpectedUnmetUnits} expected unmet units`,
        evidenceIds: [
          "PREVIEW-SUMMARY",
          ...preview.risks
            .slice(0, 5)
            .map((r) => `PREVIEW-RISK-${r.facilityId}-${r.productId}`),
        ],
      };
    }
  }
}
