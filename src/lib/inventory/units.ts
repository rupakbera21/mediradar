import type { Product } from "@/types/domain";

/** Validates that physical inventory quantities are finite non-negative integers. */
export function assertWholeNonNegative(value: number, label: string): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer, got ${value}`);
  }
  return value;
}

export function assertWholePositive(value: number, label: string): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer, got ${value}`);
  }
  return value;
}

export function packsToBaseUnits(packs: number, product: Product): number {
  assertWholeNonNegative(packs, "packs");
  return packs * product.packSize;
}

/** Rounds a needed base-unit quantity up to whole sealed packs, honoring `minOrderPacks`. */
export function roundUpToPacks(
  neededBaseUnits: number,
  product: Product,
  respectMinOrder = true
): { packs: number; units: number } {
  if (!Number.isFinite(neededBaseUnits) || neededBaseUnits <= 0) {
    return { packs: 0, units: 0 };
  }
  const rawPacks = Math.ceil(neededBaseUnits / product.packSize);
  const packs = respectMinOrder ? Math.max(rawPacks, product.minOrderPacks) : rawPacks;
  return {
    packs,
    units: packs * product.packSize,
  };
}

export function computeShipmentMetrics(
  units: number,
  product: Product
): { volumeLiters: number; weightKg: number } {
  assertWholeNonNegative(units, "units");
  return {
    volumeLiters: Number(((units * product.unitVolumeCm3) / 1000).toFixed(4)),
    weightKg: Number(((units * product.unitWeightGrams) / 1000).toFixed(4)),
  };
}
