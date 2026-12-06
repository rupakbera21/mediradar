import fs from "fs";
import path from "path";
import { buildSeededScenario } from "../src/lib/data/seed";
import { forecastFacilityProduct } from "../src/lib/forecasting/forecaster";
import { addDays } from "../src/lib/inventory/date";
import { advanceLedgerDays, verifyConservationInvariant } from "../src/lib/inventory/ledger";
import { transitionTransferProposal } from "../src/lib/inventory/workflow";
import { runSupplyAnalysis } from "../src/lib/planning/engine";
import { simulateFacilityProductRisk } from "../src/lib/simulation/fefoSim";

function runForecastBacktest() {
  const seeded = buildSeededScenario("district_network");
  const splitDate = addDays(seeded.spec.asOfDate, -14);
  const horizon = 14;

  const byRegime = new Map<
    string,
    {
      seriesCount: number;
      absErrors: number[];
      actualSum: number;
      inBandCount: number;
      totalPoints: number;
      brierErrors: number[];
    }
  >();

  for (const fac of seeded.facilities) {
    for (const prod of seeded.products) {
      if (!fac.supportedStorage.includes(prod.storageRequirement)) continue;

      const forecast = forecastFacilityProduct({
        records: seeded.consumptionHistory,
        facilityId: fac.id,
        productId: prod.id,
        asOfDate: splitDate,
        horizonDays: horizon,
      });

      const risk = simulateFacilityProductRisk({
        state: seeded.initialLedger,
        facilityId: fac.id,
        product: prod,
        forecast,
        horizonDays: horizon,
        simulationPaths: 60,
        seed: 202604,
      });

      const bucket = byRegime.get(forecast.demandRegime) ?? {
        seriesCount: 0,
        absErrors: [],
        actualSum: 0,
        inBandCount: 0,
        totalPoints: 0,
        brierErrors: [],
      };
      bucket.seriesCount += 1;

      const actualFuture = seeded.consumptionHistory.filter(
        (r) =>
          r.facilityId === fac.id &&
          r.productId === prod.id &&
          r.date > splitDate &&
          r.date <= seeded.spec.asOfDate &&
          !r.isMissing
      );

      let hadShortageActual = 0;
      for (const pt of forecast.points) {
        const obs = actualFuture.find((a) => a.date === pt.date);
        if (!obs) continue;
        bucket.absErrors.push(Math.abs(obs.dispensedUnits - pt.mean));
        bucket.actualSum += obs.dispensedUnits;
        bucket.totalPoints += 1;
        if (obs.dispensedUnits >= Math.floor(pt.p10) && obs.dispensedUnits <= Math.ceil(pt.p90)) {
          bucket.inBandCount += 1;
        }
        if (obs.isStockoutCensored) hadShortageActual = 1;
      }

      bucket.brierErrors.push((risk.probUnmetWithinLeadTime - hadShortageActual) ** 2);
      byRegime.set(forecast.demandRegime, bucket);
    }
  }

  return Array.from(byRegime.entries()).map(([regime, b]) => {
    const mae =
      b.absErrors.length > 0
        ? Number((b.absErrors.reduce((s, x) => s + x, 0) / b.absErrors.length).toFixed(3))
        : 0;
    const wape =
      b.actualSum > 0
        ? Number((b.absErrors.reduce((s, x) => s + x, 0) / b.actualSum).toFixed(3))
        : null;
    const leadTimeBrierScore =
      b.brierErrors.length > 0
        ? Number((b.brierErrors.reduce((s, x) => s + x, 0) / b.brierErrors.length).toFixed(4))
        : 0;
    const intervalCoverageP10P90 =
      b.totalPoints > 0 ? Number((b.inBandCount / b.totalPoints).toFixed(3)) : 0;

    return {
      regime,
      seriesCount: b.seriesCount,
      mae,
      wape,
      leadTimeBrierScore,
      intervalCoverageP10P90,
    };
  });
}

function runPairedPolicyEval(seedsCount = 20) {
  let indUnmetSum = 0;
  let coordUnmetSum = 0;
  let indExpSum = 0;
  let coordExpSum = 0;
  let indDemandSum = 0;
  let coordDemandSum = 0;
  let transferCountSum = 0;

  for (let i = 0; i < seedsCount; i++) {
    const seed = 202600 + i;
    const seeded = buildSeededScenario("district_network", { seed });
    const getDemand = (d: string) => seeded.latentFutureDemand[d] ?? {};

    // Count true latent demand over 14 days
    let totalLatent14 = 0;
    for (let day = 1; day <= 14; day++) {
      const d = addDays(seeded.spec.asOfDate, day);
      const dayDem = getDemand(d);
      for (const val of Object.values(dayDem)) totalLatent14 += val;
    }

    // 1. Independent baseline (no transfers)
    const indEnd = advanceLedgerDays(seeded.initialLedger, 14, getDemand);
    const indUnmet = Object.values(indEnd.unmetDemandByFacilityProduct).reduce((s, v) => s + v, 0);
    const indExp = indEnd.events
      .filter((e) => e.type === "expiry_writeoff")
      .reduce((s, e) => s + e.quantity, 0);

    // 2. Coordinated redistribution enabled
    const analysis = runSupplyAnalysis(seeded.spec);
    let coordState = analysis.ledger;
    let appliedTransfers = 0;
    for (const trf of analysis.transferProposals) {
      const app = transitionTransferProposal({
        state: coordState,
        proposal: { ...trf, sourceRevision: coordState.revision },
        action: "approve_transfer",
        role: "district_officer",
        facilities: analysis.facilities,
        products: analysis.products,
        routes: analysis.routes,
      });
      if (app.ok && app.proposal) {
        const disp = transitionTransferProposal({
          state: app.state,
          proposal: app.proposal,
          action: "dispatch_transfer",
          role: "district_officer",
          facilities: analysis.facilities,
          products: analysis.products,
          routes: analysis.routes,
        });
        if (disp.ok) {
          coordState = disp.state;
          appliedTransfers += 1;
        }
      }
    }

    const coordEnd = advanceLedgerDays(coordState, 14, getDemand);
    const check = verifyConservationInvariant(coordEnd, seeded.products);
    if (!check.valid) {
      throw new Error(`Conservation violated on seed ${seed}`);
    }
    const coordUnmet = Object.values(coordEnd.unmetDemandByFacilityProduct).reduce(
      (s, v) => s + v,
      0
    );
    const coordExp = coordEnd.events
      .filter((e) => e.type === "expiry_writeoff")
      .reduce((s, e) => s + e.quantity, 0);

    indUnmetSum += indUnmet;
    coordUnmetSum += coordUnmet;
    indExpSum += indExp;
    coordExpSum += coordExp;
    indDemandSum += totalLatent14;
    coordDemandSum += totalLatent14;
    transferCountSum += appliedTransfers;
  }

  return {
    independentUnmetUnitsMean: Number((indUnmetSum / seedsCount).toFixed(1)),
    coordinatedUnmetUnitsMean: Number((coordUnmetSum / seedsCount).toFixed(1)),
    independentExpiredUnitsMean: Number((indExpSum / seedsCount).toFixed(1)),
    coordinatedExpiredUnitsMean: Number((coordExpSum / seedsCount).toFixed(1)),
    independentFillRate: Number((1 - indUnmetSum / Math.max(1, indDemandSum)).toFixed(4)),
    coordinatedFillRate: Number((1 - coordUnmetSum / Math.max(1, coordDemandSum)).toFixed(4)),
    coordinatedTransferCountMean: Number((transferCountSum / seedsCount).toFixed(1)),
  };
}

function runIntermittentBaselineComparison() {
  const seeded = buildSeededScenario("district_network");
  const splitDate = addDays(seeded.spec.asOfDate, -14);
  const horizon = 14;

  let crostonAbsErr = 0;
  let ma14AbsErr = 0;
  let seasonalAbsErr = 0;
  let actualSum = 0;
  let count = 0;

  for (const fac of seeded.facilities) {
    for (const prod of seeded.products) {
      if (!fac.supportedStorage.includes(prod.storageRequirement)) continue;
      const forecast = forecastFacilityProduct({
        records: seeded.consumptionHistory,
        facilityId: fac.id,
        productId: prod.id,
        asOfDate: splitDate,
        horizonDays: horizon,
      });
      if (forecast.demandRegime !== "intermittent") continue;

      const train = seeded.consumptionHistory
        .filter(
          (r) =>
            r.facilityId === fac.id &&
            r.productId === prod.id &&
            r.date <= splitDate &&
            !r.isMissing
        )
        .sort((a, b) => a.date.localeCompare(b.date));

      const recent14 = train.slice(-14);
      const ma14 =
        recent14.length > 0
          ? recent14.reduce((s, r) => s + r.dispensedUnits, 0) / recent14.length
          : 0;
      const last7 = train.slice(-7).map((r) => r.dispensedUnits);

      const actualFuture = seeded.consumptionHistory.filter(
        (r) =>
          r.facilityId === fac.id &&
          r.productId === prod.id &&
          r.date > splitDate &&
          r.date <= seeded.spec.asOfDate &&
          !r.isMissing
      );

      for (let i = 0; i < forecast.points.length; i++) {
        const pt = forecast.points[i]!;
        const obs = actualFuture.find((a) => a.date === pt.date);
        if (!obs) continue;
        const sPred = last7.length > 0 ? (last7[i % last7.length] ?? 0) : 0;
        crostonAbsErr += Math.abs(obs.dispensedUnits - pt.mean);
        ma14AbsErr += Math.abs(obs.dispensedUnits - ma14);
        seasonalAbsErr += Math.abs(obs.dispensedUnits - sPred);
        actualSum += obs.dispensedUnits;
        count += 1;
      }
    }
  }

  return {
    observations: count,
    crostonSbaMae: count > 0 ? Number((crostonAbsErr / count).toFixed(3)) : 0,
    crostonSbaWape: actualSum > 0 ? Number((crostonAbsErr / actualSum).toFixed(3)) : null,
    movingAverage14dMae: count > 0 ? Number((ma14AbsErr / count).toFixed(3)) : 0,
    movingAverage14dWape: actualSum > 0 ? Number((ma14AbsErr / actualSum).toFixed(3)) : null,
    seasonalNaiveMae: count > 0 ? Number((seasonalAbsErr / count).toFixed(3)) : 0,
    seasonalNaiveWape: actualSum > 0 ? Number((seasonalAbsErr / actualSum).toFixed(3)) : null,
  };
}

const report = {
  generatedAt: new Date().toISOString(),
  engineVersion: "1.0.0",
  seedsCount: 20,
  forecastBacktest: runForecastBacktest(),
  intermittentBaselineComparison: runIntermittentBaselineComparison(),
  networkPolicyComparison: runPairedPolicyEval(20),
};

const outPath = path.join(process.cwd(), "evals", "results.json");
fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
console.log("Evaluation complete ->", outPath);
console.log(JSON.stringify(report, null, 2));
