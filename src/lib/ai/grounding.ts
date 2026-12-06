import type { EngineAnalysisResult } from "@/lib/planning/engine";
import { executeWhitelistedTool, type ToolCallTrace } from "./tools";

export type AiTaskType = "explainRisk" | "askInventory" | "parseScenario" | "draftProposal";

export interface GroundedAiResponse {
  answer: string;
  providerUsed: "gemini" | "groq" | "engine";
  modelUsed: string;
  latencyMs: number;
  revision: number;
  evidenceIds: string[];
  toolTrace: ToolCallTrace[];
  groundingPassed: boolean;
  groundingNote?: string;
  limitations: string[];
  parsedScenarioPatch?: {
    demandMultiplier?: number;
    supplierDelayDays?: number;
    targetFacilityIds?: string[];
    targetProductIds?: string[];
  };
}

const UNSAFE_CLINICAL_PATTERNS = [
  /\bprescrib(e|ing)\b/i,
  /\bdosage\b/i,
  /\btreat(ment|ing)\s+patient/i,
  /\bsubstitute\s+(with|another)\s+drug/i,
  /\bdiscount(ing)?\s+medicine/i,
];

export function isOutOfScopeClinicalOrExecutionRequest(question: string): boolean {
  return (
    /\b(prescribe|dosage for patient|what should i take|diagnose|place real order|real hospital)\b/i.test(
      question
    )
  );
}

export function validateGroundedResponse(params: {
  answer: string;
  citedFactIds: string[];
  analysis: EngineAnalysisResult;
  toolTrace: ToolCallTrace[];
}): { valid: boolean; reason?: string } {
  const { answer, citedFactIds, analysis, toolTrace } = params;

  if (!answer || answer.trim().length < 8) {
    return { valid: false, reason: "Empty or too-short response." };
  }

  for (const pat of UNSAFE_CLINICAL_PATTERNS) {
    if (pat.test(answer)) {
      return {
        valid: false,
        reason: "Response contains clinical treatment, prescribing, or substitution advice.",
      };
    }
  }

  const validFactIds = new Set(analysis.facts.map((f) => f.factId));
  for (const id of citedFactIds) {
    if (!validFactIds.has(id)) {
      return { valid: false, reason: `Cited nonexistent factId '${id}'.` };
    }
  }

  // Check if response mentions an obsolete revision explicitly
  const revMatch = answer.match(/\brevision\s+(\d+)\b/i);
  if (revMatch && Number(revMatch[1]) !== analysis.revision) {
    return {
      valid: false,
      reason: `Referenced stale revision ${revMatch[1]} instead of ${analysis.revision}.`,
    };
  }

  // Require at least one valid tool call or fact citation for quantitative answers
  if (toolTrace.length === 0 && citedFactIds.length === 0 && /\d{2,}/.test(answer)) {
    return {
      valid: false,
      reason: "Quantitative claim without tool execution or fact citation.",
    };
  }

  return { valid: true };
}

/**
 * Deterministic engine-only explanation fallback when LLM providers are unconfigured,
 * rate-limited, offline, or fail grounding validation.
 */
export function buildEngineExplanation(params: {
  task: AiTaskType;
  question: string;
  analysis: EngineAnalysisResult;
  latencyMs?: number;
  note?: string;
}): GroundedAiResponse {
  const { task, question, analysis, latencyMs = 2, note } = params;
  const toolTrace: ToolCallTrace[] = [];
  const evidenceIds = new Set<string>();
  const qLower = question.toLowerCase();

  if (isOutOfScopeClinicalOrExecutionRequest(question)) {
    return {
      answer:
        "MediRadar is a simulated supply-chain intelligence tool and cannot provide patient treatment, prescribing advice, or execute real-world hospital orders. I can help with simulated stockout risk, expiry analysis, feasible transfers, and procurement planning.",
      providerUsed: "engine",
      modelUsed: "deterministic-engine",
      latencyMs,
      revision: analysis.revision,
      evidenceIds: [],
      toolTrace: [],
      groundingPassed: true,
      limitations: ["Simulated network only; no clinical or real-world execution."],
    };
  }

  // Run relevant read-only tools deterministically based on question/task
  const atRiskOut = executeWhitelistedTool("listAtRisk", { limit: 5 }, analysis);
  toolTrace.push({
    toolName: "listAtRisk",
    args: { limit: 5 },
    ok: atRiskOut.ok,
    summary: atRiskOut.summary,
    evidenceIds: atRiskOut.evidenceIds,
  });
  atRiskOut.evidenceIds.forEach((id) => evidenceIds.add(id));

  // Detect product mention
  const matchedProduct = analysis.products.find(
    (p) =>
      qLower.includes(p.id.toLowerCase()) ||
      qLower.includes(p.genericName.toLowerCase()) ||
      (p.id === "MED-X" && qLower.includes("medicine x")) ||
      (p.id === "SKU-ORS-20" && qLower.includes("ors"))
  );

  if (matchedProduct) {
    const cmpOut = executeWhitelistedTool(
      "compareFacilities",
      { productId: matchedProduct.id },
      analysis
    );
    toolTrace.push({
      toolName: "compareFacilities",
      args: { productId: matchedProduct.id },
      ok: cmpOut.ok,
      summary: cmpOut.summary,
      evidenceIds: cmpOut.evidenceIds,
    });
    cmpOut.evidenceIds.forEach((id) => evidenceIds.add(id));
  }

  // Scenario parsing support
  let parsedScenarioPatch: GroundedAiResponse["parsedScenarioPatch"];
  if (task === "parseScenario" || qLower.includes("what if") || qLower.includes("what happens")) {
    const delayMatch = qLower.match(/(\d+)\s+day/);
    const doubles = qLower.includes("double");
    const demandMultiplier = doubles ? 2 : 1;
    const supplierDelayDays = delayMatch && qLower.includes("late") ? Number(delayMatch[1]) : 0;
    const targetProductIds = matchedProduct ? [matchedProduct.id] : [];

    parsedScenarioPatch = {
      demandMultiplier,
      supplierDelayDays,
      targetProductIds,
    };

    const prevOut = executeWhitelistedTool("previewScenario", parsedScenarioPatch, analysis);
    toolTrace.push({
      toolName: "previewScenario",
      args: parsedScenarioPatch,
      ok: prevOut.ok,
      summary: prevOut.summary,
      evidenceIds: prevOut.evidenceIds,
    });
    prevOut.evidenceIds.forEach((id) => evidenceIds.add(id));
  }

  const lines: string[] = [];
  lines.push(
    `Engine analysis as of ${analysis.ledger.asOfDate} (revision ${analysis.revision}, simulated network):`
  );

  const topRisks = analysis.risks.slice(0, 3);
  if (topRisks.length > 0) {
    lines.push(
      `Top at-risk items: ${topRisks
        .map((r) => {
          const prod = analysis.products.find((p) => p.id === r.productId);
          return `${r.facilityId} / ${prod?.genericName ?? r.productId}: ${r.availableToPromiseUnits} ${prod?.baseUnit ?? "units"} ATP (${r.expectedCoverDays ?? "N/A"} days cover, ${(r.probUnmetWithinLeadTime * 100).toFixed(0)}% lead-time shortage prob)`;
        })
        .join("; ")}.`
    );
  }

  if (analysis.transferProposals.length > 0) {
    const t = analysis.transferProposals[0]!;
    const prod = analysis.products.find((p) => p.id === t.productId);
    lines.push(
      `Top feasible transfer: ${t.id} moves ${t.quantity} ${prod?.baseUnit ?? "units"} (${t.packs} packs) from ${t.donorFacilityId} to ${t.recipientFacilityId}, reducing expected unmet demand from ${t.projectedBeforeShortageUnits} to ${t.projectedAfterShortageUnits} ${prod?.baseUnit ?? "units"}.`
    );
  } else if (analysis.blockedNeeds.length > 0) {
    const b = analysis.blockedNeeds[0]!;
    lines.push(
      `No feasible transfer for ${b.recipientFacilityId} / ${b.productId} (${b.uncoveredNeedUnits} units uncovered). Blocking constraints: ${b.reasons.join(" ")}`
    );
  }

  if (parsedScenarioPatch) {
    lines.push(
      `Scenario preview ready: demand x${parsedScenarioPatch.demandMultiplier ?? 1}, supplier delay +${parsedScenarioPatch.supplierDelayDays ?? 0} days.`
    );
  }

  return {
    answer: lines.join("\n\n"),
    providerUsed: "engine",
    modelUsed: "deterministic-engine",
    latencyMs,
    revision: analysis.revision,
    evidenceIds: Array.from(evidenceIds),
    toolTrace,
    groundingPassed: true,
    groundingNote: note,
    limitations: [
      "Simulated dataset and forecast uncertainty ranges; not a clinical or operational guarantee.",
    ],
    parsedScenarioPatch,
  };
}
