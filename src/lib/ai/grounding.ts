import type { EngineAnalysisResult } from "@/lib/planning/engine";
import { executeWhitelistedTool, type ToolCallTrace } from "./tools";

export type AiTaskType = "explainRisk" | "askInventory" | "parseScenario" | "draftProposal";

export type GroundedMetric =
  | "available_to_promise"
  | "usable_on_hand"
  | "reserved_units"
  | "blocked_units"
  | "cover_days"
  | "mean_daily_demand"
  | "expected_unmet_units"
  | "expected_expiring_units"
  | "lead_time_shortage_prob"
  | "transfer_quantity"
  | "transfer_packs"
  | "transport_cost_paise"
  | "expiry_margin_days"
  | "preview_critical_count"
  | "preview_high_risk_count"
  | "preview_expected_unmet_units"
  | "preview_procurement_cost_paise"
  | "baseline_critical_count"
  | "baseline_high_risk_count"
  | "baseline_expected_unmet_units";

export interface TypedFactClaim {
  context: "baseline" | "preview";
  facilityId?: string;
  productId?: string;
  metric: GroundedMetric;
  value: number;
  unit: string;
  revision: number;
  evidenceId: string;
}

export interface GroundedAiResponse {
  answer: string;
  providerUsed: "gemini" | "groq" | "engine";
  modelUsed: string;
  latencyMs: number;
  revision: number;
  evidenceIds: string[];
  toolTrace: ToolCallTrace[];
  validatedClaims?: TypedFactClaim[];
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

const KNOWN_UNITS = ["tablets", "vials", "bottles", "sachets", "ampoules", "packs", "days", "paise"];

export function isOutOfScopeClinicalOrExecutionRequest(question: string): boolean {
  return /\b(prescribe|dosage for patient|what should i take|diagnose|place real order|real hospital)\b/i.test(
    question
  );
}

function collectTypedClaimsFromTrace(
  trace: ToolCallTrace,
  analysis: EngineAnalysisResult
): TypedFactClaim[] {
  const claims: TypedFactClaim[] = [];
  if (!trace.ok || !trace.resultData || typeof trace.resultData !== "object") {
    return claims;
  }

  const data = trace.resultData as Record<string, unknown>;
  const rev = analysis.revision;
  const evId = trace.evidenceIds[0] ?? trace.toolName;

  const pushStockRiskRow = (
    row: Record<string, unknown>,
    context: "baseline" | "preview",
    rowEvId: string
  ) => {
    const facilityId = typeof row.facilityId === "string" ? row.facilityId : undefined;
    const productId = typeof row.productId === "string" ? row.productId : undefined;
    const unit = typeof row.unit === "string" ? row.unit : "units";

    const num = (k: string) =>
      typeof row[k] === "number" && Number.isFinite(row[k] as number)
        ? (row[k] as number)
        : undefined;

    const add = (metric: GroundedMetric, value: number | undefined, u: string) => {
      if (value === undefined) return;
      claims.push({
        context,
        facilityId,
        productId,
        metric,
        value,
        unit: u,
        revision: rev,
        evidenceId: rowEvId,
      });
    };

    add("available_to_promise", num("availableToPromise") ?? num("availableToPromiseUnits"), unit);
    add("usable_on_hand", num("usableOnHand") ?? num("usableOnHandUnits"), unit);
    add("reserved_units", num("reservedUnits"), unit);
    add("blocked_units", num("blockedUnits"), unit);
    add("cover_days", num("expectedCoverDays"), "days");
    add("mean_daily_demand", num("meanDailyDemand"), unit);
    add("expected_unmet_units", num("expectedUnmetUnits"), unit);
    add("expected_expiring_units", num("expectedExpiringUnits"), unit);
    const prob = num("probUnmetWithinLeadTime");
    if (prob !== undefined) {
      add("lead_time_shortage_prob", Math.round(prob * 100), "%");
    }
  };

  if (trace.toolName === "getStock" || trace.toolName === "getForecast") {
    pushStockRiskRow(data, "baseline", evId);
  } else if (trace.toolName === "listAtRisk" && Array.isArray(data.items)) {
    for (const item of data.items) {
      if (item && typeof item === "object") {
        const r = item as Record<string, unknown>;
        pushStockRiskRow(r, "baseline", `RISK-${r.facilityId}-${r.productId}`);
      }
    }
  } else if (trace.toolName === "compareFacilities" && Array.isArray(data.facilities)) {
    const prodId = typeof data.productId === "string" ? data.productId : undefined;
    const unit = typeof data.unit === "string" ? data.unit : "units";
    for (const item of data.facilities) {
      if (item && typeof item === "object") {
        const itemObj = item as Record<string, unknown>;
        const r = { ...itemObj, productId: prodId, unit };
        pushStockRiskRow(r, "baseline", `RISK-${itemObj.facilityId}-${prodId}`);
      }
    }
  } else if (trace.toolName === "getProposal" && data.proposal && typeof data.proposal === "object") {
    const p = data.proposal as Record<string, unknown>;
    const unit = typeof data.unit === "string" ? data.unit : "units";
    const facilityId =
      typeof p.recipientFacilityId === "string"
        ? p.recipientFacilityId
        : typeof p.facilityId === "string"
          ? p.facilityId
          : undefined;
    const productId = typeof p.productId === "string" ? p.productId : undefined;

    const num = (k: string) =>
      typeof p[k] === "number" && Number.isFinite(p[k] as number) ? (p[k] as number) : undefined;

    if (num("quantity") !== undefined) {
      claims.push({
        context: "baseline",
        facilityId,
        productId,
        metric: "transfer_quantity",
        value: num("quantity")!,
        unit,
        revision: rev,
        evidenceId: evId,
      });
    }
    if (num("packs") !== undefined) {
      claims.push({
        context: "baseline",
        facilityId,
        productId,
        metric: "transfer_packs",
        value: num("packs")!,
        unit: "packs",
        revision: rev,
        evidenceId: evId,
      });
    }
    if (num("transportCostPaise") !== undefined) {
      claims.push({
        context: "baseline",
        facilityId,
        productId,
        metric: "transport_cost_paise",
        value: num("transportCostPaise")!,
        unit: "paise",
        revision: rev,
        evidenceId: evId,
      });
    }
    if (num("expiryMarginDays") !== undefined) {
      claims.push({
        context: "baseline",
        facilityId,
        productId,
        metric: "expiry_margin_days",
        value: num("expiryMarginDays")!,
        unit: "days",
        revision: rev,
        evidenceId: evId,
      });
    }
  } else if (trace.toolName === "previewScenario") {
    const base = data.baselineSummary as Record<string, unknown> | undefined;
    const prev = data.previewSummary as Record<string, unknown> | undefined;
    if (base) {
      if (typeof base.criticalCount === "number") {
        claims.push({
          context: "baseline",
          metric: "baseline_critical_count",
          value: base.criticalCount,
          unit: "pairs",
          revision: rev,
          evidenceId: "BASELINE-SUMMARY",
        });
      }
      if (typeof base.totalExpectedUnmetUnits === "number") {
        claims.push({
          context: "baseline",
          metric: "baseline_expected_unmet_units",
          value: base.totalExpectedUnmetUnits,
          unit: "units",
          revision: rev,
          evidenceId: "BASELINE-SUMMARY",
        });
      }
    }
    if (prev) {
      if (typeof prev.criticalCount === "number") {
        claims.push({
          context: "preview",
          metric: "preview_critical_count",
          value: prev.criticalCount,
          unit: "pairs",
          revision: rev,
          evidenceId: "PREVIEW-SUMMARY",
        });
      }
      if (typeof prev.totalExpectedUnmetUnits === "number") {
        claims.push({
          context: "preview",
          metric: "preview_expected_unmet_units",
          value: prev.totalExpectedUnmetUnits,
          unit: "units",
          revision: rev,
          evidenceId: "PREVIEW-SUMMARY",
        });
      }
      if (typeof prev.totalProcurementCostPaise === "number") {
        claims.push({
          context: "preview",
          metric: "preview_procurement_cost_paise",
          value: prev.totalProcurementCostPaise,
          unit: "paise",
          revision: rev,
          evidenceId: "PREVIEW-SUMMARY",
        });
      }
    }
    if (Array.isArray(data.topAtRisk)) {
      for (const item of data.topAtRisk) {
        if (item && typeof item === "object") {
          const r = item as Record<string, unknown>;
          pushStockRiskRow(r, "preview", `PREVIEW-RISK-${r.facilityId}-${r.productId}`);
        }
      }
    }
  }

  return claims;
}

function collectTypedClaimsFromCitedFacts(
  citedFactIds: string[],
  analysis: EngineAnalysisResult
): TypedFactClaim[] {
  const claims: TypedFactClaim[] = [];
  for (const f of analysis.facts) {
    if (!citedFactIds.includes(f.factId)) continue;
    const facId = analysis.facilities.find((fac) => f.factId.includes(fac.id))?.id;
    const prodId = analysis.products.find((prod) => f.factId.includes(prod.id))?.id;

    // Parse explicit metric fields from RiskResult if this is a RISK fact
    if (f.factId.startsWith("RISK-") && facId && prodId) {
      const risk = analysis.risks.find((r) => r.facilityId === facId && r.productId === prodId);
      const forecast = analysis.forecasts.find(
        (fc) => fc.facilityId === facId && fc.productId === prodId
      );
      if (risk) {
        claims.push(
          {
            context: "baseline",
            facilityId: facId,
            productId: prodId,
            metric: "available_to_promise",
            value: risk.availableToPromiseUnits,
            unit: f.unit,
            revision: f.revision,
            evidenceId: f.factId,
          },
          {
            context: "baseline",
            facilityId: facId,
            productId: prodId,
            metric: "reserved_units",
            value: risk.reservedUnits,
            unit: f.unit,
            revision: f.revision,
            evidenceId: f.factId,
          },
          {
            context: "baseline",
            facilityId: facId,
            productId: prodId,
            metric: "expected_unmet_units",
            value: risk.expectedUnmetUnits,
            unit: f.unit,
            revision: f.revision,
            evidenceId: f.factId,
          },
          {
            context: "baseline",
            facilityId: facId,
            productId: prodId,
            metric: "expected_expiring_units",
            value: risk.expectedExpiringUnits,
            unit: f.unit,
            revision: f.revision,
            evidenceId: f.factId,
          },
          {
            context: "baseline",
            facilityId: facId,
            productId: prodId,
            metric: "lead_time_shortage_prob",
            value: Math.round(risk.probUnmetWithinLeadTime * 100),
            unit: "%",
            revision: f.revision,
            evidenceId: f.factId,
          }
        );
        if (risk.expectedCoverDays !== null) {
          claims.push({
            context: "baseline",
            facilityId: facId,
            productId: prodId,
            metric: "cover_days",
            value: risk.expectedCoverDays,
            unit: "days",
            revision: f.revision,
            evidenceId: f.factId,
          });
        }
      }
      if (forecast) {
        claims.push({
          context: "baseline",
          facilityId: facId,
          productId: prodId,
          metric: "mean_daily_demand",
          value: forecast.meanDailyDemand,
          unit: f.unit,
          revision: f.revision,
          evidenceId: f.factId,
        });
      }
    }
  }
  return claims;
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
    if (lower.includes(p.id.toLowerCase()) || lower.includes(p.genericName.toLowerCase())) {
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

function detectSentenceMetrics(sentence: string): GroundedMetric[] | null {
  if (/\breserved\b/i.test(sentence)) return ["reserved_units"];
  if (/\b(cover|runway|days of supply)\b/i.test(sentence)) return ["cover_days"];
  if (/\bblocked\b/i.test(sentence)) return ["blocked_units"];
  if (/\b(available|atp|on-hand|on hand|in stock|remaining)\b/i.test(sentence)) {
    return ["available_to_promise", "usable_on_hand"];
  }
  if (/\b(unmet|shortfall|shortage)\b/i.test(sentence)) {
    return [
      "expected_unmet_units",
      "preview_expected_unmet_units",
      "baseline_expected_unmet_units",
    ];
  }
  if (/\bexpir(ing|y|e)\b/i.test(sentence)) {
    return ["expected_expiring_units", "expiry_margin_days"];
  }
  if (/\bdemand\b/i.test(sentence)) return ["mean_daily_demand"];
  if (/\b(prob|probability|chance)\b/i.test(sentence)) return ["lead_time_shortage_prob"];
  if (/\b(transfer|move|ship)\b/i.test(sentence)) return ["transfer_quantity", "transfer_packs"];
  if (/\bcritical\b/i.test(sentence)) return ["preview_critical_count", "baseline_critical_count"];
  return null;
}

export function validateTypedClaims(
  claims: TypedFactClaim[],
  analysis: EngineAnalysisResult,
  toolTrace: ToolCallTrace[]
): { valid: boolean; reason?: string } {
  const pool: TypedFactClaim[] = [];
  for (const t of toolTrace) {
    if (t.ok) pool.push(...collectTypedClaimsFromTrace(t, analysis));
  }
  if (pool.length === 0) {
    return { valid: false, reason: "No successful tool claims available to verify against." };
  }

  for (const claim of claims) {
    if (claim.revision !== analysis.revision) {
      return { valid: false, reason: `Claim revision ${claim.revision} != ${analysis.revision}.` };
    }
    const matched = pool.some(
      (p) =>
        p.context === claim.context &&
        p.metric === claim.metric &&
        p.unit === claim.unit &&
        (!claim.facilityId || p.facilityId === claim.facilityId) &&
        (!claim.productId || p.productId === claim.productId) &&
        numbersMatch(claim.value, p.value)
    );
    if (!matched) {
      return {
        valid: false,
        reason: `Unverified claim: ${claim.context} ${claim.metric}=${claim.value} ${claim.unit} (${claim.facilityId ?? ""}/${claim.productId ?? ""}).`,
      };
    }
  }
  return { valid: true };
}

export function renderClaimsDeterministically(
  claims: TypedFactClaim[],
  analysis: EngineAnalysisResult
): string {
  const facMap = new Map(analysis.facilities.map((f) => [f.id, f.name]));
  const prodMap = new Map(analysis.products.map((p) => [p.id, p.genericName]));

  return claims
    .map((c) => {
      const entity =
        c.facilityId && c.productId
          ? `${facMap.get(c.facilityId) ?? c.facilityId} / ${prodMap.get(c.productId) ?? c.productId}`
          : c.facilityId ?? c.productId ?? "Network";
      const prefix = c.context === "preview" ? "[Scenario Preview] " : "";
      return `${prefix}${entity} — ${c.metric.replace(/_/g, " ")}: ${c.value} ${c.unit} (rev ${c.revision}, evidence ${c.evidenceId})`;
    })
    .join("\n");
}

/**
 * Validates every quantitative sentence/clause in an assistant response against
 * metric-bound TypedFactClaims from successful tool outputs and cited baseline facts.
 */
export function validateGroundedResponse(params: {
  answer: string;
  citedFactIds: string[];
  analysis: EngineAnalysisResult;
  toolTrace: ToolCallTrace[];
}): { valid: boolean; reason?: string; validatedClaims?: TypedFactClaim[] } {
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

  const revMatches = answer.matchAll(/\b(?:revision|rev)\s+(\d+)\b/gi);
  for (const m of revMatches) {
    if (Number(m[1]) !== analysis.revision) {
      return {
        valid: false,
        reason: `Referenced stale revision ${m[1]} instead of ${analysis.revision}.`,
      };
    }
  }

  const allowedClaims: TypedFactClaim[] = [];
  for (const t of toolTrace) {
    if (t.ok) allowedClaims.push(...collectTypedClaimsFromTrace(t, analysis));
  }
  allowedClaims.push(...collectTypedClaimsFromCitedFacts(citedFactIds, analysis));

  const matchedClaims: TypedFactClaim[] = [];
  const sentences = answer.split(/(?<=[.!?])\s+|\n+/);

  for (const rawSentence of sentences) {
    const sentenceCtx = detectSentenceEntities(rawSentence, analysis);
    const clauses = rawSentence.split(/[,;]/);

    for (const rawClause of clauses) {
      const cleaned = rawClause
        .replace(/^\s*\d+\.\s+/, "")
        .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "")
        .replace(/\bP(?:10|50|90)\b/gi, "")
        .replace(/\b(?:revision|rev)\s+\d+\b/gi, "")
        .replace(/\b\d+(?:\.\d+)?-\d+(?:\.\d+)?°?C\b/gi, "")
        .replace(/\b\d+\s*mg(?:\/\d+\s*mL)?\b/gi, "");

      const numericMatches = Array.from(cleaned.matchAll(/\b(\d+(?:\.\d+)?)\b/g));
      if (numericMatches.length === 0) continue;

      if (allowedClaims.length === 0) {
        return {
          valid: false,
          reason: `Unsupported quantitative claim (${numericMatches[0]?.[1]}) without successful tool or fact evidence.`,
        };
      }

      const clauseCtx = detectSentenceEntities(rawClause, analysis);
      const ctx = {
        facilityIds: clauseCtx.facilityIds.length > 0 ? clauseCtx.facilityIds : sentenceCtx.facilityIds,
        productIds: clauseCtx.productIds.length > 0 ? clauseCtx.productIds : sentenceCtx.productIds,
        units: clauseCtx.units,
      };
      const allowedMetrics = detectSentenceMetrics(rawClause) ?? detectSentenceMetrics(rawSentence);
      const isExplicitBaseline = /\b(baseline|current|currently|today|as-of)\b/i.test(rawSentence);
      const isScenarioSentence =
        !isExplicitBaseline &&
        /\b(preview|scenario|counterfactual|if\b|delayed)\b/i.test(rawSentence);

      for (const match of numericMatches) {
        const val = Number(match[1]);
        if (!Number.isFinite(val)) continue;

        const support = allowedClaims.find((c) => {
          if (!numbersMatch(val, c.value)) return false;

          // Baseline vs preview isolation
          if (c.context === "preview" && !isScenarioSentence) return false;

          // Metric binding
          if (allowedMetrics && !allowedMetrics.includes(c.metric)) return false;

          // Facility & product binding
          if (ctx.facilityIds.length > 0 && c.facilityId && !ctx.facilityIds.includes(c.facilityId)) {
            return false;
          }
          if (ctx.productIds.length > 0 && c.productId && !ctx.productIds.includes(c.productId)) {
            return false;
          }

          // Per-field unit binding
          if (ctx.units.length > 0 && !ctx.units.includes(c.unit)) {
            return false;
          }

          return true;
        });

        if (!support) {
          return {
            valid: false,
            reason: `Claim '${val}' failed metric, unit, entity, or baseline/preview context check.`,
          };
        }
        matchedClaims.push(support);
      }
    }
  }

  return { valid: true, validatedClaims: matchedClaims };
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
