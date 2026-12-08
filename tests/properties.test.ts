import fc from "fast-check";
import { buildSeededScenario } from "@/lib/data/seed";
import { forecastFacilityProduct } from "@/lib/forecasting/forecaster";
import { addDays, diffDays } from "@/lib/inventory/date";
import { advanceLedgerDays, verifyConservationInvariant } from "@/lib/inventory/ledger";
import { computeShipmentMetrics, roundUpToPacks } from "@/lib/inventory/units";
import type { Product } from "@/types/domain";

const sampleProduct: Product = {
  id: "MED-PROP",
  genericName: "Test Medicine",
  formulation: "Tablet",
  strength: "500 mg",
  baseUnit: "tablets",
  packSize: 10,
  unitAcquisitionCostPaise: 100,
  unitVolumeCm3: 10,
  unitWeightGrams: 8,
  storageRequirement: "ambient_15_25",
  minShelfLifeAtReceiptDays: 30,
  logisticsPriorityClass: "essential_high",
  defaultLeadTimeDays: 7,
  minOrderPacks: 2,
};

describe("MediRadar Property-Based Invariants (fast-check)", () => {
  test("date addition and difference form an exact integer-day group", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 365 }),
        fc.integer({ min: -60, max: 60 }),
        (offset, delta) => {
          const base = addDays("2026-01-01", offset);
          const moved = addDays(base, delta);
          expect(diffDays(base, moved)).toBe(delta);
        }
      ),
      { seed: 202604, numRuns: 50 }
    );
  });

  test("roundUpToPacks always produces whole pack multiples and respects minOrderPacks", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 1, max: 5 }),
        (needed, packSize, minOrderPacks) => {
          const prod: Product = { ...sampleProduct, packSize, minOrderPacks };
          const res = roundUpToPacks(needed, prod, true);
          expect(res.units % packSize).toBe(0);
          expect(res.units).toBe(res.packs * packSize);
          expect(res.packs).toBeGreaterThanOrEqual(minOrderPacks);
          expect(res.units).toBeGreaterThanOrEqual(needed);
          const metrics = computeShipmentMetrics(res.units, prod);
          expect(metrics.volumeLiters).toBeGreaterThan(0);
          expect(metrics.weightKg).toBeGreaterThan(0);
        }
      ),
      { seed: 202604, numRuns: 50 }
    );
  });

  test("ledger conservation and nonnegative physical stock hold under arbitrary bounded daily demand", () => {
    const seeded = buildSeededScenario("challenge_example");
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 8 }), { minLength: 1, maxLength: 14 }),
        (demands) => {
          const endState = advanceLedgerDays(seeded.initialLedger, demands.length, (d) => {
            const idx = diffDays(seeded.initialLedger.asOfDate, d) - 1;
            const qty = demands[idx] ?? 0;
            return { "FAC-A::MED-X": qty, "FAC-B::MED-X": qty };
          });
          expect(verifyConservationInvariant(endState, seeded.products).valid).toBe(true);
          for (const b of endState.batches) {
            expect(b.quantity).toBeGreaterThanOrEqual(0);
          }
        }
      ),
      { seed: 202604, numRuns: 25 }
    );
  });

  test("forecaster is strictly invariant to any future observations after asOfDate", () => {
    const seeded = buildSeededScenario("challenge_example");
    const asOf = seeded.spec.asOfDate;
    const baseForecast = forecastFacilityProduct({
      records: seeded.consumptionHistory,
      facilityId: "FAC-A",
      productId: "MED-X",
      asOfDate: asOf,
      horizonDays: 14,
    });

    fc.assert(
      fc.property(fc.integer({ min: 1, max: 500 }), (futureSpike) => {
        const withFuture = [
          ...seeded.consumptionHistory,
          {
            id: "CON-FUTURE-SPIKE",
            date: addDays(asOf, 1),
            facilityId: "FAC-A",
            productId: "MED-X",
            dispensedUnits: futureSpike,
            observedAvailableUnits: futureSpike,
            isMissing: false,
            isStockoutCensored: false,
          },
        ];
        const f = forecastFacilityProduct({
          records: withFuture,
          facilityId: "FAC-A",
          productId: "MED-X",
          asOfDate: asOf,
          horizonDays: 14,
        });
        expect(f.meanDailyDemand).toBe(baseForecast.meanDailyDemand);
        expect(f.points).toEqual(baseForecast.points);
      }),
      { seed: 202604, numRuns: 20 }
    );
  });
});
