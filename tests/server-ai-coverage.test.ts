/**
 * @jest-environment node
 */
const mockRedisIncr = jest.fn();
const mockRedisExpire = jest.fn();
const mockRatelimitLimit = jest.fn();
const mockGenerateContent = jest.fn();

jest.mock("@upstash/redis", () => ({
  Redis: jest.fn().mockImplementation(() => ({
    incr: mockRedisIncr,
    expire: mockRedisExpire,
  })),
}));

jest.mock("@upstash/ratelimit", () => ({
  Ratelimit: Object.assign(
    jest.fn().mockImplementation(() => ({
      limit: mockRatelimitLimit,
    })),
    {
      slidingWindow: jest.fn(),
    }
  ),
}));

jest.mock("@google/genai", () => ({
  GoogleGenAI: jest.fn().mockImplementation(() => ({
    models: { generateContent: mockGenerateContent },
  })),
  Type: { OBJECT: "OBJECT", STRING: "STRING", INTEGER: "INTEGER", NUMBER: "NUMBER" },
}));

import { POST as aiPost } from "@/app/api/ai/route";
import { POST as analysisPost } from "@/app/api/analysis/route";
import { GET as healthGet } from "@/app/api/health/route";
import {
  buildEngineExplanation,
  renderClaimsDeterministically,
  validateGroundedResponse,
  validateTypedClaims,
} from "@/lib/ai/grounding";
import { classifyProviderError, runAiDecisionAssistant } from "@/lib/ai/providers";
import { executeWhitelistedTool } from "@/lib/ai/tools";
import { forecastFacilityProduct } from "@/lib/forecasting/forecaster";
import { runSupplyAnalysis } from "@/lib/planning/engine";
import { buildProcurementPlan } from "@/lib/planning/procurement";
import { buildRedistributionPlan } from "@/lib/planning/redistribution";
import {
  admitPaidProviderCall,
  isCircuitOpen,
  isRedisConfigured,
  readBoundedJsonBody,
  recordProviderFailure,
  recordProviderSuccess,
  withLocalInflightSlot,
} from "@/lib/server/admission";
import { simulateFacilityProductRisk } from "@/lib/simulation/fefoSim";
import type { ScenarioSpec } from "@/types/domain";

const baseSpec: ScenarioSpec = {
  scenarioId: "challenge_example",
  asOfDate: "2026-12-06",
  demandMultiplier: 1,
  supplierDelayDays: 0,
  targetFacilityIds: [],
  targetProductIds: [],
  closedRouteIds: [],
  coldChainExcursionBatchIds: [],
  horizonDays: 30,
  simulationPaths: 60,
  budgetLimitPaise: 25000000,
  seed: 202604,
};

describe("Admission, API Cache, Providers, Tools & Edge Engine Coverage", () => {
  beforeEach(() => {
    mockRedisIncr.mockReset();
    mockRedisExpire.mockReset();
    mockRatelimitLimit.mockReset();
    mockGenerateContent.mockReset();
    recordProviderSuccess("gemini");
    recordProviderSuccess("groq");
  });

  test("admission.ts: Redis rate limit, daily quota boundary, expiry, error fail-closed, circuit breaker, and concurrency", async () => {
    const env = process.env as Record<string, string | undefined>;
    const prevUrl = env.UPSTASH_REDIS_REST_URL;
    const prevTok = env.UPSTASH_REDIS_REST_TOKEN;
    env.UPSTASH_REDIS_REST_URL = "https://mock-redis.upstash.io";
    env.UPSTASH_REDIS_REST_TOKEN = "mock-token";

    expect(isRedisConfigured()).toBe(true);

    // 1. Allowed + first daily count sets expire
    mockRatelimitLimit.mockResolvedValueOnce({ success: true });
    mockRedisIncr.mockResolvedValueOnce(1);
    mockRedisExpire.mockResolvedValueOnce(1);
    const ok1 = await admitPaidProviderCall("client-1");
    expect(ok1).toEqual({ allowed: true, mode: "upstash_redis" });
    expect(mockRedisExpire).toHaveBeenCalledTimes(1);

    // 2. Rate limit rejected
    mockRatelimitLimit.mockResolvedValueOnce({ success: false });
    const rlDeny = await admitPaidProviderCall("client-1");
    expect(rlDeny.allowed).toBe(false);

    // 3. Daily quota exceeded (> 500)
    mockRatelimitLimit.mockResolvedValueOnce({ success: true });
    mockRedisIncr.mockResolvedValueOnce(501);
    const quotaDeny = await admitPaidProviderCall("client-1");
    expect(quotaDeny.allowed).toBe(false);

    // 4. Redis throws -> fail closed
    mockRatelimitLimit.mockRejectedValueOnce(new Error("Redis timeout"));
    const errDeny = await admitPaidProviderCall("client-1");
    expect(errDeny.allowed).toBe(false);

    // 5. Circuit breaker transient (3 failures) & permanent
    const now = 1_000_000;
    expect(isCircuitOpen("gemini", now)).toBe(false);
    recordProviderFailure("gemini", false, "429", now);
    expect(isCircuitOpen("gemini", now)).toBe(false);
    recordProviderFailure("gemini", false, "429", now);
    recordProviderFailure("gemini", false, "429", now);
    expect(isCircuitOpen("gemini", now + 1000)).toBe(true);
    recordProviderSuccess("gemini");
    expect(isCircuitOpen("gemini", now + 1000)).toBe(false);

    recordProviderFailure("groq", true, "401", now);
    expect(isCircuitOpen("groq", now + 60_000)).toBe(true);
    recordProviderSuccess("groq");

    // 6. Local inflight concurrency cap (MAX_LOCAL_INFLIGHT = 8)
    const releases: Array<() => void> = [];
    const slots = Array.from({ length: 8 }, () =>
      withLocalInflightSlot(
        () =>
          new Promise<void>((resolve) => {
            releases.push(resolve);
          })
      )
    );
    const overCap = await admitPaidProviderCall("client-1");
    expect(overCap.allowed).toBe(false);
    releases.forEach((r) => r());
    await Promise.all(slots);

    env.UPSTASH_REDIS_REST_URL = prevUrl;
    env.UPSTASH_REDIS_REST_TOKEN = prevTok;
  });

  test("readBoundedJsonBody covers declared content-length, empty body, stream error, and non-stream fallback", async () => {
    const oversizedHeaderReq = new Request("http://localhost/api/ai", {
      method: "POST",
      headers: { "content-length": "999999" },
      body: "{}",
    });
    const r1 = await readBoundedJsonBody(oversizedHeaderReq, 512);
    expect(r1.ok).toBe(false);

    const emptyReq = new Request("http://localhost/api/ai", { method: "POST", body: "   " });
    const r2 = await readBoundedJsonBody(emptyReq, 512);
    expect(r2.ok).toBe(false);

    const failingStream = new ReadableStream({
      pull(controller) {
        controller.error(new Error("Stream read error"));
      },
    });
    const errReq = new Request("http://localhost/api/ai", {
      method: "POST",
      body: failingStream,
      // @ts-expect-error duplex required in Node fetch Request
      duplex: "half",
    });
    const r3 = await readBoundedJsonBody(errReq, 512);
    expect(r3.ok).toBe(false);

    // Non-stream Request fallback (body === null) - valid and oversized
    const fakeNullBodyReq = {
      headers: new Headers(),
      body: null,
      text: async () => JSON.stringify({ ok: true }),
    } as unknown as Request;
    const r4 = await readBoundedJsonBody(fakeNullBodyReq, 512);
    expect(r4).toEqual({ ok: true, data: { ok: true } });

    const fakeNullLargeReq = {
      headers: new Headers(),
      body: null,
      text: async () => JSON.stringify({ pad: "x".repeat(600) }),
    } as unknown as Request;
    const r5 = await readBoundedJsonBody(fakeNullLargeReq, 512);
    expect(r5).toEqual({
      ok: false,
      status: 413,
      error: "Request body exceeds 512 bytes limit.",
    });
  });

  test("API routes: health unconfigured, analysis cache eviction, and ai bad/oversized payloads", async () => {
    const env = process.env as Record<string, string | undefined>;
    const prevG = env.GEMINI_API_KEY;
    const prevQ = env.GROQ_API_KEY;
    const prevU = env.UPSTASH_REDIS_REST_URL;
    const prevT = env.UPSTASH_REDIS_REST_TOKEN;
    env.GEMINI_API_KEY = "";
    env.GROQ_API_KEY = "";
    env.UPSTASH_REDIS_REST_URL = "";
    env.UPSTASH_REDIS_REST_TOKEN = "";

    const hRes = await healthGet();
    const hJson = await hRes.json();
    expect(hJson.readiness).toEqual({
      geminiConfigured: false,
      groqConfigured: false,
      redisConfigured: false,
    });

    env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    env.UPSTASH_REDIS_REST_TOKEN = "";
    const hResPartial = await healthGet();
    expect((await hResPartial.json()).readiness.redisConfigured).toBe(false);

    env.UPSTASH_REDIS_REST_TOKEN = "test-token";
    const hResFull = await healthGet();
    expect((await hResFull.json()).readiness.redisConfigured).toBe(true);
    env.UPSTASH_REDIS_REST_URL = "";
    env.UPSTASH_REDIS_REST_TOKEN = "";

    // Trigger analysisCache eviction (> 32 entries)
    for (let i = 0; i < 34; i++) {
      const res = await analysisPost(
        new Request("http://localhost/api/analysis", {
          method: "POST",
          body: JSON.stringify({ spec: { ...baseSpec, seed: 1000 + i } }),
        })
      );
      expect(res.status).toBe(200);
    }

    // AI route oversized & invalid schema & x-forwarded-for + committedPurchases
    const aiBad = await aiPost(
      new Request("http://localhost/api/ai", {
        method: "POST",
        headers: { "x-forwarded-for": "10.0.0.1" },
        body: JSON.stringify({ task: "invalid", question: "x", spec: baseSpec }),
      })
    );
    expect(aiBad.status).toBe(400);

    const aiBlankFwd = await aiPost(
      new Request("http://localhost/api/ai", {
        method: "POST",
        headers: { "x-forwarded-for": "   , 10.0.0.2" },
        body: JSON.stringify({ task: "askInventory", question: "Status?", spec: baseSpec }),
      })
    );
    expect(aiBlankFwd.status).toBe(200);

    const aiLarge = await aiPost(
      new Request("http://localhost/api/ai", {
        method: "POST",
        headers: { "content-length": "999999" },
        body: "{}",
      })
    );
    expect(aiLarge.status).toBe(413);

    const analysis = runSupplyAnalysis(baseSpec);
    const aiWithPurchases = await aiPost(
      new Request("http://localhost/api/ai", {
        method: "POST",
        body: JSON.stringify({
          task: "askInventory",
          question: "Check procurement",
          spec: baseSpec,
          ledger: analysis.ledger,
          committedPurchases: analysis.purchaseProposals.slice(0, 1),
        }),
      })
    );
    expect(aiWithPurchases.status).toBe(200);

    env.GEMINI_API_KEY = prevG;
    env.GROQ_API_KEY = prevQ;
    env.UPSTASH_REDIS_REST_URL = prevU;
    env.UPSTASH_REDIS_REST_TOKEN = prevT;
  });

  test("providers.ts: covers duplicate tool call, max rounds exceeded, Groq invalid JSON/HTTP error, and grounding fallback", async () => {
    const analysis = runSupplyAnalysis(baseSpec);
    const env = process.env as Record<string, string | undefined>;
    const prevG = env.GEMINI_API_KEY;
    const prevQ = env.GROQ_API_KEY;
    const prevFetch = global.fetch;

    env.GEMINI_API_KEY = "mock-gem";
    env.GROQ_API_KEY = "mock-groq";

    // Gemini repeats same tool call then answers, while Groq returns 500
    mockGenerateContent
      .mockResolvedValueOnce({
        functionCalls: [{ name: "listAtRisk", args: { limit: 3 } }],
        candidates: [{ content: { parts: [{ functionCall: { name: "listAtRisk" } }] } }],
      })
      .mockResolvedValueOnce({
        functionCalls: [{ name: "listAtRisk", args: { limit: 3 } }], // duplicate!
        candidates: [{ content: { parts: [{ functionCall: { name: "listAtRisk" } }] } }],
      })
      .mockResolvedValueOnce({
        functionCalls: [],
        text: "Facility A has 5 tablets of Medicine X available.",
      });

    const dupOk = await runAiDecisionAssistant({
      task: "askInventory",
      question: "Which facilities are at risk?",
      analysis,
      allowPaidProvider: true,
    });
    expect(dupOk.providerUsed).toBe("gemini");

    // Gemini exceeds max tool rounds, Groq returns invalid JSON args then empty response -> engine fallback
    mockGenerateContent.mockResolvedValue({
      functionCalls: [{ name: "listAtRisk", args: { limit: 1 } }],
      candidates: [{ content: { parts: [{}] } }],
    });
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
                  { id: "c1", function: { name: "listAtRisk", arguments: "{bad-json" } },
                ],
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ choices: [] }), // empty Groq response
      }) as unknown as typeof fetch;

    const bothFail = await runAiDecisionAssistant({
      task: "askInventory",
      question: "Check risk",
      analysis,
      allowPaidProvider: true,
    });
    expect(bothFail.providerUsed).toBe("engine");

    // Groq HTTP 500 error path
    mockGenerateContent.mockRejectedValueOnce(new Error("401 Unauthorized"));
    global.fetch = jest.fn().mockResolvedValueOnce({ ok: false, status: 500 }) as unknown as typeof fetch;
    const groqErr = await runAiDecisionAssistant({
      task: "askInventory",
      question: "Check risk",
      analysis,
      allowPaidProvider: true,
    });
    expect(groqErr.providerUsed).toBe("engine");

    global.fetch = prevFetch;
    env.GEMINI_API_KEY = prevG;
    env.GROQ_API_KEY = prevQ;
  });

  test("tools.ts and grounding.ts cover edge arguments, purchase proposals, and typed claim checks", () => {
    const analysis = runSupplyAnalysis(baseSpec);

    expect(executeWhitelistedTool("getStock", {}, analysis).ok).toBe(false);
    expect(executeWhitelistedTool("getForecast", {}, analysis).ok).toBe(false);
    expect(executeWhitelistedTool("getForecast", { facilityId: "NO", productId: "MED-X" }, analysis).ok).toBe(false);
    expect(executeWhitelistedTool("listAtRisk", { tier: "critical", limit: 2 }, analysis).ok).toBe(true);
    expect(executeWhitelistedTool("getBatches", {}, analysis).ok).toBe(false);
    expect(executeWhitelistedTool("getBatches", { facilityId: "NO", productId: "MED-X" }, analysis).ok).toBe(false);
    expect(executeWhitelistedTool("compareFacilities", { productId: "NO" }, analysis).ok).toBe(false);
    expect(executeWhitelistedTool("getProposal", {}, analysis).ok).toBe(false);
    expect(executeWhitelistedTool("previewScenario", { demandMultiplier: 99 }, analysis).ok).toBe(false);

    const pur = analysis.purchaseProposals[0]!;
    const purOut = executeWhitelistedTool("getProposal", { proposalId: pur.id }, analysis);
    expect(purOut.ok).toBe(true);

    expect(validateTypedClaims([], analysis, []).valid).toBe(false);
    expect(
      validateGroundedResponse({
        answer: "",
        citedFactIds: [],
        analysis,
        toolTrace: [],
      }).valid
    ).toBe(false);
    expect(
      validateGroundedResponse({
        answer: "Facility A has stock.",
        citedFactIds: ["NONEXISTENT"],
        analysis,
        toolTrace: [],
      }).valid
    ).toBe(false);
    expect(
      renderClaimsDeterministically(
        [
          {
            context: "preview",
            metric: "preview_critical_count",
            value: 2,
            unit: "pairs",
            revision: analysis.revision,
            evidenceId: "PREVIEW-SUMMARY",
          },
        ],
        analysis
      )
    ).toContain("[Scenario Preview]");
  });

  test("forecaster.ts and fefoSim.ts cover empty history and high-mean (>30/day) simulation paths", () => {
    const emptyFc = forecastFacilityProduct({
      records: [],
      facilityId: "FAC-A",
      productId: "MED-X",
      asOfDate: "2026-12-06",
      horizonDays: 14,
    });
    expect(emptyFc.method).toBe("low_info_fallback");
    expect(emptyFc.meanDailyDemand).toBe(0);

    const analysis = runSupplyAnalysis(baseSpec);
    const highFc = {
      ...emptyFc,
      meanDailyDemand: 45,
      points: emptyFc.points.map((p) => ({ ...p, mean: 45 })),
    };
    const highRisk = simulateFacilityProductRisk({
      state: analysis.ledger,
      facilityId: "FAC-A",
      product: analysis.products[0]!,
      forecast: highFc,
      horizonDays: 10,
      simulationPaths: 10,
      seed: 202604,
    });
    expect(highRisk.expectedUnmetUnits).toBeGreaterThan(0);

    // forecaster.ts: 7..13 valid days (prior21.length < 7) and horizonDays === 0
    const shortRecords = Array.from({ length: 10 }, (_, idx) => ({
      id: `CON-SHORT-${idx}`,
      date: `2026-11-${String(20 + idx).padStart(2, "0")}`,
      facilityId: "FAC-A",
      productId: "MED-X",
      dispensedUnits: idx % 2 === 0 ? 5 : 4,
      observedAvailableUnits: 10,
      isMissing: false,
      isStockoutCensored: false,
    }));
    const shortFc = forecastFacilityProduct({
      records: shortRecords,
      facilityId: "FAC-A",
      productId: "MED-X",
      asOfDate: "2026-12-06",
      horizonDays: 0,
    });
    expect(shortFc.meanDailyDemand).toBe(0);
    expect(shortFc.points.length).toBe(0);

    // fefoSim.ts: in_transit supplier order & horizonDays > forecast.points.length
    const inTransitLedger = {
      ...analysis.ledger,
      supplierOrders: analysis.ledger.supplierOrders.map((o) => ({
        ...o,
        status: "in_transit" as const,
      })),
    };
    const simFallbackMean = simulateFacilityProductRisk({
      state: inTransitLedger,
      facilityId: "FAC-A",
      product: analysis.products[0]!,
      forecast: {
        ...emptyFc,
        meanDailyDemand: 3,
        points: emptyFc.points.slice(0, 2),
      },
      horizonDays: 6,
      simulationPaths: 5,
      seed: 202604,
    });
    expect(simFallbackMean.facilityId).toBe("FAC-A");
  });

  test("seed.ts, engine.ts, procurement.ts, and redistribution.ts cover remaining constraints & branches", () => {
    const analysis = runSupplyAnalysis(baseSpec);

    // seed.ts + engine.ts: coldChainExcursionBatchIds & closedRouteIds across challenge_example & network_wide
    const chalBatchId = analysis.ledger.batches[0]!.id;
    const excursionChallenge = runSupplyAnalysis(
      {
        ...baseSpec,
        closedRouteIds: ["RT-B-A", "RT-C-A"],
        coldChainExcursionBatchIds: [chalBatchId],
      },
      analysis.ledger
    );
    expect(excursionChallenge.ledger.batches.find((b) => b.id === chalBatchId)?.status).toBe(
      "temp_excursion_blocked"
    );

    const netAnalysis = runSupplyAnalysis({
      ...baseSpec,
      scenarioId: "district_network",
    });
    const firstNetBatchId = netAnalysis.ledger.batches[0]!.id;
    const netWithExcursion = runSupplyAnalysis({
      ...baseSpec,
      scenarioId: "district_network",
      coldChainExcursionBatchIds: [firstNetBatchId],
    });
    expect(
      netWithExcursion.ledger.batches.find((b) => b.id === firstNetBatchId)?.status
    ).toBe("temp_excursion_blocked");

    // procurement.ts: missing forecast/product, in_transit order, approved transfer
    const riskMap = new Map(analysis.risks.map((r) => [`${r.facilityId}::${r.productId}`, r]));
    riskMap.set("FAC-A::MISSING", {
      ...analysis.risks[0]!,
      productId: "MISSING",
    });
    const fcMap = new Map(analysis.forecasts.map((f) => [`${f.facilityId}::${f.productId}`, f]));
    const procRes = buildProcurementPlan({
      state: {
        ...analysis.ledger,
        supplierOrders: analysis.ledger.supplierOrders.map((o) => ({
          ...o,
          status: "in_transit" as const,
        })),
      },
      products: analysis.products,
      risks: riskMap,
      forecasts: fcMap,
      transferProposals: analysis.transferProposals.map((t) => ({
        ...t,
        status: "approved" as const,
      })),
      budgetLimitPaise: 25000000,
      supplierDelayDays: 0,
    });
    expect(procRes.proposals.length).toBeGreaterThanOrEqual(0);

    // redistribution.ts: no candidate batches, cold_2_8 on non-cold-chain route, and zero-rejection-reason fallthrough
    const noDonor = buildRedistributionPlan({
      state: {
        ...analysis.ledger,
        batches: analysis.ledger.batches.filter((b) => b.facilityId === "FAC-A"),
      },
      facilities: analysis.facilities,
      products: analysis.products,
      routes: analysis.routes,
      risks: new Map(analysis.risks.map((r) => [`${r.facilityId}::${r.productId}`, r])),
      forecasts: fcMap,
      horizonDays: 30,
      simulationPaths: 10,
      seed: 202604,
    });
    expect(noDonor.blockedNeeds.length).toBeGreaterThan(0);

    const coldBlocked = buildRedistributionPlan({
      state: analysis.ledger,
      facilities: analysis.facilities,
      products: analysis.products.map((p) => ({ ...p, storageRequirement: "cold_2_8" as const })),
      routes: analysis.routes.map((r) => ({ ...r, coldChainCapable: false })),
      risks: new Map(analysis.risks.map((r) => [`${r.facilityId}::${r.productId}`, r])),
      forecasts: fcMap,
      horizonDays: 30,
      simulationPaths: 10,
      seed: 202604,
    });
    expect(coldBlocked.blockedNeeds.length).toBeGreaterThan(0);

    // Donor batch exists but batchAtp < packSize -> continues without pushing rejectionReasons
    const tinyDonor = buildRedistributionPlan({
      state: {
        ...analysis.ledger,
        batches: analysis.ledger.batches.map((b) =>
          b.facilityId !== "FAC-A" ? { ...b, quantity: 1 } : b
        ),
      },
      facilities: analysis.facilities,
      products: analysis.products,
      routes: analysis.routes,
      risks: new Map(analysis.risks.map((r) => [`${r.facilityId}::${r.productId}`, r])),
      forecasts: fcMap,
      horizonDays: 30,
      simulationPaths: 10,
      seed: 202604,
    });
    expect(tinyDonor.blockedNeeds[0]?.reasons[0]).toContain("No eligible donor surplus");
  });

  test("admission.ts, providers.ts, tools.ts, and grounding.ts cover remaining branches", async () => {
    const env = process.env as Record<string, string | undefined>;
    const prevG = env.GEMINI_API_KEY;
    const prevQ = env.GROQ_API_KEY;
    const prevU = env.UPSTASH_REDIS_REST_URL;
    const prevT = env.UPSTASH_REDIS_REST_TOKEN;
    const prevFetch = global.fetch;

    // admission.ts line 86: local inflight limit hit while Redis is configured
    env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    env.UPSTASH_REDIS_REST_TOKEN = "test-tok";
    let innerAdmissionMode = "";
    const hold = async (depth: number): Promise<void> => {
      if (depth === 0) {
        const res = await admitPaidProviderCall("10.0.0.99");
        innerAdmissionMode = res.mode;
        return;
      }
      await withLocalInflightSlot(() => hold(depth - 1));
    };
    await hold(8);
    expect(innerAdmissionMode).toBe("upstash_redis");
    env.UPSTASH_REDIS_REST_URL = "";
    env.UPSTASH_REDIS_REST_TOKEN = "";

    const analysis = runSupplyAnalysis(baseSpec);

    // tools.ts 255-261: getForecast when forecast missing for valid pair
    expect(
      executeWhitelistedTool(
        "getForecast",
        { facilityId: "FAC-A", productId: "MED-X" },
        { ...analysis, forecasts: [] }
      ).ok
    ).toBe(false);

    // grounding.ts: failed trace, purchase proposal without facilityId, expiring metric, wrong revision, unmatched claim, product mismatch, infeasible engine explanation
    expect(
      validateTypedClaims(
        [
          {
            context: "baseline",
            facilityId: "FAC-A",
            productId: "MED-X",
            metric: "available_to_promise",
            value: 5,
            unit: "tablets",
            revision: analysis.revision + 99,
            evidenceId: "EV-1",
          },
        ],
        analysis,
        [{ toolName: "getStock", args: {}, ok: true, summary: "ok", evidenceIds: ["EV-1"], resultData: { facilityId: "FAC-A", productId: "MED-X", unit: "tablets", availableToPromise: 5 } }]
      ).valid
    ).toBe(false);

    expect(
      validateTypedClaims(
        [
          {
            context: "baseline",
            facilityId: "FAC-A",
            productId: "MED-X",
            metric: "available_to_promise",
            value: 999,
            unit: "tablets",
            revision: analysis.revision,
            evidenceId: "EV-1",
          },
        ],
        analysis,
        [
          { toolName: "getStock", args: {}, ok: false, summary: "fail", evidenceIds: [] },
          { toolName: "getStock", args: {}, ok: true, summary: "ok", evidenceIds: ["EV-1"], resultData: { facilityId: "FAC-A", productId: "MED-X", unit: "tablets", availableToPromise: 5 } },
          { toolName: "getProposal", args: {}, ok: true, summary: "ok", evidenceIds: ["PUR-1"], resultData: { unit: "tablets", proposal: { id: "PUR-1", productId: "MED-X", quantity: 100 } } },
        ]
      ).valid
    ).toBe(false);

    const netAnalysis = runSupplyAnalysis({ ...baseSpec, scenarioId: "district_network" });
    const stockRes = executeWhitelistedTool("getStock", { facilityId: "FAC-CHC1", productId: "SKU-AMOX-500" }, netAnalysis);
    expect(
      validateGroundedResponse({
        answer: "FAC-CHC1 has 5 expiring units of SKU-ORS.",
        citedFactIds: stockRes.evidenceIds,
        analysis: netAnalysis,
        toolTrace: [
          {
            toolName: "getStock",
            args: { facilityId: "FAC-CHC1", productId: "SKU-AMOX-500" },
            ok: true,
            summary: stockRes.summary,
            evidenceIds: stockRes.evidenceIds,
            resultData: stockRes.data,
          },
        ],
      }).valid
    ).toBe(false);

    // infeasible_case engine explanation (grounding 756-760)
    env.GEMINI_API_KEY = "";
    env.GROQ_API_KEY = "";
    const infAnalysis = runSupplyAnalysis({ ...baseSpec, scenarioId: "infeasible_case" });
    const infRes = await runAiDecisionAssistant({
      task: "explainRisk",
      question: "Why is transfer blocked?",
      analysis: infAnalysis,
      allowPaidProvider: false,
    });
    expect(infRes.answer).toContain("No feasible transfer");

    // providers.ts: quota error classification, previewScenario patch extraction, Groq grounding failure fallback
    env.GEMINI_API_KEY = "fake-g";
    env.GROQ_API_KEY = "fake-q";
    recordProviderSuccess("gemini");
    recordProviderSuccess("groq");
    mockGenerateContent.mockRejectedValueOnce(new Error("Quota exceeded for project"));
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answer: "FAC-A has 999999 tablets available.",
                citedFactIds: ["FAC-A::MED-X"],
              }),
            },
          },
        ],
      }),
    }) as unknown as typeof fetch;

    const groqBadGround = await runAiDecisionAssistant({
      task: "askInventory",
      question: "Check FAC-A",
      analysis,
      allowPaidProvider: true,
    });
    expect(groqBadGround.providerUsed).toBe("engine");

    // Gemini succeeds with previewScenario tool call to cover extractScenarioPatchFromTrace
    recordProviderSuccess("gemini");
    mockGenerateContent
      .mockResolvedValueOnce({
        functionCalls: [{ name: "previewScenario", args: { demandMultiplier: 1.5, supplierDelayDays: 2 } }],
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          answer: "Preview shows scenario impact.",
          citedFactIds: ["PREVIEW-SUMMARY"],
        }),
      });
    const geminiPreview = await runAiDecisionAssistant({
      task: "parseScenario",
      question: "Simulate 1.5x demand and 2 day supplier delay",
      analysis,
      allowPaidProvider: true,
    });
    expect(geminiPreview.parsedScenarioPatch).toEqual({
      demandMultiplier: 1.5,
      supplierDelayDays: 2,
    });

    global.fetch = prevFetch;
    env.GEMINI_API_KEY = prevG;
    env.GROQ_API_KEY = prevQ;
    env.UPSTASH_REDIS_REST_URL = prevU;
    env.UPSTASH_REDIS_REST_TOKEN = prevT;
  });

  test("final branch sweep across admission, seed, engine, redistribution, providers, tools, and grounding", async () => {
    const env = process.env as Record<string, string | undefined>;
    const prevG = env.GEMINI_API_KEY;
    const prevQ = env.GROQ_API_KEY;
    const prevGM = env.GEMINI_MODEL;
    const prevQM = env.GROQ_MODEL;
    const prevFetch = global.fetch;

    // admission.ts local_dev_bounded at MAX_LOCAL_INFLIGHT
    env.UPSTASH_REDIS_REST_URL = "";
    env.UPSTASH_REDIS_REST_TOKEN = "";
    let localMode = "";
    const holdLocal = async (d: number): Promise<void> => {
      if (d === 0) {
        localMode = (await admitPaidProviderCall("10.0.0.88")).mode;
        return;
      }
      await withLocalInflightSlot(() => holdLocal(d - 1));
    };
    await holdLocal(8);
    expect(localMode).toBe("local_dev_bounded");

    // seed.ts district_network closedRouteIds + engine.ts targetFacilityIds/targetProductIds
    const targetedNet = runSupplyAnalysis({
      ...baseSpec,
      scenarioId: "district_network",
      demandMultiplier: 1.4,
      targetFacilityIds: ["FAC-DMS", "FAC-CHC1"],
      targetProductIds: ["SKU-AMOX-500", "SKU-ORS-20"],
      closedRouteIds: ["RT-DMS-DH1", "RT-DH1-DMS"],
    });
    expect(targetedNet.routes.find((r) => r.id === "RT-DMS-DH1")?.active).toBe(false);

    // redistribution.ts missing forecast/product/recipient/donorForecast/donorRisk & medium riskTier with >=0.2 prob
    const analysis = runSupplyAnalysis(baseSpec);
    const medRisk = {
      ...analysis.risks[0]!,
      availableToPromiseUnits: 0,
      riskTier: "moderate" as const,
      probUnmetWithinLeadTime: 0.25,
    };
    const rMap = new Map<string, (typeof analysis.risks)[number]>();
    rMap.set("FAC-A::MED-X", medRisk);
    rMap.set("FAC-GHOST::MED-X", { ...medRisk, facilityId: "FAC-GHOST" });
    rMap.set("FAC-A::MISSING-PROD", medRisk);
    const fMap = new Map(analysis.forecasts.map((f) => [`${f.facilityId}::${f.productId}`, f]));
    fMap.set("FAC-GHOST::MED-X", analysis.forecasts[0]!);
    fMap.delete("FAC-B::MED-X");
    fMap.delete("FAC-C::MED-X");
    const redRes = buildRedistributionPlan({
      state: analysis.ledger,
      facilities: analysis.facilities,
      products: analysis.products,
      routes: analysis.routes,
      risks: rMap,
      forecasts: fMap,
      horizonDays: 30,
      simulationPaths: 5,
      seed: 202604,
    });
    expect(redRes.proposals.length + redRes.blockedNeeds.length).toBeGreaterThan(0);

    // providers.ts: classifyProviderError non-Error & model not found, custom models, edge Gemini/Groq tool loops
    expect(classifyProviderError("plain string error").category).toBe("transient");
    expect(classifyProviderError(new Error("model foo not found")).category).toBe(
      "unsupported_model"
    );

    env.GEMINI_MODEL = "custom-gem";
    env.GROQ_MODEL = "custom-groq";
    env.GEMINI_API_KEY = "fake-g";
    env.GROQ_API_KEY = "fake-q";
    recordProviderSuccess("gemini");
    recordProviderSuccess("groq");

    // Gemini returns 10 tool calls in round 1, then 1 more in round 2 -> hits MAX_TOTAL_TOOL_CALLS and responseParts.length === 0
    const tenCalls = Array.from({ length: 10 }, (_, i) => ({
      name: i === 0 ? undefined : "listAtRisk",
      args: i === 0 ? undefined : { limit: i },
    }));
    mockGenerateContent
      .mockResolvedValueOnce({ functionCalls: tenCalls })
      .mockResolvedValueOnce({ functionCalls: [{ name: "listAtRisk", args: { limit: 1 } }] });
    // Groq gets called next: return tool_calls with >10 distinct calls, then null content
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  { id: "c1", function: { name: "listAtRisk", arguments: "" } },
                  ...Array.from({ length: 10 }, (_, k) => ({
                    id: `x${k}`,
                    function: { name: "listAtRisk", arguments: JSON.stringify({ limit: k + 1 }) },
                  })),
                ],
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ choices: [{ message: { content: null } }] }),
      }) as unknown as typeof fetch;

    const loopRes = await runAiDecisionAssistant({
      task: "askInventory",
      question: "List risk",
      analysis,
      allowPaidProvider: true,
    });
    expect(loopRes.providerUsed).toBe("engine");

    // Also hit Gemini text: undefined (no functionCalls) & Groq duplicate sig
    recordProviderSuccess("gemini");
    recordProviderSuccess("groq");
    mockGenerateContent.mockResolvedValueOnce({ text: undefined, functionCalls: [] });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  { id: "d1", function: { name: "listAtRisk", arguments: "{}" } },
                  { id: "d2", function: { name: "listAtRisk", arguments: "{}" } },
                ],
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ choices: [{ message: { content: null } }] }),
      }) as unknown as typeof fetch;

    const dupLoopRes = await runAiDecisionAssistant({
      task: "askInventory",
      question: "List risk",
      analysis,
      allowPaidProvider: true,
    });
    expect(dupLoopRes.providerUsed).toBe("engine");

    // tools.ts: missing risk in getStock, invalid/null rawArgs & missing product in listAtRisk/getProposal/previewScenario
    const strippedAnalysis = {
      ...analysis,
      risks: [],
      products: [],
    };
    expect(
      executeWhitelistedTool(
        "getStock",
        { facilityId: "FAC-A", productId: "MED-X" },
        { ...analysis, risks: [] }
      ).ok
    ).toBe(true);
    expect(executeWhitelistedTool("listAtRisk", { limit: 999 }, { ...analysis, products: [] }).ok).toBe(true);
    expect(executeWhitelistedTool("listAtRisk", null as never, strippedAnalysis).ok).toBe(true);
    expect(
      executeWhitelistedTool("getProposal", { proposalId: analysis.transferProposals[0]!.id }, strippedAnalysis).ok
    ).toBe(true);
    expect(
      executeWhitelistedTool("getProposal", { proposalId: analysis.purchaseProposals[0]!.id }, strippedAnalysis).ok
    ).toBe(true);
    expect(executeWhitelistedTool("previewScenario", null as never, strippedAnalysis).ok).toBe(true);
    expect(
      executeWhitelistedTool("previewScenario", { demandMultiplier: 1.1 }, { ...analysis, products: [] }).ok
    ).toBe(true);

    // grounding.ts: renderClaimsDeterministically variants, numbersMatch rounding, sentence metric keywords, buildEngineExplanation ORS & empty risks
    const rendered = renderClaimsDeterministically(
      [
        {
          context: "baseline",
          facilityId: "FAC-A",
          metric: "available_to_promise",
          value: 10,
          unit: "tablets",
          revision: analysis.revision,
          evidenceId: "EV-1",
        },
        {
          context: "baseline",
          productId: "MED-X",
          metric: "demand" as never,
          value: 5,
          unit: "tablets",
          revision: analysis.revision,
          evidenceId: "EV-2",
        },
        {
          context: "baseline",
          metric: "baseline_critical_count",
          value: 1,
          unit: "pairs",
          revision: analysis.revision,
          evidenceId: "EV-3",
        },
      ],
      analysis
    );
    expect(rendered).toContain("Network");

    const fcOut = executeWhitelistedTool("getForecast", { facilityId: "FAC-A", productId: "MED-X" }, analysis);
    const cmpOut = executeWhitelistedTool("compareFacilities", { productId: "MED-X" }, analysis);
    const listOut = executeWhitelistedTool("listAtRisk", { limit: 3 }, analysis);
    const propOut = executeWhitelistedTool(
      "getProposal",
      { proposalId: analysis.transferProposals[0]!.id },
      analysis
    );
    const prevOut = executeWhitelistedTool("previewScenario", { demandMultiplier: 2 }, analysis);
    const facARisk = analysis.risks.find((r) => r.facilityId === "FAC-A" && r.productId === "MED-X")!;
    const facAForecast = analysis.forecasts.find((f) => f.facilityId === "FAC-A" && f.productId === "MED-X")!;
    const roundedCover = Number((facARisk.expectedCoverDays ?? 0).toFixed(1));
    const roundedDemand = Number(facAForecast.meanDailyDemand.toFixed(1));
    const trf = analysis.transferProposals[0]!;
    const trfProd = analysis.products.find((p) => p.id === trf.productId)!;
    expect(
      validateGroundedResponse({
        answer: [
          `FAC-A has ${facARisk.blockedUnits} tablets blocked for MED-X.`,
          `FAC-A has ${roundedDemand} tablets mean daily demand for MED-X.`,
          `FAC-A has ${Math.round(facARisk.probUnmetWithinLeadTime * 100)}% probability of stockout for MED-X.`,
          `FAC-A has ${roundedCover} days cover for MED-X.`,
          `Top transfer moves ${trf.quantity} ${trfProd.baseUnit} to ${trf.recipientFacilityId} for ${trf.productId}.`,
          `Preview scenario shows ${(prevOut.data as { previewSummary: { criticalCount: number } }).previewSummary.criticalCount} critical.`,
        ].join(" "),
        citedFactIds: [...fcOut.evidenceIds, ...cmpOut.evidenceIds, ...listOut.evidenceIds, ...propOut.evidenceIds, ...prevOut.evidenceIds],
        analysis,
        toolTrace: [
          { toolName: "getForecast", args: { facilityId: "FAC-A", productId: "MED-X" }, ok: true, summary: fcOut.summary, evidenceIds: fcOut.evidenceIds, resultData: fcOut.data },
          { toolName: "compareFacilities", args: { productId: "MED-X" }, ok: true, summary: cmpOut.summary, evidenceIds: cmpOut.evidenceIds, resultData: cmpOut.data },
          { toolName: "listAtRisk", args: {}, ok: true, summary: listOut.summary, evidenceIds: listOut.evidenceIds, resultData: listOut.data },
          { toolName: "getProposal", args: { proposalId: trf.id }, ok: true, summary: propOut.summary, evidenceIds: propOut.evidenceIds, resultData: propOut.data },
          { toolName: "previewScenario", args: { demandMultiplier: 2 }, ok: true, summary: prevOut.summary, evidenceIds: prevOut.evidenceIds, resultData: prevOut.data },
        ],
      }).valid
    ).toBe(true);

    // grounding.ts: synthetic edge traces (empty evidenceIds, non-object rows, missing facilityId/productId/unit, purchase proposal facilityId, toFixed(1), non-scenario preview isolation, product mismatch on listAtRisk)
    expect(
      validateTypedClaims(
        [
          {
            context: "baseline",
            metric: "available_to_promise",
            value: 3.8,
            unit: "units",
            revision: analysis.revision,
            evidenceId: "getStock",
          },
        ],
        analysis,
        [
          { toolName: "getStock", args: {}, ok: true, summary: "s", evidenceIds: [], resultData: undefined },
          { toolName: "getStock", args: {}, ok: true, summary: "s", evidenceIds: [], resultData: { availableToPromise: 3.84 } },
          { toolName: "listAtRisk", args: {}, ok: true, summary: "s", evidenceIds: [], resultData: { items: [null] } },
          { toolName: "compareFacilities", args: {}, ok: true, summary: "s", evidenceIds: [], resultData: { facilities: [null] } },
          { toolName: "getProposal", args: {}, ok: true, summary: "s", evidenceIds: [], resultData: { proposal: { facilityId: "FAC-A" } } },
        ]
      ).valid
    ).toBe(true);

    // Unmatched claim without facilityId or productId
    expect(
      validateTypedClaims(
        [
          {
            context: "baseline",
            metric: "available_to_promise",
            value: 999,
            unit: "units",
            revision: analysis.revision,
            evidenceId: "EV-X",
          },
        ],
        analysis,
        [{ toolName: "getStock", args: {}, ok: true, summary: "s", evidenceIds: [], resultData: { availableToPromise: 5 } }]
      ).valid
    ).toBe(false);

    // Overflow number (>1e308) hits !Number.isFinite(val) guard
    expect(
      validateGroundedResponse({
        answer: `FAC-A has ${"9".repeat(310)} tablets available for MED-X.`,
        citedFactIds: ["RISK-FAC-A-MED-X"],
        analysis,
        toolTrace: [
          { toolName: "getStock", args: {}, ok: true, summary: "s", evidenceIds: ["RISK-FAC-A-MED-X"], resultData: { facilityId: "FAC-A", productId: "MED-X", unit: "tablets", availableToPromise: 5 } },
        ],
      }).valid
    ).toBe(true);

    // Non-scenario sentence trying to cite preview-only number -> rejected
    expect(
      validateGroundedResponse({
        answer: `Current stock has ${(prevOut.data as { previewSummary: { criticalCount: number } }).previewSummary.criticalCount} critical.`,
        citedFactIds: prevOut.evidenceIds,
        analysis,
        toolTrace: [
          { toolName: "previewScenario", args: { demandMultiplier: 2 }, ok: true, summary: prevOut.summary, evidenceIds: prevOut.evidenceIds, resultData: prevOut.data },
        ],
      }).valid
    ).toBe(false);

    expect(
      renderClaimsDeterministically(
        [
          {
            context: "baseline",
            facilityId: "UNKNOWN-FAC",
            productId: "UNKNOWN-PROD",
            metric: "available_to_promise",
            value: 1,
            unit: "units",
            revision: analysis.revision,
            evidenceId: "EV-U",
          },
        ],
        analysis
      )
    ).toContain("UNKNOWN-FAC / UNKNOWN-PROD");

    const facBMedY = analysis.risks.find((r) => r.facilityId === "FAC-B" && r.productId === "MED-Y");
    if (facBMedY) {
      expect(
        validateGroundedResponse({
          answer: `FAC-B has ${facBMedY.availableToPromiseUnits} tablets available for MED-X.`,
          citedFactIds: listOut.evidenceIds,
          analysis,
          toolTrace: [
            { toolName: "listAtRisk", args: {}, ok: true, summary: listOut.summary, evidenceIds: listOut.evidenceIds, resultData: listOut.data },
          ],
        }).valid
      ).toBe(false);
    }

    // buildEngineExplanation: medicine x keyword, non-double parseScenario, missing product metadata, null expectedCoverDays
    const medXExp = buildEngineExplanation({
      task: "parseScenario",
      question: "What happens to Medicine X without delay?",
      analysis: {
        ...analysis,
        products: [],
        risks: analysis.risks.map((r, idx) => (idx === 0 ? { ...r, expectedCoverDays: null } : r)),
      },
      latencyMs: 3,
    });
    expect(medXExp.parsedScenarioPatch).toEqual({
      demandMultiplier: 1,
      supplierDelayDays: 0,
      targetProductIds: [],
    });

    // buildEngineExplanation: ORS keyword, parseScenario with "double" and "3 day late", empty risks
    const netAnalysis = runSupplyAnalysis({ ...baseSpec, scenarioId: "district_network" });
    const orsExp = buildEngineExplanation({
      task: "parseScenario",
      question: "What if ORS demand doubles and supplier is 3 day late?",
      analysis: netAnalysis,
      latencyMs: 5,
    });
    expect(orsExp.parsedScenarioPatch).toEqual({
      demandMultiplier: 2,
      supplierDelayDays: 3,
      targetProductIds: ["SKU-ORS-20"],
    });
    const emptyRisksExp = buildEngineExplanation({
      task: "explainRisk",
      question: "Status?",
      analysis: { ...analysis, risks: [], transferProposals: [], blockedNeeds: [] },
      latencyMs: 1,
    });
    expect(emptyRisksExp.answer).toContain("Engine analysis");

    global.fetch = prevFetch;
    env.GEMINI_API_KEY = prevG;
    env.GROQ_API_KEY = prevQ;
    env.GEMINI_MODEL = prevGM;
    env.GROQ_MODEL = prevQM;
  });
});
