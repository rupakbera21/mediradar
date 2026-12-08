import type {
  DateOnly,
  ForecastResult,
  Product,
  RiskResult,
} from "@/types/domain";
import {
  addDays,
  createSeededRng,
  hashStringSeed,
  isOnOrBefore,
} from "@/lib/inventory/date";
import {
  getBatchAvailableToPromise,
  getFacilityProductStockSummary,
  type LedgerState,
} from "@/lib/inventory/ledger";

interface SimBatch {
  qty: number;
  expiryDate: DateOnly;
}

function sampleDailyDemandCount(
  mean: number,
  isIntermittent: boolean,
  rng: () => number
): number {
  if (mean <= 0) return 0;
  if (isIntermittent) {
    // Preserve intermittency: probability p of a burst
    const p = Math.min(0.45, Math.max(0.1, mean / 4));
    if (rng() > p) return 0;
    const burstMean = mean / p;
    return Math.max(1, Math.round(burstMean * (0.6 + rng() * 0.8)));
  }
  // Overdispersed count around mean using Knuth-style Poisson + mild dispersion
  const L = Math.exp(-Math.min(mean, 30));
  if (mean <= 30) {
    let k = 0;
    let p = 1;
    do {
      k += 1;
      p *= rng();
    } while (p > L);
    return Math.max(0, k - 1);
  }
  // Normal approximation for larger means
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return Math.max(0, Math.round(mean + Math.sqrt(mean) * z));
}

/**
 * Runs seeded Monte Carlo FEFO forward paths over `horizonDays` to estimate
 * stockout probabilities, right-censored first-unmet dates, and expected expiry losses.
 */
export function simulateFacilityProductRisk(params: {
  state: LedgerState;
  facilityId: string;
  product: Product;
  forecast: ForecastResult;
  horizonDays: number;
  simulationPaths: number;
  seed: number;
  additionalScheduledArrivals?: Array<{ arrivalDate: DateOnly; quantity: number; expiryDate: DateOnly }>;
}): RiskResult {
  const {
    state,
    facilityId,
    product,
    forecast,
    horizonDays,
    simulationPaths,
    seed,
    additionalScheduledArrivals = [],
  } = params;

  const summary = getFacilityProductStockSummary(state, facilityId, product.id);

  // Base eligible batches (ATP after subtracting active reservations)
  const baseBatches: SimBatch[] = [];
  for (const b of state.batches) {
    if (b.facilityId !== facilityId || b.productId !== product.id) continue;
    const atp = getBatchAvailableToPromise(b, state.reservations, state.asOfDate);
    if (atp > 0) {
      baseBatches.push({ qty: atp, expiryDate: b.expiryDate });
    }
  }
  baseBatches.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

  // Scheduled arrivals from confirmed supplier orders & in-transit transfers
  const arrivalsByDayOffset = new Map<number, SimBatch[]>();
  const registerArrival = (arrivalDate: DateOnly, qty: number, expiryDate: DateOnly) => {
    for (let day = 1; day <= horizonDays; day++) {
      if (addDays(state.asOfDate, day) === arrivalDate) {
        const list = arrivalsByDayOffset.get(day) ?? [];
        list.push({ qty, expiryDate });
        arrivalsByDayOffset.set(day, list);
        break;
      }
    }
  };

  for (const order of state.supplierOrders) {
    if (
      order.facilityId === facilityId &&
      order.productId === product.id &&
      (order.status === "placed" || order.status === "in_transit")
    ) {
      registerArrival(
        order.expectedArrivalDate,
        order.quantity,
        addDays(order.expectedArrivalDate, order.remainingShelfLifeAtReceiptDays)
      );
    }
  }

  for (const ship of state.inTransit) {
    if (ship.recipientFacilityId === facilityId && ship.productId === product.id) {
      registerArrival(ship.expectedArrivalDate, ship.quantity, ship.expiryDate);
    }
  }

  for (const extra of additionalScheduledArrivals) {
    registerArrival(extra.arrivalDate, extra.quantity, extra.expiryDate);
  }

  const isIntermittent = forecast.demandRegime === "intermittent";
  const leadTimeDays = Math.min(horizonDays, product.defaultLeadTimeDays);

  let pathsWithUnmetInLeadTime = 0;
  let pathsWithUnmetInHorizon = 0;
  let totalUnmetUnits = 0;
  let totalExpiringUnits = 0;
  const firstUnmetDayOffsets: number[] = []; // only paths that actually had unmet demand

  for (let pIdx = 0; pIdx < simulationPaths; pIdx++) {
    const pathSeed = hashStringSeed(`${seed}::${facilityId}::${product.id}::${pIdx}`);
    const rng = createSeededRng(pathSeed);

    const batches: SimBatch[] = baseBatches.map((b) => ({ ...b }));
    let firstUnmetDay: number | null = null;
    let hadUnmetLeadTime = false;

    for (let day = 1; day <= horizonDays; day++) {
      const currentDate = addDays(state.asOfDate, day);

      // 1. Opening expiry
      for (const b of batches) {
        if (b.qty > 0 && isOnOrBefore(b.expiryDate, currentDate)) {
          totalExpiringUnits += b.qty;
          b.qty = 0;
        }
      }

      // 2. Arrivals
      const arriving = arrivalsByDayOffset.get(day);
      if (arriving) {
        for (const arr of arriving) {
          batches.push({ ...arr });
        }
        batches.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
      }

      // 3. Demand
      const mean = forecast.points[day - 1]?.mean ?? forecast.meanDailyDemand;
      let demand = sampleDailyDemandCount(mean, isIntermittent, rng);

      if (demand > 0) {
        for (const b of batches) {
          if (demand <= 0) break;
          if (b.qty <= 0) continue;
          const take = Math.min(b.qty, demand);
          b.qty -= take;
          demand -= take;
        }
        if (demand > 0) {
          totalUnmetUnits += demand;
          if (firstUnmetDay === null) {
            firstUnmetDay = day;
          }
          if (day <= leadTimeDays) {
            hadUnmetLeadTime = true;
          }
        }
      }
    }

    if (hadUnmetLeadTime) pathsWithUnmetInLeadTime += 1;
    if (firstUnmetDay !== null) {
      pathsWithUnmetInHorizon += 1;
      firstUnmetDayOffsets.push(firstUnmetDay);
    }
  }

  const probUnmetWithinLeadTime = Number((pathsWithUnmetInLeadTime / simulationPaths).toFixed(3));
  const probUnmetWithinHorizon = Number((pathsWithUnmetInHorizon / simulationPaths).toFixed(3));
  const expectedUnmetUnits = Number((totalUnmetUnits / simulationPaths).toFixed(1));
  const expectedExpiringUnits = Number((totalExpiringUnits / simulationPaths).toFixed(1));
  const expectedExpiringValuePaise = Math.round(
    expectedExpiringUnits * product.unitAcquisitionCostPaise
  );

  // Expected-demand cover days (explicit deterministic ratio of ATP / mean daily demand)
  const expectedCoverDays =
    forecast.meanDailyDemand > 0.001
      ? Number((summary.availableToPromise / forecast.meanDailyDemand).toFixed(1))
      : null;

  // Unconditional quantiles with right-censoring: if fewer than 50% of paths stockout, P50 is null ("no shortage within horizon")
  let firstUnmetDemandDateP50: DateOnly | null = null;
  let firstUnmetDemandDateP10: DateOnly | null = null;

  if (firstUnmetDayOffsets.length > 0) {
    // Sort event offsets ascending; right-censored paths are > horizonDays
    const sorted = [...firstUnmetDayOffsets].sort((a, b) => a - b);
    const p10Idx = Math.floor(0.1 * simulationPaths);
    const p50Idx = Math.floor(0.5 * simulationPaths);
    if (p10Idx < sorted.length) {
      firstUnmetDemandDateP10 = addDays(state.asOfDate, sorted[p10Idx]!);
    }
    if (p50Idx < sorted.length) {
      firstUnmetDemandDateP50 = addDays(state.asOfDate, sorted[p50Idx]!);
    }
  }

  let riskTier: RiskResult["riskTier"] = "low";
  if (
    probUnmetWithinLeadTime >= 0.5 ||
    (expectedCoverDays !== null && expectedCoverDays <= 5)
  ) {
    riskTier = "critical";
  } else if (
    probUnmetWithinLeadTime >= 0.25 ||
    probUnmetWithinHorizon >= 0.5 ||
    (expectedCoverDays !== null && expectedCoverDays <= 10)
  ) {
    riskTier = "high";
  } else if (
    probUnmetWithinHorizon >= 0.15 ||
    expectedExpiringUnits >= product.packSize
  ) {
    riskTier = "moderate";
  }

  return {
    facilityId,
    productId: product.id,
    asOfDate: state.asOfDate,
    usableOnHandUnits: summary.usableOnHand,
    reservedUnits: summary.reservedUnits,
    availableToPromiseUnits: summary.availableToPromise,
    blockedUnits: summary.blockedUnits,
    expectedCoverDays,
    probUnmetWithinLeadTime,
    probUnmetWithinHorizon,
    expectedUnmetUnits,
    firstUnmetDemandDateP50,
    firstUnmetDemandDateP10,
    expectedExpiringUnits,
    expectedExpiringValuePaise,
    riskTier,
    horizonDays,
    simulationPaths,
  };
}
