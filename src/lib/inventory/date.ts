import type { DateOnly } from "@/types/domain";

const MS_PER_DAY = 86_400_000;

/** Parses a validated `YYYY-MM-DD` simulation calendar date into UTC milliseconds. */
export function parseDateOnly(date: DateOnly): number {
  const parts = date.split("-");
  if (parts.length !== 3) {
    throw new Error(`Invalid DateOnly string: ${date}`);
  }
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  const utc = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(utc)) {
    throw new Error(`Invalid DateOnly values: ${date}`);
  }
  return utc;
}

export function formatDateOnly(utcMs: number): DateOnly {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function addDays(date: DateOnly, days: number): DateOnly {
  if (!Number.isInteger(days)) {
    throw new Error(`addDays requires integer days, got ${days}`);
  }
  return formatDateOnly(parseDateOnly(date) + days * MS_PER_DAY);
}

export function diffDays(from: DateOnly, to: DateOnly): number {
  return Math.round((parseDateOnly(to) - parseDateOnly(from)) / MS_PER_DAY);
}

export function isOnOrBefore(a: DateOnly, b: DateOnly): boolean {
  return parseDateOnly(a) <= parseDateOnly(b);
}

export function isBefore(a: DateOnly, b: DateOnly): boolean {
  return parseDateOnly(a) < parseDateOnly(b);
}

export function dayOfWeek(date: DateOnly): number {
  return new Date(parseDateOnly(date)).getUTCDay();
}

/** Formats integer minor currency units (`paise`) as Indian Rupees (INR). */
export function formatInrFromPaise(paise: number): string {
  const rupees = paise / 100;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(rupees);
}

/**
 * Deterministic Mulberry32 PRNG for reproducible simulation streams.
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return function nextRandom(): number {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashStringSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
