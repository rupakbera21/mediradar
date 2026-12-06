jest.mock("@google/genai", () => ({
  GoogleGenAI: jest.fn().mockImplementation(() => ({
    models: { generateContent: jest.fn() },
  })),
  Type: { OBJECT: "OBJECT", STRING: "STRING", INTEGER: "INTEGER", NUMBER: "NUMBER" },
}));

jest.mock("@upstash/redis", () => ({
  Redis: jest.fn(),
}));

jest.mock("@upstash/ratelimit", () => ({
  Ratelimit: Object.assign(jest.fn(), {
    slidingWindow: jest.fn(),
  }),
}));

import {
  buildEngineExplanation,
  validateGroundedResponse,
} from "@/lib/ai/grounding";
import { classifyProviderError, runAiDecisionAssistant } from "@/lib/ai/providers";
import { executeWhitelistedTool } from "@/lib/ai/tools";
import { runSupplyAnalysis } from "@/lib/planning/engine";
import type { ScenarioSpec } from "@/types/domain";

const challengeSpec: ScenarioSpec = {
  scenarioId: "challenge_example",
  asOfDate: "2026-12-06",
  demandMultiplier: 1,
  supplierDelayDays: 0,
  targetFacilityIds: [],
  targetProductIds: [],
  closedRouteIds: [],
  coldChainExcursionBatchIds: [],
  horizonDays: 30,
  simulationPaths: 80,
  budgetLimitPaise: 25000000,
  seed: 202604,
};

describe("MediRadar AI Tools, Grounding & Fallbacks (Phase 4)", () => {
  test("executes whitelisted tools and rejects invalid tool names or IDs", () => {
    const analysis = runSupplyAnalysis(challengeSpec);

    const stock = executeWhitelistedTool(
      "getStock",
      { facilityId: "FAC-A", productId: "MED-X" },
      analysis
    );
    expect(stock.ok).toBe(true);
    expect((stock.data as { availableToPromise: number }).availableToPromise).toBe(5);

    const badTool = executeWhitelistedTool("approveTransfer", {}, analysis);
    expect(badTool.ok).toBe(false);

    const badId = executeWhitelistedTool(
      "getStock",
      { facilityId: "FAC-FAKE", productId: "MED-X" },
      analysis
    );
    expect(badId.ok).toBe(false);
  });

  test("grounding validator rejects clinical advice, bad factIds, and stale revisions", () => {
    const analysis = runSupplyAnalysis(challengeSpec);

    const clinical = validateGroundedResponse({
      answer: "You should prescribe 500mg to the patient.",
      citedFactIds: ["RISK-FAC-A-MED-X"],
      analysis,
      toolTrace: [],
    });
    expect(clinical.valid).toBe(false);

    const badFact = validateGroundedResponse({
      answer: "Facility A has 5 tablets remaining.",
      citedFactIds: ["FACT-DOES-NOT-EXIST"],
      analysis,
      toolTrace: [],
    });
    expect(badFact.valid).toBe(false);

    const staleRev = validateGroundedResponse({
      answer: "At revision 999, stock is 5 tablets.",
      citedFactIds: ["RISK-FAC-A-MED-X"],
      analysis,
      toolTrace: [],
    });
    expect(staleRev.valid).toBe(false);
  });

  test("engine fallback produces grounded answer with tool trace and scenario preview", async () => {
    const analysis = runSupplyAnalysis(challengeSpec);

    const res = await runAiDecisionAssistant({
      task: "parseScenario",
      question: "What if the supplier is 7 days late?",
      analysis,
      allowPaidProvider: false,
      admissionNote: "Test engine-only mode",
    });

    expect(res.providerUsed).toBe("engine");
    expect(res.groundingPassed).toBe(true);
    expect(res.toolTrace.length).toBeGreaterThan(0);
    expect(res.parsedScenarioPatch?.supplierDelayDays).toBe(7);

    const clinical = buildEngineExplanation({
      task: "askInventory",
      question: "What dosage should I prescribe to a patient?",
      analysis,
    });
    expect(clinical.answer).toMatch(/cannot provide patient treatment/i);
  });

  test("classifies provider errors accurately", () => {
    expect(classifyProviderError(new Error("401 Unauthorized")).permanent).toBe(true);
    expect(classifyProviderError(new Error("404 model not found")).category).toBe(
      "unsupported_model"
    );
    expect(classifyProviderError(new Error("429 rate limit exceeded")).permanent).toBe(false);
    expect(classifyProviderError(new Error("Request timeout")).category).toBe("timeout");
  });
});
