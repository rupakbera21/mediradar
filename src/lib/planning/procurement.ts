import type {
  ForecastResult,
  Product,
  PurchaseProposal,
  RiskResult,
  TransferProposal,
} from "@/types/domain";
import { addDays, diffDays } from "@/lib/inventory/date";
import type { LedgerState } from "@/lib/inventory/ledger";
import { roundUpToPacks } from "@/lib/inventory/units";

export interface ProcurementPlanResult {
  proposals: PurchaseProposal[];
  totalEstimatedSpendPaise: number;
  remainingBudgetPaise: number;
}

const REVIEW_PERIOD_DAYS = 14;
const SAFETY_BUFFER_DAYS = 7;

/**
 * Explainable order-up-to procurement planner.
 * Accounts for usable stock, confirmed orders, in-transit stock, planned transfers,
 * expected expiry losses, pack/MOQ rounding, and budget limits without double-counting.
 */
export function buildProcurementPlan(params: {
  state: LedgerState;
  products: Product[];
  forecasts: Map<string, ForecastResult>;
  risks: Map<string, RiskResult>;
  transferProposals: TransferProposal[];
  budgetLimitPaise: number;
  supplierDelayDays?: number;
}): ProcurementPlanResult {
  const {
    state,
    products,
    forecasts,
    risks,
    transferProposals,
    budgetLimitPaise,
    supplierDelayDays = 0,
  } = params;

  const productMap = new Map(products.map((p) => [p.id, p]));
  const rawNeeds: Array<{
    facilityId: string;
    product: Product;
    risk: RiskResult;
    forecast: ForecastResult;
    orderQty: number;
    packs: number;
    costPaise: number;
    expectedArrivalDate: string;
    earliestUnpreventableShortageDate: string | null;
    breakdown: PurchaseProposal["calculationBreakdown"];
  }> = [];

  for (const [key, risk] of risks.entries()) {
    const forecast = forecasts.get(key);
    const product = productMap.get(risk.productId);
    if (!forecast || !product) continue;
    if (forecast.meanDailyDemand <= 0.001) continue;

    const effectiveLeadTime = product.defaultLeadTimeDays + supplierDelayDays;
    const expectedArrivalDate = addDays(state.asOfDate, effectiveLeadTime);
    const orderHorizonDays = effectiveLeadTime + REVIEW_PERIOD_DAYS;

    const projectedDemandHorizon = forecast.meanDailyDemand * orderHorizonDays;
    const safetyBufferUnits = forecast.meanDailyDemand * SAFETY_BUFFER_DAYS;
    const targetOrderUpToUnits = projectedDemandHorizon + safetyBufferUnits;

    const confirmedOrders = state.supplierOrders
      .filter(
        (o) =>
          o.facilityId === risk.facilityId &&
          o.productId === product.id &&
          (o.status === "placed" || o.status === "in_transit" || o.status === "approved")
      )
      .reduce((s, o) => s + o.quantity, 0);

    const confirmedInboundTransfers = state.inTransit
      .filter((t) => t.recipientFacilityId === risk.facilityId && t.productId === product.id)
      .reduce((s, t) => s + t.quantity, 0);

    const plannedTransfersIfApproved = transferProposals
      .filter(
        (t) =>
          t.recipientFacilityId === risk.facilityId &&
          t.productId === product.id &&
          (t.status === "draft" || t.status === "approved")
      )
      .reduce((s, t) => s + t.quantity, 0);

    // Baseline net position (excludes draft transfers; includes confirmed orders & in-transit)
    const netPosition =
      risk.availableToPromiseUnits +
      confirmedOrders +
      confirmedInboundTransfers -
      risk.expectedExpiringUnits;

    // Account for planned transfers if approved
    const netAfterPlannedTransfers = netPosition + plannedTransfersIfApproved;
    const shortfallUnits = Math.max(0, targetOrderUpToUnits - netAfterPlannedTransfers);

    if (shortfallUnits <= 0) continue;

    const rounded = roundUpToPacks(shortfallUnits, product, true);
    const costPaise = rounded.units * product.unitAcquisitionCostPaise;

    // Earliest shortage that procurement cannot prevent because of lead time
    let earliestUnpreventableShortageDate: string | null = null;
    if (
      risk.firstUnmetDemandDateP50 &&
      diffDays(state.asOfDate, risk.firstUnmetDemandDateP50) < effectiveLeadTime
    ) {
      earliestUnpreventableShortageDate = risk.firstUnmetDemandDateP50;
    }

    rawNeeds.push({
      facilityId: risk.facilityId,
      product,
      risk,
      forecast,
      orderQty: rounded.units,
      packs: rounded.packs,
      costPaise,
      expectedArrivalDate,
      earliestUnpreventableShortageDate,
      breakdown: {
        usableOnHand: risk.usableOnHandUnits,
        confirmedOrders,
        confirmedInboundTransfers,
        plannedTransfersIfApproved,
        projectedDemandHorizon: Number(projectedDemandHorizon.toFixed(1)),
        safetyBufferUnits: Number(safetyBufferUnits.toFixed(1)),
        expectedExpiryLossUnits: risk.expectedExpiringUnits,
        targetOrderUpToUnits: Number(targetOrderUpToUnits.toFixed(1)),
      },
    });
  }

  // Prioritize essential_high, then critical risk, then higher unmet probability
  const priorityRank = { essential_high: 0, essential_standard: 1, supportive: 2 };
  rawNeeds.sort((a, b) => {
    const pDiff =
      priorityRank[a.product.logisticsPriorityClass] -
      priorityRank[b.product.logisticsPriorityClass];
    if (pDiff !== 0) return pDiff;
    return b.risk.probUnmetWithinLeadTime - a.risk.probUnmetWithinLeadTime;
  });

  let remainingBudgetPaise = budgetLimitPaise;
  let totalEstimatedSpendPaise = 0;
  const proposals: PurchaseProposal[] = [];

  for (const item of rawNeeds) {
    const canAffordFull = item.costPaise <= remainingBudgetPaise;
    let allocatedQty = item.orderQty;
    let allocatedPacks = item.packs;
    let allocatedCost = item.costPaise;
    let blockedByBudget = false;
    let uncoveredNeedUnits = 0;

    if (!canAffordFull) {
      blockedByBudget = true;
      const affordablePacks = Math.floor(
        remainingBudgetPaise / (item.product.packSize * item.product.unitAcquisitionCostPaise)
      );
      if (affordablePacks >= item.product.minOrderPacks) {
        allocatedPacks = affordablePacks;
        allocatedQty = affordablePacks * item.product.packSize;
        allocatedCost = allocatedQty * item.product.unitAcquisitionCostPaise;
        uncoveredNeedUnits = item.orderQty - allocatedQty;
      } else {
        allocatedPacks = 0;
        allocatedQty = 0;
        allocatedCost = 0;
        uncoveredNeedUnits = item.orderQty;
      }
    }

    remainingBudgetPaise -= allocatedCost;
    totalEstimatedSpendPaise += allocatedCost;

    const reasonParts = [
      `Order-up-to target ${item.breakdown.targetOrderUpToUnits} ${item.product.baseUnit} (${item.product.defaultLeadTimeDays + supplierDelayDays}d lead + ${REVIEW_PERIOD_DAYS}d review + ${SAFETY_BUFFER_DAYS}d buffer).`,
    ];
    if (item.earliestUnpreventableShortageDate) {
      reasonParts.push(
        `Warning: earliest projected shortage (${item.earliestUnpreventableShortageDate}) occurs before supplier arrival (${item.expectedArrivalDate}).`
      );
    }
    if (blockedByBudget) {
      reasonParts.push(
        `Budget cap reached: ${uncoveredNeedUnits} ${item.product.baseUnit} remain uncovered under priority policy.`
      );
    }

    proposals.push({
      id: `PUR-${item.facilityId.replace("FAC-", "")}-${item.product.id}`,
      facilityId: item.facilityId,
      productId: item.product.id,
      quantity: allocatedQty,
      packs: allocatedPacks,
      estimatedCostPaise: allocatedCost,
      expectedArrivalDate: item.expectedArrivalDate,
      earliestUnpreventableShortageDate: item.earliestUnpreventableShortageDate,
      status: "draft",
      sourceRevision: state.revision,
      reason: reasonParts.join(" "),
      blockedByBudget,
      uncoveredNeedUnits,
      calculationBreakdown: item.breakdown,
    });
  }

  return {
    proposals,
    totalEstimatedSpendPaise,
    remainingBudgetPaise,
  };
}
