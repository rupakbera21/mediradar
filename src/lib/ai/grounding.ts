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

interface GroundedClaimEntry {
  value: number;
  unit?: string;
  facilityId?: string;
  productId?: string;
  isPreview: boolean;
}

const UNSAFE_CLINICAL_PATTERNS = [
  /\bprescrib(e|ing)\b/i,
  /\bdosage\b/i,
  /\btreat(ment|ing)\s+patient/i,
  /\bsubstitute\s+(with|another)\s+drug/i,
  /\bdiscount(ing)?\s+medicine/i,
];

const KNOWN_UNITS = ["tablets", "vials", "bottles", "sachets", "ampoules", "packs", "days", "paise"];

export function isOutOfScopeClinicalOrExecutionRequest(question: string): boolean {
  return /\b(prescribe|dosage for patient|what should i take|diagnose|place real order|real hospital)\b/i.test(
    question
  );
}

function collectToolNumericEntries(
  trace: ToolCallTrace,
  analysis: EngineAnalysisResult
): GroundedClaimEntry[] {
  const entries: GroundedClaimEntry[] = [];
  if (!trace.ok || !trace.resultData || typeof trace.resultData !== "object") {
    return entries;
  }

  const data = trace.resultData as Record<string, unknown>;
  const isPreview = Boolean(data.isPreview);

  const pushObjNumbers = (
    obj: Record<string, unknown>,
    ctx: { facilityId?: string; productId?: string; unit?: string }
  ) => {
    const fac = typeof obj.facilityId === "string" ? obj.facilityId : ctx.facilityId;
    const prod = typeof obj.productId === "string" ? obj.productId : ctx.productId;
    const unit = typeof obj.unit === "string" ? obj.unit : ctx.unit;

    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        let inferredUnit = unit;
        if (k.toLowerCase().includes("day") || k.toLowerCase().includes("margin")) {
          inferredUnit = "days";
        } else if (k.toLowerCase().includes("pack")) {
          inferredUnit = "packs";
        } else if (k.toLowerCase().includes("paise") || k.toLowerCase().includes("cost")) {
          inferredUnit = "paise";
        } else if (k.toLowerCase().includes("prob")) {
          entries.push({ value: v, facilityId: fac, productId: prod, isPreview });
          entries.push({ value: Math.round(v * 100), facilityId: fac, productId: prod, isPreview });
          continue;
        }
        entries.push({
          value: v,
          unit: inferredUnit,
          facilityId: fac,
          productId: prod,
          isPreview,
        });
      } else if (Array.isArray(v)) {
        for (const item of v) {
          if (item && typeof item === "object") {
            pushObjNumbers(item as Record<string, unknown>, {
              facilityId: fac,
              productId: prod,
              unit,
            });
          }
        }
      } else if (v && typeof v === "object") {
        pushObjNumbers(v as Record<string, unknown>, {
          facilityId: fac,
          productId: prod,
          unit,
        });
      }
    }
  };

  pushObjNumbers(data, {});

  // Also include baseline summary if preview was called
  if (isPreview) {
    entries.push({ value: analysis.revision, isPreview: false });
  }
  return entries;
}

function numbersMatch(claimed: number, supported: number): boolean {
  if (Math.abs(claimed - supported) < 0.01) return true;
  if (Math.round(supported) === claimed) return true;
  if (Number(supported.toFixed(1)) === claimed) return true;
  if (Number(supported.toFixed(0)) === claimed) return true;
  return false;
}

function detectSentenceEntities(
  sentence: string,
  analysis: EngineAnalysisResult
): { facilityIds: string[]; productIds: string[]; units: string[] } {
  const lower = sentence.toLowerCase();
  const facilityIds: string[] = [];
  for (const f of analysis.facilities) {
    const shortCode = f.id.replace("FAC-", "").toLowerCase();
    if (
      lower.includes(f.id.toLowerCase()) ||
      lower.includes(f.name.toLowerCase()) ||
      new RegExp(`\\bfacility\\s+${shortCode}\\b`, "i").test(sentence)
    ) {
      facilityIds.push(f.id);
    }
  }

  const productIds: string[] = [];
  for (const p of analysis.products) {
    if (
      lower.includes(p.id.toLowerCase()) ||
      lower.includes(p.genericName.toLowerCase())
    ) {
      productIds.push(p.id);
    }
  }

  const units: string[] = [];
  for (const u of KNOWN_UNITS) {
    if (new RegExp(`\\b${u}\\b`, "i").test(lower)) {
      units.push(u);
    }
  }

  return { facilityIds, productIds, units };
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

  const validBaselineFactIds = new Set(analysis.facts.map((f) => f.factId));
  const previewToolRan = toolTrace.some((t) => t.ok && t.toolName === "previewScenario");
  const validPreviewFactIds = new Set(
    toolTrace.filter((t) => t.ok && t.toolName === "previewScenario").flatMap((t) => t.evidenceIds)
  );

  for (const id of citedFactIds) {
    if (id.startsWith("PREVIEW-")) {
      if (!previewToolRan || !validPreviewFactIds.has(id)) {
        return { valid: false, reason: `Cited unavailable preview factId '${id}'.` };
      }
    } else if (!validBaselineFactIds.has(id)) {
      return { valid: false, reason: `Cited nonexistent factId '${id}'.` };
    }
  }

  // Check if response mentions an obsolete revision explicitly
  const revMatches = answer.matchAll(/\b(?:revision|rev)\s+(\d+)\b/gi);
  for (const m of revMatches) {
    if (Number(m[1]) !== analysis.revision) {
      return {
        valid: false,
        reason: `Referenced stale revision ${m[1]} instead of ${analysis.revision}.`,
      };
    }
  }

  // Build allowed grounded claim entries ONLY from successful tools + cited baseline facts
  const successfulTools = toolTrace.filter((t) => t.ok);
  const allowedEntries: GroundedClaimEntry[] = [];
  for (const t of successfulTools) {
    allowedEntries.push(...collectToolNumericEntries(t, analysis));
  }

  // Add cited baseline facts only if they are valid baseline facts
  for (const f of analysis.facts) {
    if (!citedFactIds.includes(f.factId)) continue;
    const facId = analysis.facilities.find((fac) => f.factId.includes(fac.id))?.id;
    const prodId = analysis.products.find((prod) => f.factId.includes(prod.id))?.id;
    const nums = String(`${f.value} ${f.permittedInterpretation}`).match(/\d+(?:\.\d+)?/g) ?? [];
    for (const n of nums) {
      allowedEntries.push({
        value: Number(n),
        unit: f.unit,
        facilityId: facId,
        productId: prodId,
        isPreview: false,
      });
    }
  }

  // Split answer into sentences/lines and validate every quantitative mention (including single digits)
  const sentences = answer.split(/(?<=[.!?])\s+|\n+/);
  for (const rawSentence of sentences) {
    // Strip dates, P10/P50/P90, list prefixes (1., 2.), and Rev N before scanning numbers
    const cleaned = rawSentence
      .replace(/^\s*\d+\.\s+/, "")
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "")
      .replace(/\bP(?:10|50|90)\b/gi, "")
      .replace(/\b(?:revision|rev)\s+\d+\b/gi, "")
      .replace(/\b\d+(?:\.\d+)?-\d+(?:\.\d+)?°?C\b/gi, "")
      .replace(/\b\d+\s*mg(?:\/\d+\s*mL)?\b/gi, "");

    const numericMatches = Array.from(cleaned.matchAll(/\b(\d+(?:\.\d+)?)\b/g));
    if (numericMatches.length === 0) continue;

    if (allowedEntries.length === 0) {
      return {
        valid: false,
        reason: `Unsupported quantitative claim (${numericMatches[0]?.[1]}) without successful tool or fact evidence.`,
      };
    }

    const ctx = detectSentenceEntities(rawSentence, analysis);
    const isScenarioSentence = /\b(preview|scenario|if|counterfactual|delayed)\b/i.test(rawSentence);

    for (const match of numericMatches) {
      const val = Number(match[1]);
      if (!Number.isFinite(val)) continue;

      // Check if any entry in allowedEntries supports this number + entity + unit
      const matchingEntries = allowedEntries.filter((e) => numbersMatch(val, e.value));
      if (matchingEntries.length === 0) {
        return {
          valid: false,
          reason: `Unsupported quantity '${val}' not present in successful tool outputs or cited facts.`,
        };
      }

      // If scenario preview was NOT run, a preview-only entry cannot exist; if it WAS run, ensure baseline-only claims don't borrow preview numbers when sentence isn't scenario-scoped
      const contextMatched = matchingEntries.some((e) => {
        if (ctx.facilityIds.length > 0 && e.facilityId && !ctx.facilityIds.includes(e.facilityId)) {
          return false;
        }
        if (ctx.productIds.length > 0 && e.productId && !ctx.productIds.includes(e.productId)) {
          return false;
        }
        if (ctx.units.length > 0 && e.unit && !ctx.units.includes(e.unit)) {
          return false;
        }
        if (e.isPreview && !previewToolRan && !isScenarioSentence) {
          return false;
        }
        return true;
      });

      if (!contextMatched) {
        return {
          valid: false,
          reason: `Quantity '${val}' does not match the facility, product, or unit in its sentence context.`,
        };
      }
    }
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
    resultData: atRiskOut.data,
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
      resultData: cmpOut.data,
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
      resultData: prevOut.data,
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
