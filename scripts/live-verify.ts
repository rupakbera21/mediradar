import { Redis } from "@upstash/redis";
import { runAiDecisionAssistant } from "../src/lib/ai/providers";
import { runSupplyAnalysis } from "../src/lib/planning/engine";
import { admitPaidProviderCall } from "../src/lib/server/admission";
import type { ScenarioSpec } from "../src/types/domain";

// Load .env.local using Node's built-in loader without printing any values
if (typeof process.loadEnvFile === "function") {
  process.loadEnvFile(".env.local");
}

const CHALLENGE_SPEC: ScenarioSpec = {
  scenarioId: "challenge_example",
  asOfDate: "2026-12-06",
  demandMultiplier: 1,
  supplierDelayDays: 0,
  targetFacilityIds: [],
  targetProductIds: [],
  closedRouteIds: [],
  coldChainExcursionBatchIds: [],
  horizonDays: 30,
  simulationPaths: 100,
  budgetLimitPaise: 25000000,
  seed: 202604,
};

async function main() {
  const analysis = runSupplyAnalysis(CHALLENGE_SPEC);

  // 1. Redis connectivity & admission check (mediradar: namespace only)
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) {
    throw new Error("Redis env vars not loaded");
  }
  const redis = new Redis({ url, token });
  const ping = await redis.ping();
  console.log("1. Redis PING:", ping);

  const admitOk = await admitPaidProviderCall("live-smoke-client");
  console.log("2. Redis Admission (valid request):", admitOk);

  // 2. Test Gemini independently (mask Groq in-memory)
  const savedGroq = process.env.GROQ_API_KEY;
  const savedGemini = process.env.GEMINI_API_KEY;
  process.env.GROQ_API_KEY = "";

  const geminiRes = await runAiDecisionAssistant({
    task: "askInventory",
    question: "Which facilities may run out of Medicine X before their next delivery?",
    analysis,
    allowPaidProvider: true,
  });
  console.log("3. Gemini independent check:", {
    providerUsed: geminiRes.providerUsed,
    modelUsed: geminiRes.modelUsed,
    latencyMs: geminiRes.latencyMs,
    groundingPassed: geminiRes.groundingPassed,
    toolsCalled: geminiRes.toolTrace.map((t) => t.toolName),
    evidenceCount: geminiRes.evidenceIds.length,
    answerPreview: geminiRes.answer.slice(0, 180),
  });

  // 3. Test Groq independently (mask Gemini in-memory)
  process.env.GEMINI_API_KEY = "";
  process.env.GROQ_API_KEY = savedGroq;

  const groqRes = await runAiDecisionAssistant({
    task: "askInventory",
    question: "Why is Facility A at risk for Medicine X?",
    analysis,
    allowPaidProvider: true,
  });
  console.log("4. Groq independent check:", {
    providerUsed: groqRes.providerUsed,
    modelUsed: groqRes.modelUsed,
    latencyMs: groqRes.latencyMs,
    groundingPassed: groqRes.groundingPassed,
    toolsCalled: groqRes.toolTrace.map((t) => t.toolName),
    evidenceCount: groqRes.evidenceIds.length,
    answerPreview: groqRes.answer.slice(0, 180),
  });

  // 4. Controlled failure injection: invalid Gemini key -> Groq fallback
  process.env.GEMINI_API_KEY = "invalid-test-key";
  process.env.GROQ_API_KEY = savedGroq;
  const fallbackToGroq = await runAiDecisionAssistant({
    task: "askInventory",
    question: "What is the stock of Medicine X at Facility B?",
    analysis,
    allowPaidProvider: true,
  });
  console.log("5. Injected Gemini failure -> Groq fallback:", {
    providerUsed: fallbackToGroq.providerUsed,
    modelUsed: fallbackToGroq.modelUsed,
    toolsCalled: fallbackToGroq.toolTrace.map((t) => t.toolName),
  });

  // 5. Controlled failure injection: both invalid -> Engine fallback
  process.env.GEMINI_API_KEY = "invalid-test-key";
  process.env.GROQ_API_KEY = "invalid-test-key";
  const fallbackToEngine = await runAiDecisionAssistant({
    task: "askInventory",
    question: "What is the stock of Medicine X at Facility B?",
    analysis,
    allowPaidProvider: true,
  });
  console.log("6. Injected both-provider failure -> Engine fallback:", {
    providerUsed: fallbackToEngine.providerUsed,
    modelUsed: fallbackToEngine.modelUsed,
    groundingNote: fallbackToEngine.groundingNote,
  });

  // Restore env in memory
  process.env.GEMINI_API_KEY = savedGemini;
  process.env.GROQ_API_KEY = savedGroq;
}

main().catch((err) => {
  console.error("Live verify error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
