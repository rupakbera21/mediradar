import type {
  DataQualityIssue,
  Facility,
  Fact,
  ForecastResult,
  Product,
  PurchaseProposal,
  RiskResult,
  Route,
  ScenarioSpec,
  TransferProposal,
} from "@/types/domain";
import { buildSeededScenario } from "@/lib/data/seed";
import { forecastFacilityProduct } from "@/lib/forecasting/forecaster";
import { cloneLedgerState, fpKey, type LedgerState } from "@/lib/inventory/ledger";
import { addDays, formatInrFromPaise } from "@/lib/inventory/date";
import { simulateFacilityProductRisk } from "@/lib/simulation/fefoSim";
import { buildProcurementPlan } from "./procurement";
import {
  buildRedistributionPlan,
  type BlockedTransferReason,
} from "./redistribution";

export interface EngineAnalysisResult {
  spec: ScenarioSpec;
  revision: number;
  facilities: Facility[];
  products: Product[];
  routes: Route[];
  ledger: LedgerState;
  forecasts: ForecastResult[];
  risks: RiskResult[];
  transferProposals: TransferProposal[];
  blockedNeeds: BlockedTransferReason[];
  purchaseProposals: PurchaseProposal[];
  dataQualityIssues: DataQualityIssue[];
  summary: {
    criticalCount: number;
    highRiskCount: number;
    totalExpectedUnmetUnits: number;
    totalExpectedExpiringUnits: number;
    totalExpectedExpiringValuePaise: number;
    totalTransportCostPaise: number;
    totalProcurementCostPaise: number;
    remainingBudgetPaise: number;
  };
  facts: Fact[];
}

/**
 * Pure scenario transformation applied to a ledger snapshot without mutating the input.
 * Uses each order's baseline (orderDate + leadTimeDays) so repeated previews never compound delays.
 */
export function applyScenarioToLedger(
  baseLedger: LedgerState,
  spec: ScenarioSpec
): LedgerState {
  const next = cloneLedgerState(baseLedger);
  for (const order of next.supplierOrders) {
    if (order.status === "placed" || order.status === "in_transit") {
      const baselineArrival = addDays(order.orderDate, order.leadTimeDays);
      order.expectedArrivalDate = addDays(baselineArrival, spec.supplierDelayDays);
    }
  }
  if (spec.coldChainExcursionBatchIds.length > 0) {
    for (const batch of next.batches) {
      if (spec.coldChainExcursionBatchIds.includes(batch.id)) {
        batch.status = "temp_excursion_blocked";
      }
    }
  }
  return next;
}

/**
 * Runs the end-to-end deterministic supply analysis pipeline (forecasting, FEFO simulation,
 * redistribution, procurement, and typed grounding facts) for a ScenarioSpec and optional ledger.
 */
export function runSupplyAnalysis(
  spec: ScenarioSpec,
  ledgerOverride?: LedgerState
): EngineAnalysisResult {
  const seeded = buildSeededScenario(spec.scenarioId, spec);
  const ledger = ledgerOverride
    ? applyScenarioToLedger(ledgerOverride, spec)
    : seeded.initialLedger;

  const forecastsMap = new Map<string, ForecastResult>();
  const risksMap = new Map<string, RiskResult>();
  const forecasts: ForecastResult[] = [];
  const risks: RiskResult[] = [];

  for (const fac of seeded.facilities) {
    for (const prod of seeded.products) {
      // Only analyze pairs where facility supports the product storage or holds stock
      const hasBatch = ledger.batches.some(
        (b) => b.facilityId === fac.id && b.productId === prod.id
      );
      if (!fac.supportedStorage.includes(prod.storageRequirement) && !hasBatch) {
        continue;
      }

      const key = fpKey(fac.id, prod.id);
      const appliesMultiplier =
        (spec.targetFacilityIds.length === 0 || spec.targetFacilityIds.includes(fac.id)) &&
        (spec.targetProductIds.length === 0 || spec.targetProductIds.includes(prod.id));

      const forecast = forecastFacilityProduct({
        records: seeded.consumptionHistory,
        facilityId: fac.id,
        productId: prod.id,
        asOfDate: ledger.asOfDate,
        horizonDays: spec.horizonDays,
        demandMultiplier: appliesMultiplier ? spec.demandMultiplier : 1,
      });

      const risk = simulateFacilityProductRisk({
        state: ledger,
        facilityId: fac.id,
        product: prod,
        forecast,
        horizonDays: spec.horizonDays,
        simulationPaths: spec.simulationPaths,
        seed: spec.seed,
      });

      forecastsMap.set(key, forecast);
      risksMap.set(key, risk);
      forecasts.push(forecast);
      risks.push(risk);
    }
  }

  // Sort risks by severity then probability
  const tierRank = { critical: 0, high: 1, moderate: 2, low: 3 };
  risks.sort((a, b) => {
    const tDiff = tierRank[a.riskTier] - tierRank[b.riskTier];
    if (tDiff !== 0) return tDiff;
    return b.probUnmetWithinLeadTime - a.probUnmetWithinLeadTime;
  });

  const redistribution = buildRedistributionPlan({
    state: ledger,
    facilities: seeded.facilities,
    products: seeded.products,
    routes: seeded.routes,
    forecasts: forecastsMap,
    risks: risksMap,
    horizonDays: spec.horizonDays,
    simulationPaths: spec.simulationPaths,
    seed: spec.seed,
  });

  const procurement = buildProcurementPlan({
    state: ledger,
    products: seeded.products,
    forecasts: forecastsMap,
    risks: risksMap,
    transferProposals: redistribution.proposals,
    budgetLimitPaise: spec.budgetLimitPaise,
    supplierDelayDays: spec.supplierDelayDays,
  });

  const criticalCount = risks.filter((r) => r.riskTier === "critical").length;
  const highRiskCount = risks.filter((r) => r.riskTier === "high").length;
  const totalExpectedUnmetUnits = Number(
    risks.reduce((s, r) => s + r.expectedUnmetUnits, 0).toFixed(1)
  );
  const totalExpectedExpiringUnits = Number(
    risks.reduce((s, r) => s + r.expectedExpiringUnits, 0).toFixed(1)
  );
  const totalExpectedExpiringValuePaise = risks.reduce(
    (s, r) => s + r.expectedExpiringValuePaise,
    0
  );

  // Build typed Facts for AI grounding contract
  const facts: Fact[] = [];
  const facilityNameMap = new Map(seeded.facilities.map((f) => [f.id, f.name]));
  const productMap = new Map(seeded.products.map((p) => [p.id, p]));

  for (const r of risks) {
    const fName = facilityNameMap.get(r.facilityId) ?? r.facilityId;
    const prod = productMap.get(r.productId);
    const pName = prod?.genericName ?? r.productId;
    const unit = prod?.baseUnit ?? "units";
    const f = forecastsMap.get(fpKey(r.facilityId, r.productId));

    facts.push({
      factId: `RISK-${r.facilityId}-${r.productId}`,
      entity: `${fName} / ${pName}`,
      metric: "available_to_promise_and_cover",
      value: `${r.availableToPromiseUnits} ${unit} (${r.expectedCoverDays ?? "no-demand"} days cover, ${(r.probUnmetWithinLeadTime * 100).toFixed(0)}% lead-time shortage prob)`,
      unit,
      period: `${ledger.asOfDate} + ${spec.horizonDays}d`,
      revision: ledger.revision,
      permittedInterpretation: `Risk tier ${r.riskTier}; mean daily demand ${f?.meanDailyDemand ?? 0} ${unit}/day; expected unmet ${r.expectedUnmetUnits} ${unit}; expected expiring ${r.expectedExpiringUnits} ${unit}.`,
    });
  }

  for (const t of redistribution.proposals) {
    const prod = productMap.get(t.productId);
    facts.push({
      factId: `PROP-${t.id}`,
      entity: `${t.donorFacilityId} -> ${t.recipientFacilityId} (${prod?.genericName ?? t.productId})`,
      metric: "transfer_proposal",
      value: `${t.quantity} ${prod?.baseUnit ?? "units"} (${t.packs} packs)`,
      unit: prod?.baseUnit ?? "units",
      period: `${t.departureDate} to ${t.expectedArrivalDate}`,
      revision: ledger.revision,
      permittedInterpretation: `Reduces projected unmet demand from ${t.projectedBeforeShortageUnits} to ${t.projectedAfterShortageUnits}; transport cost ${formatInrFromPaise(t.transportCostPaise)}; expiry margin ${t.expiryMarginDays} days.`,
    });
  }

  for (const b of redistribution.blockedNeeds) {
    facts.push({
      factId: `BLOCKED-${b.recipientFacilityId}-${b.productId}`,
      entity: `${b.recipientFacilityId} / ${b.productId}`,
      metric: "blocked_transfer",
      value: b.uncoveredNeedUnits,
      unit: "units",
      period: ledger.asOfDate,
      revision: ledger.revision,
      permittedInterpretation: b.reasons.join(" "),
    });
  }

  return {
    spec,
    revision: ledger.revision,
    facilities: seeded.facilities,
    products: seeded.products,
    routes: seeded.routes,
    ledger,
    forecasts,
    risks,
    transferProposals: redistribution.proposals,
    blockedNeeds: redistribution.blockedNeeds,
    purchaseProposals: procurement.proposals,
    dataQualityIssues: seeded.dataQualityIssues,
    summary: {
      criticalCount,
      highRiskCount,
      totalExpectedUnmetUnits,
      totalExpectedExpiringUnits,
      totalExpectedExpiringValuePaise,
      totalTransportCostPaise: redistribution.totalTransportCostPaise,
      totalProcurementCostPaise: procurement.totalEstimatedSpendPaise,
      remainingBudgetPaise: procurement.remainingBudgetPaise,
    },
    facts,
  };
}
