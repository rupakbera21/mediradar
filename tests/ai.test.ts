const mockGenerateContent = jest.fn();

jest.mock("@google/genai", () => ({
  GoogleGenAI: jest.fn().mockImplementation(() => ({
    models: { generateContent: mockGenerateContent },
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
  renderClaimsDeterministically,
  validateGroundedResponse,
  validateTypedClaims,
} from "@/lib/ai/grounding";
import { classifyProviderError, runAiDecisionAssistant } from "@/lib/ai/providers";
import { executeWhitelistedTool, type ToolCallTrace } from "@/lib/ai/tools";
import { transitionTransferProposal } from "@/lib/inventory/workflow";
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

describe("MediRadar AI Tools, Grounding & Fallbacks", () => {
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

  test("claim grounding: accepts exact & rounded values; rejects 500 vs 5, single-digit unsupported, wrong entity, wrong unit, failed tool, and scenario leakage", () => {
    const analysis = runSupplyAnalysis(challengeSpec);
    const stockOut = executeWhitelistedTool(
      "getStock",
      { facilityId: "FAC-A", productId: "MED-X" },
      analysis
    );
    const validTrace: ToolCallTrace[] = [
      {
        toolName: "getStock",
        args: { facilityId: "FAC-A", productId: "MED-X" },
        ok: true,
        summary: stockOut.summary,
        evidenceIds: stockOut.evidenceIds,
        resultData: stockOut.data,
      },
    ];

    // 1. Correct quantity accepted
    expect(
      validateGroundedResponse({
        answer: "Facility A has 5 tablets of Medicine X available.",
        citedFactIds: ["RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: validTrace,
      }).valid
    ).toBe(true);

    // 2. Valid rounding accepted (3.8d -> 4 days)
    expect(
      validateGroundedResponse({
        answer: "Facility A has 4 days of cover for Medicine X.",
        citedFactIds: ["RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: validTrace,
      }).valid
    ).toBe(true);

    // 3. 500 claimed against 5 rejected even with valid evidence ID
    expect(
      validateGroundedResponse({
        answer: "Facility A has 500 tablets of Medicine X available.",
        citedFactIds: ["RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: validTrace,
      }).valid
    ).toBe(false);

    // 4. Single-digit unsupported quantity rejected when no tool/fact supports it
    expect(
      validateGroundedResponse({
        answer: "Facility A has 7 tablets remaining.",
        citedFactIds: [],
        analysis,
        toolTrace: [],
      }).valid
    ).toBe(false);

    // 5. Correct value (100 from FAC-B) attached to wrong facility (FAC-A) rejected
    const cmpOut = executeWhitelistedTool("compareFacilities", { productId: "MED-X" }, analysis);
    const cmpTrace: ToolCallTrace[] = [
      {
        toolName: "compareFacilities",
        args: { productId: "MED-X" },
        ok: true,
        summary: cmpOut.summary,
        evidenceIds: cmpOut.evidenceIds,
        resultData: cmpOut.data,
      },
    ];
    expect(
      validateGroundedResponse({
        answer: "Facility A has 100 tablets of Medicine X.",
        citedFactIds: ["RISK-FAC-A-MED-X", "RISK-FAC-B-MED-X"],
        analysis,
        toolTrace: cmpTrace,
      }).valid
    ).toBe(false);

    // 6. Wrong unit rejected (5 bottles instead of 5 tablets)
    expect(
      validateGroundedResponse({
        answer: "Facility A has 5 bottles of Medicine X.",
        citedFactIds: ["RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: validTrace,
      }).valid
    ).toBe(false);

    // 7. Failed tool support rejected
    const failedTrace: ToolCallTrace[] = [
      {
        toolName: "getStock",
        args: { facilityId: "FAC-FAKE", productId: "MED-X" },
        ok: false,
        summary: "Unknown ID",
        evidenceIds: [],
        resultData: { error: "Unknown" },
      },
    ];
    expect(
      validateGroundedResponse({
        answer: "Facility A has 5 tablets remaining.",
        citedFactIds: [],
        analysis,
        toolTrace: failedTrace,
      }).valid
    ).toBe(false);

    // 8. Scenario-preview factId cannot validate baseline when previewScenario wasn't run
    expect(
      validateGroundedResponse({
        answer: "Facility A has 5 tablets remaining.",
        citedFactIds: ["PREVIEW-RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: validTrace,
      }).valid
    ).toBe(false);

    // 9. Counterexample A: metric mismatch (5 is availableToPromise, reservedUnits is 0)
    expect(
      validateGroundedResponse({
        answer: "Facility A has 5 tablets of Medicine X reserved.",
        citedFactIds: ["RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: validTrace,
      }).valid
    ).toBe(false);

    // 10. Counterexample B: cover days (3.8d -> 4) cannot be claimed as stock tablets
    expect(
      validateGroundedResponse({
        answer: "Facility A has 4 tablets of Medicine X available.",
        citedFactIds: ["RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: validTrace,
      }).valid
    ).toBe(false);

    // 11. Counterexample C: preview-only value cannot be claimed as current baseline inventory
    const prevOut = executeWhitelistedTool("previewScenario", { demandMultiplier: 2 }, analysis);
    const prevTrace: ToolCallTrace[] = [
      ...validTrace,
      {
        toolName: "previewScenario",
        args: { demandMultiplier: 2 },
        ok: true,
        summary: prevOut.summary,
        evidenceIds: prevOut.evidenceIds,
        resultData: prevOut.data,
      },
    ];
    const previewUnmet = (prevOut.data as { previewSummary: { totalExpectedUnmetUnits: number } })
      .previewSummary.totalExpectedUnmetUnits;
    expect(previewUnmet).not.toBe(analysis.summary.totalExpectedUnmetUnits);
    expect(
      validateGroundedResponse({
        answer: `Current baseline inventory has ${previewUnmet} expected unmet units.`,
        citedFactIds: ["PREVIEW-SUMMARY"],
        analysis,
        toolTrace: prevTrace,
      }).valid
    ).toBe(false);

    // 9. Clinical advice & stale revision rejected
    expect(
      validateGroundedResponse({
        answer: "You should prescribe 500mg to the patient.",
        citedFactIds: ["RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: validTrace,
      }).valid
    ).toBe(false);
    expect(
      validateGroundedResponse({
        answer: "At revision 999, Facility A has 5 tablets.",
        citedFactIds: ["RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: validTrace,
      }).valid
    ).toBe(false);
  });

  test("previewScenario preserves current workspace ledger instead of resetting to seed", () => {
    const base = runSupplyAnalysis(challengeSpec);
    const trf = base.transferProposals[0]!;
    const approved = transitionTransferProposal({
      state: base.ledger,
      proposal: trf,
      action: "approve_transfer",
      role: "pharmacist",
      facilities: base.facilities,
      products: base.products,
      routes: base.routes,
    });
    expect(approved.ok).toBe(true);

    const updatedAnalysis = runSupplyAnalysis(challengeSpec, approved.state);
    const prevOut = executeWhitelistedTool(
      "previewScenario",
      { supplierDelayDays: 7 },
      updatedAnalysis
    );
    expect(prevOut.ok).toBe(true);
    // Should preserve revision 2 (approved reservation), not reset to revision 1
    expect(updatedAnalysis.revision).toBe(2);
    expect(prevOut.evidenceIds).toContain("PREVIEW-SUMMARY");

    // C1: effectiveSupplierOrders in previewScenario shows PO-EXT-101 shifted to 2026-12-23 while ledger stays 2026-12-16
    const orders = (
      prevOut.data as {
        effectiveSupplierOrders: Array<{ id: string; expectedArrivalDate: string }>;
      }
    ).effectiveSupplierOrders;
    expect(orders.find((o) => o.id === "PO-EXT-101")?.expectedArrivalDate).toBe("2026-12-23");
    expect(
      updatedAnalysis.ledger.supplierOrders.find((o) => o.id === "PO-EXT-101")?.expectedArrivalDate
    ).toBe("2026-12-16");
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

  test("mocked Gemini provider: valid grounded tool answer succeeds; ungrounded claim falls back to deterministic engine", async () => {
    const analysis = runSupplyAnalysis(challengeSpec);
    const prevKey = process.env.GEMINI_API_KEY;
    const prevGroq = process.env.GROQ_API_KEY;
    process.env.GEMINI_API_KEY = "mock-gemini-key";
    process.env.GROQ_API_KEY = "";

    // 1. Valid grounded response after getStock tool call
    mockGenerateContent.mockReset();
    mockGenerateContent
      .mockResolvedValueOnce({
        functionCalls: [
          { name: "getStock", args: { facilityId: "FAC-A", productId: "MED-X" } },
        ],
        candidates: [
          {
            content: {
              parts: [
                { functionCall: { name: "getStock", args: { facilityId: "FAC-A", productId: "MED-X" } } },
              ],
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: "Facility A has 5 tablets of Medicine X available, with 0 tablets reserved.",
      });

    const okRes = await runAiDecisionAssistant({
      task: "askInventory",
      question: "How much Medicine X is at Facility A?",
      analysis,
      allowPaidProvider: true,
    });
    expect(okRes.providerUsed).toBe("gemini");
    expect(okRes.groundingPassed).toBe(true);
    expect(okRes.toolTrace.map((t) => t.toolName)).toContain("getStock");
    expect(okRes.validatedClaims?.length).toBeGreaterThan(0);

    // 2. Ungrounded claim (5 reserved when reservedUnits is 0) falls back to engine
    mockGenerateContent.mockReset();
    mockGenerateContent
      .mockResolvedValueOnce({
        functionCalls: [
          { name: "getStock", args: { facilityId: "FAC-A", productId: "MED-X" } },
        ],
        candidates: [
          {
            content: {
              parts: [
                { functionCall: { name: "getStock", args: { facilityId: "FAC-A", productId: "MED-X" } } },
              ],
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: "Facility A has 5 tablets of Medicine X reserved.",
      });

    const fallbackRes = await runAiDecisionAssistant({
      task: "askInventory",
      question: "How much Medicine X is reserved at Facility A?",
      analysis,
      allowPaidProvider: true,
    });
    expect(fallbackRes.providerUsed).toBe("engine");
    expect(fallbackRes.groundingPassed).toBe(true);
    expect(fallbackRes.groundingNote).toMatch(/failed grounding/i);

    process.env.GEMINI_API_KEY = prevKey;
    process.env.GROQ_API_KEY = prevGroq;
  });

  test("executes getForecast, getBatches, getProposal tools and validates structured claims", () => {
    const analysis = runSupplyAnalysis(challengeSpec);

    const fcOut = executeWhitelistedTool(
      "getForecast",
      { facilityId: "FAC-A", productId: "MED-X" },
      analysis
    );
    expect(fcOut.ok).toBe(true);

    const batOut = executeWhitelistedTool(
      "getBatches",
      { facilityId: "FAC-B", productId: "MED-X" },
      analysis
    );
    expect(batOut.ok).toBe(true);

    const trf = analysis.transferProposals[0]!;
    const propOut = executeWhitelistedTool("getProposal", { proposalId: trf.id }, analysis);
    expect(propOut.ok).toBe(true);

    const missingProp = executeWhitelistedTool(
      "getProposal",
      { proposalId: "TRF-NONEXISTENT" },
      analysis
    );
    expect(missingProp.ok).toBe(false);

    const trace: ToolCallTrace[] = [
      {
        toolName: "getProposal",
        args: { proposalId: trf.id },
        ok: true,
        summary: propOut.summary,
        evidenceIds: propOut.evidenceIds,
        resultData: propOut.data,
      },
    ];
    const claims = [
      {
        context: "baseline" as const,
        facilityId: trf.recipientFacilityId,
        productId: trf.productId,
        metric: "transfer_quantity" as const,
        value: trf.quantity,
        unit: "tablets",
        revision: analysis.revision,
        evidenceId: `PROP-${trf.id}`,
      },
    ];
    expect(validateTypedClaims(claims, analysis, trace).valid).toBe(true);
    expect(renderClaimsDeterministically(claims, analysis)).toContain(`${trf.quantity} tablets`);
  });

  test("Gemini failure falls back to mocked Groq provider cleanly", async () => {
    const analysis = runSupplyAnalysis(challengeSpec);
    const prevKey = process.env.GEMINI_API_KEY;
    const prevGroq = process.env.GROQ_API_KEY;
    const prevFetch = global.fetch;

    process.env.GEMINI_API_KEY = "mock-gemini";
    process.env.GROQ_API_KEY = "mock-groq";

    mockGenerateContent.mockRejectedValueOnce(new Error("429 rate limit exceeded"));
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "tc-1",
                    function: {
                      name: "getStock",
                      arguments: JSON.stringify({ facilityId: "FAC-A", productId: "MED-X" }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                role: "assistant",
                content: "Facility A has 5 tablets of Medicine X available.",
              },
            },
          ],
        }),
      }) as unknown as typeof fetch;

    const res = await runAiDecisionAssistant({
      task: "askInventory",
      question: "How much Medicine X is at Facility A?",
      analysis,
      allowPaidProvider: true,
    });
    expect(res.providerUsed).toBe("groq");
    expect(res.groundingPassed).toBe(true);

    global.fetch = prevFetch;
    process.env.GEMINI_API_KEY = prevKey;
    process.env.GROQ_API_KEY = prevGroq;
  });
});
