import type {
  ConstraintCheck,
  Facility,
  ForecastResult,
  Product,
  RiskResult,
  Route,
  TransferProposal,
} from "@/types/domain";
import { addDays, diffDays } from "@/lib/inventory/date";
import { getBatchAvailableToPromise, type LedgerState } from "@/lib/inventory/ledger";
import { computeShipmentMetrics } from "@/lib/inventory/units";
import { simulateFacilityProductRisk } from "@/lib/simulation/fefoSim";

export interface BlockedTransferReason {
  recipientFacilityId: string;
  productId: string;
  uncoveredNeedUnits: number;
  reasons: string[];
}

export interface RedistributionPlanResult {
  proposals: TransferProposal[];
  blockedNeeds: BlockedTransferReason[];
  totalTransportCostPaise: number;
}

const DONOR_PROTECTION_DAYS = 14;
const MIN_SHELF_LIFE_MARGIN_DAYS = 7;

/**
 * Deterministic constraint-aware redistribution heuristic.
 * Enforces exact SKU match, 14-day donor protection, cold-chain/storage compatibility,
 * shelf-life margin at arrival, whole packs, route volume/weight, and recipient capacity.
 */
export function buildRedistributionPlan(params: {
  state: LedgerState;
  facilities: Facility[];
  products: Product[];
  routes: Route[];
  forecasts: Map<string, ForecastResult>;
  risks: Map<string, RiskResult>;
  horizonDays: number;
  simulationPaths: number;
  seed: number;
}): RedistributionPlanResult {
  const {
    state,
    facilities,
    products,
    routes,
    forecasts,
    risks,
    horizonDays,
    simulationPaths,
    seed,
  } = params;

  const facilityMap = new Map(facilities.map((f) => [f.id, f]));
  const productMap = new Map(products.map((p) => [p.id, p]));

  // Track shared planning state so donor stock & route capacity are never double-promised
  const remainingBatchAtp = new Map<string, number>();
  for (const b of state.batches) {
    remainingBatchAtp.set(b.id, getBatchAvailableToPromise(b, state.reservations, state.asOfDate));
  }

  const routeUsedVolume = new Map<string, number>();
  const routeUsedWeight = new Map<string, number>();

  // Identify unmet needs over coverage window (leadTime + 7 days)
  const needs: Array<{
    facilityId: string;
    productId: string;
    risk: RiskResult;
    forecast: ForecastResult;
    product: Product;
    targetNeedUnits: number;
  }> = [];

  for (const [key, risk] of risks.entries()) {
    const forecast = forecasts.get(key);
    const product = productMap.get(risk.productId);
    if (!forecast || !product) continue;

    const coverageWindowDays = product.defaultLeadTimeDays + 7;
    const windowDemand = forecast.meanDailyDemand * coverageWindowDays;

    const inboundSupplier = state.supplierOrders.filter(
      (o) =>
        o.facilityId === risk.facilityId &&
        o.productId === risk.productId &&
        (o.status === "placed" || o.status === "in_transit") &&
        diffDays(state.asOfDate, o.expectedArrivalDate) <= coverageWindowDays
    );
    const inboundTransfers = state.inTransit.filter(
      (t) =>
        t.recipientFacilityId === risk.facilityId &&
        t.productId === risk.productId &&
        diffDays(state.asOfDate, t.expectedArrivalDate) <= coverageWindowDays
    );

    const confirmedInbound =
      inboundSupplier.reduce((s, o) => s + o.quantity, 0) +
      inboundTransfers.reduce((s, t) => s + t.quantity, 0);

    const arrivalDays = [
      ...inboundSupplier.map((o) => Math.max(1, diffDays(state.asOfDate, o.expectedArrivalDate))),
      ...inboundTransfers.map((t) => Math.max(1, diffDays(state.asOfDate, t.expectedArrivalDate))),
    ];
    const nextArrivalDay =
      arrivalDays.length > 0 ? Math.min(...arrivalDays) : coverageWindowDays;

    const preArrivalShortfall = Math.ceil(
      forecast.meanDailyDemand * nextArrivalDay - risk.availableToPromiseUnits
    );
    const windowShortfall = Math.ceil(
      windowDemand - risk.availableToPromiseUnits - confirmedInbound
    );
    const netShortfall = Math.max(preArrivalShortfall, windowShortfall);
    if (
      netShortfall > 0 &&
      (risk.riskTier === "critical" || risk.riskTier === "high" || risk.probUnmetWithinLeadTime >= 0.2)
    ) {
      needs.push({
        facilityId: risk.facilityId,
        productId: risk.productId,
        risk,
        forecast,
        product,
        targetNeedUnits: netShortfall,
      });
    }
  }

  // Prioritize critical priority class and higher stockout probability first
  const priorityRank = { essential_high: 0, essential_standard: 1, supportive: 2 };
  needs.sort((a, b) => {
    const pDiff =
      priorityRank[a.product.logisticsPriorityClass] -
      priorityRank[b.product.logisticsPriorityClass];
    if (pDiff !== 0) return pDiff;
    return b.risk.probUnmetWithinLeadTime - a.risk.probUnmetWithinLeadTime;
  });

  const proposals: TransferProposal[] = [];
  const blockedNeeds: BlockedTransferReason[] = [];
  const donorFacilityUsedAsRecipient = new Set<string>();

  for (const need of needs) {
    const recipient = facilityMap.get(need.facilityId);
    if (!recipient) continue;

    let remainingNeed = need.targetNeedUnits;
    const rejectionReasons: string[] = [];

    // Check recipient storage capability
    if (!recipient.supportedStorage.includes(need.product.storageRequirement)) {
      blockedNeeds.push({
        recipientFacilityId: need.facilityId,
        productId: need.productId,
        uncoveredNeedUnits: remainingNeed,
        reasons: [
          `${recipient.name} lacks required ${need.product.storageRequirement} storage for ${need.product.genericName}.`,
        ],
      });
      continue;
    }

    // Find candidate donor batches for exact SKU
    const candidateBatches = state.batches
      .filter((b) => b.productId === need.productId && b.facilityId !== need.facilityId)
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate)); // FEFO preference for near-expiry surplus

    if (candidateBatches.length === 0) {
      rejectionReasons.push("No other facility holds physical inventory of this exact SKU.");
    }

    // Rank eligible donor+route pairs
    interface CandidateAlloc {
      donorId: string;
      batchId: string;
      route: Route;
      arrivalDate: string;
      expiryMarginDays: number;
      maxPacks: number;
      donorWasteReductionScore: number;
    }

    const candidates: CandidateAlloc[] = [];

    for (const batch of candidateBatches) {
      const donorId = batch.facilityId;
      // Avoid reciprocal/chained transfers of the same SKU
      if (donorFacilityUsedAsRecipient.has(`${donorId}::${need.productId}`)) {
        rejectionReasons.push(`${donorId}: skipped to avoid chained/reciprocal transfer.`);
        continue;
      }

      if (batch.status !== "available") {
        rejectionReasons.push(
          `${donorId} batch ${batch.id}: status is '${batch.status}' (excluded).`
        );
        continue;
      }

      const batchAtp = remainingBatchAtp.get(batch.id) ?? 0;
      if (batchAtp < need.product.packSize) {
        continue;
      }

      const route = routes.find(
        (r) => r.fromFacilityId === donorId && r.toFacilityId === need.facilityId
      );
      if (!route) {
        rejectionReasons.push(`${donorId} -> ${need.facilityId}: no direct route defined.`);
        continue;
      }
      if (!route.active) {
        rejectionReasons.push(
          `${donorId} -> ${need.facilityId} (${route.id}): route inactive (${route.blockedReason ?? "closed"}).`
        );
        continue;
      }
      if (need.product.storageRequirement === "cold_2_8" && !route.coldChainCapable) {
        rejectionReasons.push(
          `${donorId} -> ${need.facilityId} (${route.id}): route lacks 2-8C cold-chain capability.`
        );
        continue;
      }

      const transitDays = Math.max(1, Math.ceil(route.travelTimeHours / 24));
      const arrivalDate = addDays(state.asOfDate, transitDays);
      const expiryMarginDays = diffDays(arrivalDate, batch.expiryDate);

      if (expiryMarginDays < MIN_SHELF_LIFE_MARGIN_DAYS) {
        rejectionReasons.push(
          `${donorId} batch ${batch.id}: expires in ${expiryMarginDays} days after arrival (below ${MIN_SHELF_LIFE_MARGIN_DAYS}-day minimum).`
        );
        continue;
      }

      // Donor protection: compute total ATP at donor for this product across all batches
      const donorForecast = forecasts.get(`${donorId}::${need.productId}`);
      const donorDailyMean = donorForecast?.meanDailyDemand ?? 0;
      const donorProtectedUnits = Math.ceil(donorDailyMean * DONOR_PROTECTION_DAYS);

      const donorTotalAtp = state.batches
        .filter((b) => b.facilityId === donorId && b.productId === need.productId)
        .reduce((s, b) => s + (remainingBatchAtp.get(b.id) ?? 0), 0);

      const donorSurplus = Math.max(0, donorTotalAtp - donorProtectedUnits);
      const maxFromBatch = Math.min(batchAtp, donorSurplus);

      // Plausible consumption before expiry at recipient
      const maxConsumableBeforeExpiry = Math.max(
        need.product.packSize,
        Math.floor(need.forecast.meanDailyDemand * Math.max(1, expiryMarginDays - 2))
      );

      // Route capacity check
      const curVol = routeUsedVolume.get(route.id) ?? 0;
      const curWt = routeUsedWeight.get(route.id) ?? 0;
      const singlePackMetrics = computeShipmentMetrics(need.product.packSize, need.product);
      const maxPacksByVol = Math.floor(
        (route.maxVolumeLiters - curVol) / Math.max(0.0001, singlePackMetrics.volumeLiters)
      );
      const maxPacksByWt = Math.floor(
        (route.maxWeightKg - curWt) / Math.max(0.0001, singlePackMetrics.weightKg)
      );

      // Recipient storage capacity check
      const recipientCurrentUnits = state.batches
        .filter((b) => b.facilityId === need.facilityId && b.status === "available")
        .reduce((s, b) => s + b.quantity, 0);
      const maxPacksByRecipientCap = Math.max(
        0,
        Math.floor((recipient.storageCapacityUnits - recipientCurrentUnits) / need.product.packSize)
      );

      const maxPacks = Math.min(
        Math.floor(maxFromBatch / need.product.packSize),
        Math.floor(maxConsumableBeforeExpiry / need.product.packSize),
        maxPacksByVol,
        maxPacksByWt,
        maxPacksByRecipientCap
      );

      if (maxPacks <= 0) {
        rejectionReasons.push(
          `${donorId} batch ${batch.id}: insufficient protected surplus or route capacity.`
        );
        continue;
      }

      // Prefer donors whose batch would otherwise expire unused
      const donorDaysToExpiry = diffDays(state.asOfDate, batch.expiryDate);
      const donorLikelyUnused = Math.max(0, batchAtp - donorDailyMean * donorDaysToExpiry);

      candidates.push({
        donorId,
        batchId: batch.id,
        route,
        arrivalDate,
        expiryMarginDays,
        maxPacks,
        donorWasteReductionScore: donorLikelyUnused,
      });
    }

    // Sort candidates: highest waste-reduction / shortest travel time first
    candidates.sort((a, b) => {
      if (b.donorWasteReductionScore !== a.donorWasteReductionScore) {
        return b.donorWasteReductionScore - a.donorWasteReductionScore;
      }
      return a.route.travelTimeHours - b.route.travelTimeHours;
    });

    for (const cand of candidates) {
      if (remainingNeed <= 0) break;
      const desiredPacks = Math.ceil(remainingNeed / need.product.packSize);
      const allocatedPacks = Math.min(desiredPacks, cand.maxPacks);
      if (allocatedPacks <= 0) continue;

      const allocatedUnits = allocatedPacks * need.product.packSize;
      const metrics = computeShipmentMetrics(allocatedUnits, need.product);

      // Reserve in shared planning state
      remainingBatchAtp.set(
        cand.batchId,
        (remainingBatchAtp.get(cand.batchId) ?? 0) - allocatedUnits
      );
      routeUsedVolume.set(
        cand.route.id,
        (routeUsedVolume.get(cand.route.id) ?? 0) + metrics.volumeLiters
      );
      routeUsedWeight.set(
        cand.route.id,
        (routeUsedWeight.get(cand.route.id) ?? 0) + metrics.weightKg
      );
      donorFacilityUsedAsRecipient.add(`${need.facilityId}::${need.productId}`);

      // Compute projected before/after effects using common random streams
      const afterRisk = simulateFacilityProductRisk({
        state,
        facilityId: need.facilityId,
        product: need.product,
        forecast: need.forecast,
        horizonDays,
        simulationPaths,
        seed,
        additionalScheduledArrivals: [
          {
            arrivalDate: cand.arrivalDate,
            quantity: allocatedUnits,
            expiryDate:
              state.batches.find((b) => b.id === cand.batchId)?.expiryDate ??
              addDays(cand.arrivalDate, cand.expiryMarginDays),
          },
        ],
      });

      const donorRisk = risks.get(`${cand.donorId}::${need.productId}`);
      const donorForecast = forecasts.get(`${cand.donorId}::${need.productId}`);
      const projectedBeforeWasteUnits = donorRisk?.expectedExpiringUnits ?? 0;
      let projectedAfterWasteUnits = projectedBeforeWasteUnits;

      if (donorForecast) {
        // Estimate donor waste after removing allocatedUnits from candidate batch
        const donorAfterState = {
          ...state,
          batches: state.batches.map((b) =>
            b.id === cand.batchId ? { ...b, quantity: Math.max(0, b.quantity - allocatedUnits) } : b
          ),
        };
        const donorAfterRisk = simulateFacilityProductRisk({
          state: donorAfterState,
          facilityId: cand.donorId,
          product: need.product,
          forecast: donorForecast,
          horizonDays,
          simulationPaths,
          seed,
        });
        projectedAfterWasteUnits = donorAfterRisk.expectedExpiringUnits;
      }

      const constraintsChecked: ConstraintCheck[] = [
        {
          name: "Exact SKU Match",
          passed: true,
          detail: `${need.product.id} (${need.product.genericName} ${need.product.strength})`,
        },
        {
          name: "Donor Protection (14d)",
          passed: true,
          detail: `${cand.donorId} retains configured 14-day buffer`,
        },
        {
          name: "Storage & Cold-Chain",
          passed: true,
          detail: `Requirement ${need.product.storageRequirement} supported by route & recipient`,
        },
        {
          name: "Shelf Life at Arrival",
          passed: true,
          detail: `${cand.expiryMarginDays} days remaining on arrival (${cand.arrivalDate})`,
        },
        {
          name: "Whole Pack & Route Capacity",
          passed: true,
          detail: `${allocatedPacks} packs (${allocatedUnits} ${need.product.baseUnit}), ${metrics.volumeLiters} L / ${metrics.weightKg} kg`,
        },
      ];

      proposals.push({
        id: `TRF-${cand.donorId.replace("FAC-", "")}-${need.facilityId.replace("FAC-", "")}-${need.productId}-${cand.batchId}`,
        donorFacilityId: cand.donorId,
        recipientFacilityId: need.facilityId,
        productId: need.productId,
        batchId: cand.batchId,
        quantity: allocatedUnits,
        packs: allocatedPacks,
        departureDate: state.asOfDate,
        expectedArrivalDate: cand.arrivalDate,
        routeId: cand.route.id,
        transportCostPaise: cand.route.simulatedCostPaise,
        expiryMarginDays: cand.expiryMarginDays,
        status: "draft",
        sourceRevision: state.revision,
        constraintsChecked,
        projectedBeforeShortageUnits: need.risk.expectedUnmetUnits,
        projectedAfterShortageUnits: afterRisk.expectedUnmetUnits,
        projectedBeforeWasteUnits,
        projectedAfterWasteUnits,
        reason: `Reduces projected unmet demand at ${recipient.name} from ${need.risk.expectedUnmetUnits} to ${afterRisk.expectedUnmetUnits} ${need.product.baseUnit} while utilizing ${cand.donorId} surplus.`,
      });

      remainingNeed -= allocatedUnits;
    }

    if (remainingNeed > 0 && proposals.every((p) => p.recipientFacilityId !== need.facilityId || p.productId !== need.productId)) {
      blockedNeeds.push({
        recipientFacilityId: need.facilityId,
        productId: need.productId,
        uncoveredNeedUnits: remainingNeed,
        reasons:
          rejectionReasons.length > 0
            ? Array.from(new Set(rejectionReasons))
            : ["No eligible donor surplus available under current constraints."],
      });
    }
  }

  const totalTransportCostPaise = proposals.reduce((s, p) => s + p.transportCostPaise, 0);

  return {
    proposals,
    blockedNeeds,
    totalTransportCostPaise,
  };
}
