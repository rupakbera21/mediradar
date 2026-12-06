import { GoogleGenAI, Type, type FunctionDeclaration } from "@google/genai";
import type { EngineAnalysisResult } from "@/lib/planning/engine";
import {
  isCircuitOpen,
  recordProviderFailure,
  recordProviderSuccess,
} from "@/lib/server/admission";
import {
  buildEngineExplanation,
  isOutOfScopeClinicalOrExecutionRequest,
  validateGroundedResponse,
  type AiTaskType,
  type GroundedAiResponse,
} from "./grounding";
import { executeWhitelistedTool, type ToolCallTrace } from "./tools";

function getGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || "gemini-3.1-flash-lite-preview";
}

function getGroqModel(): string {
  return process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-120b";
}

const MAX_TOOL_ROUNDS = 5;
const MAX_TOTAL_TOOL_CALLS = 10;
const PROVIDER_TIMEOUT_MS = 18_000;

export type ProviderErrorClass =
  | "invalid_credentials"
  | "unsupported_model"
  | "quota_exhausted"
  | "rate_limited"
  | "transient"
  | "timeout"
  | "schema_failure";

export function classifyProviderError(err: unknown): {
  category: ProviderErrorClass;
  permanent: boolean;
  message: string;
} {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  if (lower.includes("401") || lower.includes("api key") || lower.includes("unauthorized")) {
    return { category: "invalid_credentials", permanent: true, message: "Invalid provider credentials" };
  }
  if (lower.includes("404") || (lower.includes("model") && lower.includes("not found"))) {
    return { category: "unsupported_model", permanent: true, message: "Unsupported model ID" };
  }
  if (lower.includes("quota") || lower.includes("billing")) {
    return { category: "quota_exhausted", permanent: true, message: "Provider quota exhausted" };
  }
  if (lower.includes("429") || lower.includes("rate limit")) {
    return { category: "rate_limited", permanent: false, message: "Provider rate limited" };
  }
  if (lower.includes("abort") || lower.includes("timeout")) {
    return { category: "timeout", permanent: false, message: "Provider request timed out" };
  }
  return { category: "transient", permanent: false, message: "Transient provider error" };
}

const GEMINI_TOOLS: FunctionDeclaration[] = [
  {
    name: "getStock",
    description: "Get current usable, reserved, available-to-promise, and cover days for a facility and product.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING },
        productId: { type: Type.STRING },
      },
      required: ["facilityId", "productId"],
    },
  },
  {
    name: "getForecast",
    description: "Get demand forecast method, regime, mean daily demand, and data quality flags.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING },
        productId: { type: Type.STRING },
      },
      required: ["facilityId", "productId"],
    },
  },
  {
    name: "listAtRisk",
    description: "List top at-risk facility-product pairs ordered by severity.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.INTEGER },
        tier: { type: Type.STRING },
      },
    },
  },
  {
    name: "getBatches",
    description: "Inspect physical batches, expiry dates, and status at a facility for a product.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING },
        productId: { type: Type.STRING },
      },
      required: ["facilityId", "productId"],
    },
  },
  {
    name: "compareFacilities",
    description: "Compare stock, cover, expiring units, and blocked transfers across facilities for a product.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        productId: { type: Type.STRING },
      },
      required: ["productId"],
    },
  },
  {
    name: "getProposal",
    description: "Inspect details and constraints of a transfer or purchase proposal by ID.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        proposalId: { type: Type.STRING },
      },
      required: ["proposalId"],
    },
  },
  {
    name: "previewScenario",
    description: "Preview a bounded counterfactual scenario (demandMultiplier, supplierDelayDays).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        demandMultiplier: { type: Type.NUMBER },
        supplierDelayDays: { type: Type.INTEGER },
      },
    },
  },
];

function buildSystemInstruction(analysis: EngineAnalysisResult): string {
  const facList = analysis.facilities.map((f) => `${f.id} (${f.name})`).join(", ");
  const prodList = analysis.products.map((p) => `${p.id} (${p.genericName})`).join(", ");
  return [
    "You are MediRadar's logistics decision-support assistant for a SIMULATED district medicine network.",
    `As-of date: ${analysis.ledger.asOfDate}. Ledger revision: ${analysis.revision}.`,
    `Valid facilities: ${facList}.`,
    `Valid products: ${prodList}.`,
    "Rules:",
    "1. Always call the read-only tools to inspect stock, forecasts, batches, or proposals before answering.",
    "2. Never invent quantities, dates, or facility/product IDs. Only report numbers returned by tools.",
    "3. Never give patient treatment, prescribing, or drug substitution advice. Never claim to approve, dispatch, or place orders.",
    "4. Keep answers concise, operational, and cite exact units and limitations.",
  ].join("\n");
}

async function runGeminiWithTools(params: {
  question: string;
  analysis: EngineAnalysisResult;
}): Promise<{ text: string; toolTrace: ToolCallTrace[]; evidenceIds: string[] }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("401 Missing GEMINI_API_KEY");

  const ai = new GoogleGenAI({ apiKey });
  const toolTrace: ToolCallTrace[] = [];
  const evidenceIds = new Set<string>();
  const seenCalls = new Set<string>();

  const contents: Array<{ role: string; parts: unknown[] }> = [
    { role: "user", parts: [{ text: params.question }] },
  ];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);

    let response;
    try {
      response = await ai.models.generateContent({
        model: getGeminiModel(),
        contents: contents as never,
        config: {
          systemInstruction: buildSystemInstruction(params.analysis),
          tools: [{ functionDeclarations: GEMINI_TOOLS }],
          temperature: 0.1,
          maxOutputTokens: 2048,
          abortSignal: controller.signal,
        },
      });
    } finally {
      clearTimeout(timer);
    }

    const calls = response.functionCalls;
    if (!calls || calls.length === 0) {
      return {
        text: response.text ?? "",
        toolTrace,
        evidenceIds: Array.from(evidenceIds),
      };
    }

    const modelParts = response.candidates?.[0]?.content?.parts ?? [];
    contents.push({ role: "model", parts: modelParts });

    const responseParts: unknown[] = [];
    for (const call of calls) {
      if (toolTrace.length >= MAX_TOTAL_TOOL_CALLS) break;
      const callName = call.name ?? "";
      const callArgs = (call.args ?? {}) as Record<string, unknown>;
      const sig = `${callName}:${JSON.stringify(callArgs)}`;
      if (seenCalls.has(sig)) {
        responseParts.push({
          functionResponse: {
            name: callName,
            response: {
              note: "Duplicate tool call skipped; synthesize final answer from prior tool outputs.",
            },
          },
        });
        continue;
      }
      seenCalls.add(sig);

      const out = executeWhitelistedTool(callName, callArgs, params.analysis);
      toolTrace.push({
        toolName: callName as ToolCallTrace["toolName"],
        args: callArgs,
        ok: out.ok,
        summary: out.summary,
        evidenceIds: out.evidenceIds,
      });
      out.evidenceIds.forEach((id) => evidenceIds.add(id));

      responseParts.push({
        functionResponse: {
          name: callName,
          response: out.data,
        },
      });
    }

    if (responseParts.length === 0) break;
    contents.push({ role: "user", parts: responseParts });
  }

  throw new Error("Exceeded max tool rounds without final answer");
}

function toJsonSchemaLowercase(schema: unknown): unknown {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(toJsonSchemaLowercase);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === "type" && typeof v === "string") {
      out[k] = v.toLowerCase();
    } else {
      out[k] = toJsonSchemaLowercase(v);
    }
  }
  return out;
}

async function runGroqWithTools(params: {
  question: string;
  analysis: EngineAnalysisResult;
}): Promise<{ text: string; toolTrace: ToolCallTrace[]; evidenceIds: string[] }> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error("401 Missing GROQ_API_KEY");

  const toolTrace: ToolCallTrace[] = [];
  const evidenceIds = new Set<string>();
  const seenCalls = new Set<string>();

  const groqTools = GEMINI_TOOLS.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: toJsonSchemaLowercase(t.parameters),
    },
  }));

  const messages: Array<Record<string, unknown>> = [
    { role: "system", content: buildSystemInstruction(params.analysis) },
    { role: "user", content: params.question },
  ];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);

    let res: Response;
    try {
      res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: getGroqModel(),
          messages,
          tools: groqTools,
          tool_choice: "auto",
          temperature: 0.1,
          max_tokens: 1500,
        }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      throw new Error(`${res.status} Groq API error`);
    }

    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id: string;
            function: { name: string; arguments: string };
          }>;
        };
      }>;
    };

    const msg = json.choices?.[0]?.message;
    if (!msg) throw new Error("Empty Groq response");

    const calls = msg.tool_calls;
    if (!calls || calls.length === 0) {
      return {
        text: msg.content ?? "",
        toolTrace,
        evidenceIds: Array.from(evidenceIds),
      };
    }

    messages.push(msg as Record<string, unknown>);
    for (const call of calls) {
      if (toolTrace.length >= MAX_TOTAL_TOOL_CALLS) break;
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(call.function.arguments || "{}");
      } catch {
        parsedArgs = {};
      }
      const sig = `${call.function.name}:${JSON.stringify(parsedArgs)}`;
      if (seenCalls.has(sig)) break;
      seenCalls.add(sig);

      const out = executeWhitelistedTool(call.function.name, parsedArgs, params.analysis);
      toolTrace.push({
        toolName: call.function.name as ToolCallTrace["toolName"],
        args: parsedArgs,
        ok: out.ok,
        summary: out.summary,
        evidenceIds: out.evidenceIds,
      });
      out.evidenceIds.forEach((id) => evidenceIds.add(id));

      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(out.data),
      });
    }
  }

  throw new Error("Groq exceeded max tool rounds");
}

function extractScenarioPatchFromTrace(
  trace: ToolCallTrace[]
): GroundedAiResponse["parsedScenarioPatch"] | undefined {
  for (let i = trace.length - 1; i >= 0; i--) {
    const t = trace[i];
    if (t && t.toolName === "previewScenario" && t.ok) {
      return t.args as GroundedAiResponse["parsedScenarioPatch"];
    }
  }
  return undefined;
}

export async function runAiDecisionAssistant(params: {
  task: AiTaskType;
  question: string;
  analysis: EngineAnalysisResult;
  allowPaidProvider: boolean;
  admissionNote?: string;
}): Promise<GroundedAiResponse> {
  const start = Date.now();
  const { task, question, analysis, allowPaidProvider, admissionNote } = params;

  if (isOutOfScopeClinicalOrExecutionRequest(question)) {
    return buildEngineExplanation({
      task,
      question,
      analysis,
      latencyMs: Date.now() - start,
    });
  }

  if (!allowPaidProvider) {
    return buildEngineExplanation({
      task,
      question,
      analysis,
      latencyMs: Date.now() - start,
      note: admissionNote,
    });
  }

  // 1. Try Gemini Primary
  if (process.env.GEMINI_API_KEY?.trim() && !isCircuitOpen("gemini")) {
    try {
      const res = await runGeminiWithTools({ question, analysis });
      const check = validateGroundedResponse({
        answer: res.text,
        citedFactIds: res.evidenceIds,
        analysis,
        toolTrace: res.toolTrace,
      });
      if (check.valid) {
        recordProviderSuccess("gemini");
        return {
          answer: res.text,
          providerUsed: "gemini",
          modelUsed: getGeminiModel(),
          latencyMs: Date.now() - start,
          revision: analysis.revision,
          evidenceIds: res.evidenceIds,
          toolTrace: res.toolTrace,
          groundingPassed: true,
          limitations: [
            "Simulated network; assistant is read-only and cannot authorize stock movements.",
          ],
          parsedScenarioPatch: extractScenarioPatchFromTrace(res.toolTrace),
        };
      }
    } catch (err) {
      const info = classifyProviderError(err);
      recordProviderFailure("gemini", info.permanent, info.message);
    }
  }

  // 2. Try Groq Fallback
  if (process.env.GROQ_API_KEY?.trim() && !isCircuitOpen("groq")) {
    try {
      const res = await runGroqWithTools({ question, analysis });
      const check = validateGroundedResponse({
        answer: res.text,
        citedFactIds: res.evidenceIds,
        analysis,
        toolTrace: res.toolTrace,
      });
      if (check.valid) {
        recordProviderSuccess("groq");
        return {
          answer: res.text,
          providerUsed: "groq",
          modelUsed: getGroqModel(),
          latencyMs: Date.now() - start,
          revision: analysis.revision,
          evidenceIds: res.evidenceIds,
          toolTrace: res.toolTrace,
          groundingPassed: true,
          limitations: [
            "Simulated network; Groq fallback response; assistant cannot authorize stock movements.",
          ],
          parsedScenarioPatch: extractScenarioPatchFromTrace(res.toolTrace),
        };
      }
    } catch (err) {
      const info = classifyProviderError(err);
      recordProviderFailure("groq", info.permanent, info.message);
    }
  }

  // 3. Deterministic Engine Fallback
  return buildEngineExplanation({
    task,
    question,
    analysis,
    latencyMs: Date.now() - start,
    note: "Providers unavailable, unconfigured, or failed grounding; served deterministic engine explanation.",
  });
}
