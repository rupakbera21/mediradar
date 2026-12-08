import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

export type ProviderName = "gemini" | "groq";

interface CircuitState {
  openUntilMs: number;
  consecutiveFailures: number;
  lastReason: string;
}

/**
 * Process-local circuit breaker state (not distributed across serverless instances).
 */
const circuitBreakers: Record<ProviderName, CircuitState> = {
  gemini: { openUntilMs: 0, consecutiveFailures: 0, lastReason: "" },
  groq: { openUntilMs: 0, consecutiveFailures: 0, lastReason: "" },
};

const MAX_LOCAL_INFLIGHT = 8;
let currentLocalInflight = 0;

let cachedRedis: Redis | null = null;
let cachedRatelimit: Ratelimit | null = null;

function getRedisClient(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  if (!cachedRedis) {
    cachedRedis = new Redis({ url, token });
  }
  return cachedRedis;
}

export function isRedisConfigured(): boolean {
  return Boolean(
    process.env.UPSTASH_REDIS_REST_URL?.trim() &&
      process.env.UPSTASH_REDIS_REST_TOKEN?.trim()
  );
}

export function isCircuitOpen(provider: ProviderName, nowMs = Date.now()): boolean {
  return circuitBreakers[provider].openUntilMs > nowMs;
}

export function recordProviderSuccess(provider: ProviderName): void {
  circuitBreakers[provider] = {
    openUntilMs: 0,
    consecutiveFailures: 0,
    lastReason: "",
  };
}

export function recordProviderFailure(
  provider: ProviderName,
  permanent: boolean,
  reason: string,
  nowMs = Date.now()
): void {
  const state = circuitBreakers[provider];
  state.consecutiveFailures += 1;
  state.lastReason = reason;
  if (permanent || state.consecutiveFailures >= 3) {
    // Open circuit for 2 minutes on permanent failure or 3 consecutive failures
    state.openUntilMs = nowMs + (permanent ? 120_000 : 45_000);
  }
}

export interface AdmissionResult {
  allowed: boolean;
  reason?: string;
  mode: "upstash_redis" | "local_dev_bounded" | "blocked_no_distributed_quota";
}

/**
 * Checks distributed Upstash Redis rate limit & daily quota before paid LLM calls.
 * In production without Upstash Redis, paid provider calls are disabled and the app
 * falls back to deterministic engine explanations (never fails open).
 */
export async function admitPaidProviderCall(clientKey: string): Promise<AdmissionResult> {
  if (currentLocalInflight >= MAX_LOCAL_INFLIGHT) {
    return {
      allowed: false,
      reason: "Process-local concurrency limit reached; using deterministic engine fallback.",
      mode: isRedisConfigured() ? "upstash_redis" : "local_dev_bounded",
    };
  }

  const redis = getRedisClient();
  if (!redis) {
    if (process.env.NODE_ENV === "production") {
      return {
        allowed: false,
        reason:
          "Distributed quota admission (Upstash Redis) is not configured in production; using engine-only explanation.",
        mode: "blocked_no_distributed_quota",
      };
    }
    return { allowed: true, mode: "local_dev_bounded" };
  }

  try {
    if (!cachedRatelimit) {
      cachedRatelimit = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(12, "1 m"),
        prefix: "mediradar:rl",
      });
    }
    const rl = await cachedRatelimit.limit(`ai:${clientKey}`);
    if (!rl.success) {
      return {
        allowed: false,
        reason: "Rate limit exceeded (mediradar:rl); using deterministic engine fallback.",
        mode: "upstash_redis",
      };
    }

    const dayKey = `mediradar:quota:${new Date().toISOString().slice(0, 10)}`;
    const count = await redis.incr(dayKey);
    if (count === 1) {
      await redis.expire(dayKey, 86400);
    }
    if (count > 500) {
      return {
        allowed: false,
        reason: "Daily provider quota reached (mediradar:quota); using engine fallback.",
        mode: "upstash_redis",
      };
    }

    return { allowed: true, mode: "upstash_redis" };
  } catch {
    // Do not fail open on Redis error
    return {
      allowed: false,
      reason: "Quota admission store unavailable; using deterministic engine fallback.",
      mode: "upstash_redis",
    };
  }
}

export async function withLocalInflightSlot<T>(fn: () => Promise<T>): Promise<T> {
  currentLocalInflight += 1;
  try {
    return await fn();
  } finally {
    currentLocalInflight = Math.max(0, currentLocalInflight - 1);
  }
}

export async function readBoundedJsonBody(
  request: Request,
  maxBytes = 64 * 1024
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxBytes) {
    return { ok: false, status: 413, error: `Request body exceeds ${maxBytes} bytes limit.` };
  }

  let text = "";
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            return {
              ok: false,
              status: 413,
              error: `Request body exceeds ${maxBytes} bytes limit.`,
            };
          }
          text += decoder.decode(value, { stream: true });
        }
      }
      text += decoder.decode();
    } catch {
      return { ok: false, status: 400, error: "Failed to read request body." };
    }
  } else {
    text = await request.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return { ok: false, status: 413, error: `Request body exceeds ${maxBytes} bytes limit.` };
    }
  }

  if (!text.trim()) {
    return { ok: false, status: 400, error: "Empty request body." };
  }

  try {
    return { ok: true, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON payload." };
  }
}
