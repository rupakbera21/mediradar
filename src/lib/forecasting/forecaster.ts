import type {
  ConsumptionRecord,
  DailyForecastPoint,
  DateOnly,
  ForecastMethod,
  ForecastResult,
} from "@/types/domain";
import { addDays, dayOfWeek, isOnOrBefore } from "@/lib/inventory/date";

export const FORECAST_METHOD_VERSION = "1.0.0";

function crostonSbaMean(values: number[], alpha = 0.2): { mean: number; pNonZero: number; avgSize: number } {
  let z = 0;
  let p = 1;
  let q = 1;
  let initialized = false;

  for (const y of values) {
    if (y > 0) {
      if (!initialized) {
        z = y;
        p = Math.max(1, q);
        initialized = true;
      } else {
        z = alpha * y + (1 - alpha) * z;
        p = alpha * q + (1 - alpha) * p;
      }
      q = 1;
    } else {
      q += 1;
    }
  }

  if (!initialized || p <= 0) {
    return { mean: 0, pNonZero: 0, avgSize: 0 };
  }
  const sbaFactor = 1 - alpha / 2;
  const mean = sbaFactor * (z / p);
  return { mean, pNonZero: Math.min(1, 1 / p), avgSize: z };
}

/**
 * Fits a demand forecast strictly on observations on or before `asOfDate`.
 * Automatically selects `low_info_fallback`, `moving_average`, `croston_sba`,
 * or `seasonal_naive` based on history length, intermittency, and surge signals.
 */
export function forecastFacilityProduct(params: {
  records: ConsumptionRecord[];
  facilityId: string;
  productId: string;
  asOfDate: DateOnly;
  horizonDays: number;
  demandMultiplier?: number;
}): ForecastResult {
  const {
    records,
    facilityId,
    productId,
    asOfDate,
    horizonDays,
    demandMultiplier = 1,
  } = params;

  // Strictly filter to records at or before asOfDate (no future leakage)
  const scoped = records
    .filter(
      (r) =>
        r.facilityId === facilityId &&
        r.productId === productId &&
        isOnOrBefore(r.date, asOfDate)
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  const dataQualityFlags: string[] = [];
  const missingCount = scoped.filter((r) => r.isMissing).length;
  const censoredCount = scoped.filter((r) => r.isStockoutCensored).length;
  if (missingCount > 0) {
    dataQualityFlags.push(`${missingCount} missing day(s) excluded from zero-demand count`);
  }
  if (censoredCount > 0) {
    dataQualityFlags.push(`${censoredCount} stockout-censored record(s) may understate true demand`);
  }

  const valid = scoped.filter((r) => !r.isMissing);
  const windowRecords = valid.slice(-42);
  const values = windowRecords.map((r) => r.dispensedUnits);

  let method: ForecastMethod = "seasonal_naive";
  let demandRegime: ForecastResult["demandRegime"] = "smooth";
  let baseMean = 0;
  let stdDev = 0;

  if (values.length < 7) {
    method = "low_info_fallback";
    demandRegime = "insufficient_history";
    baseMean =
      values.length > 0
        ? values.reduce((a, b) => a + b, 0) / values.length
        : 0;
    stdDev = Math.max(1, baseMean * 0.65);
    dataQualityFlags.push("Insufficient history (<7 valid days): using low-information fallback");
  } else {
    const sumAll = values.reduce((a, b) => a + b, 0);
    if (sumAll === 0) {
      method = "moving_average";
      demandRegime = "all_zero";
      baseMean = 0;
      stdDev = 0;
    } else {
      const zeroFraction = values.filter((v) => v === 0).length / values.length;
      const recent7 = values.slice(-7);
      const prior21 = values.slice(-28, -7);
      const mean7 = recent7.reduce((a, b) => a + b, 0) / recent7.length;
      const meanPrior =
        prior21.length >= 7
          ? prior21.reduce((a, b) => a + b, 0) / prior21.length
          : mean7;

      if (zeroFraction > 0.35) {
        method = "croston_sba";
        demandRegime = "intermittent";
        const croston = crostonSbaMean(values);
        baseMean = croston.mean;
        const variance =
          values.reduce((acc, v) => acc + (v - baseMean) ** 2, 0) /
          Math.max(1, values.length - 1);
        stdDev = Math.sqrt(variance);
      } else if (meanPrior > 0 && mean7 > meanPrior * 1.35) {
        method = "moving_average";
        demandRegime = "trend_surge";
        baseMean = mean7;
        const variance =
          recent7.reduce((acc, v) => acc + (v - baseMean) ** 2, 0) /
          Math.max(1, recent7.length - 1);
        stdDev = Math.max(0.5, Math.sqrt(variance));
      } else {
        method = "seasonal_naive";
        demandRegime = "smooth";
        baseMean = values.slice(-28).reduce((a, b) => a + b, 0) / Math.min(28, values.length);
        const variance =
          values.slice(-28).reduce((acc, v) => acc + (v - baseMean) ** 2, 0) /
          Math.max(1, Math.min(28, values.length) - 1);
        stdDev = Math.max(0.35, Math.sqrt(variance));
      }
    }
  }

  // Seasonal day-of-week profile for smooth regime
  const dowMeans: number[] = [1, 1, 1, 1, 1, 1, 1];
  if (method === "seasonal_naive" && baseMean > 0) {
    const buckets: number[][] = [[], [], [], [], [], [], []];
    for (const r of windowRecords.slice(-28)) {
      const dow = dayOfWeek(r.date);
      buckets[dow]?.push(r.dispensedUnits);
    }
    for (let d = 0; d < 7; d++) {
      const b = buckets[d] ?? [];
      if (b.length > 0) {
        const m = b.reduce((a, x) => a + x, 0) / b.length;
        dowMeans[d] = m / baseMean;
      }
    }
  }

  const points: DailyForecastPoint[] = [];
  const inflatedStd = censoredCount > 0 ? stdDev * 1.25 : stdDev;

  for (let day = 1; day <= horizonDays; day++) {
    const date = addDays(asOfDate, day);
    const dow = dayOfWeek(date);
    const seasonalFactor = method === "seasonal_naive" ? (dowMeans[dow] ?? 1) : 1;
    const mean = Math.max(0, baseMean * seasonalFactor * demandMultiplier);
    const spread = inflatedStd * demandMultiplier;
    const p10 = Math.max(0, Number((mean - 1.28 * spread).toFixed(2)));
    const p50 = Number(mean.toFixed(2));
    const p90 = Number((mean + 1.28 * spread).toFixed(2));

    points.push({
      date,
      mean: Number(mean.toFixed(3)),
      p10,
      p50,
      p90,
    });
  }

  const overallMean =
    points.length > 0
      ? Number((points.reduce((a, p) => a + p.mean, 0) / points.length).toFixed(3))
      : 0;

  return {
    facilityId,
    productId,
    asOfDate,
    method,
    methodVersion: FORECAST_METHOD_VERSION,
    trainingWindowDays: values.length,
    demandRegime,
    meanDailyDemand: overallMean,
    uncertaintyRangeLabel:
      "Simulated prediction range (empirical/count dispersion, not a clinical guarantee)",
    dataQualityFlags,
    points,
  };
}
