"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Send, ShieldCheck, Wrench } from "lucide-react";
import type { PurchaseProposal, ScenarioSpec, TransferProposal } from "@/types/domain";
import type { GroundedAiResponse } from "@/lib/ai/grounding";
import type { LedgerState } from "@/lib/inventory/ledger";

interface AiAssistantPanelProps {
  spec: ScenarioSpec;
  ledger: LedgerState;
  committedTransfers: TransferProposal[];
  committedPurchases: PurchaseProposal[];
  contextKey: string;
  onApplyScenarioPatch: (patch: Partial<ScenarioSpec>, expectedContextKey: string) => void;
}

const SUGGESTED_QUESTIONS = [
  "Which facilities may run out of Medicine X before their next delivery?",
  "Why is Facility A at risk when the district has stock?",
  "Why did you reject Facility C as a donor?",
  "What if the supplier is 7 days late?",
  "What happens if ORS demand doubles in the selected facilities?",
];

/** Context-aware, read-only AI decision intelligence panel with abort-safe async handling and tool trace. */
export function AiAssistantPanel({
  spec,
  ledger,
  committedTransfers,
  committedPurchases,
  contextKey,
  onApplyScenarioPatch,
}: AiAssistantPanelProps) {
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<GroundedAiResponse | null>(null);
  const [responseContextKey, setResponseContextKey] = useState<string | null>(null);
  const [showTrace, setShowTrace] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const activeContextRef = useRef(contextKey);
  const requestIdRef = useRef(0);
  activeContextRef.current = contextKey;

  // Abort in-flight requests and clear stale answers when workspace context changes
  useEffect(() => {
    requestIdRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setLoading(false);
    setResponse(null);
    setResponseContextKey(null);
    setError(null);
  }, [contextKey]);

  async function askAssistant(q: string) {
    const trimmed = q.trim();
    if (!trimmed) return;

    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const requestContextKey = contextKey;
    const myRequestId = ++requestIdRef.current;

    setLoading(true);
    setError(null);
    setResponse(null);
    setResponseContextKey(null);

    const task =
      trimmed.toLowerCase().includes("what if") ||
      trimmed.toLowerCase().includes("what happens")
        ? "parseScenario"
        : "askInventory";

    try {
      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          task,
          question: trimmed,
          spec,
          ledger,
          committedTransfers,
          committedPurchases,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Request failed (${res.status})`);
      }
      const data = (await res.json()) as GroundedAiResponse;
      // Ignore obsolete responses if workspace context changed or a newer request started
      if (myRequestId !== requestIdRef.current || activeContextRef.current !== requestContextKey) {
        return;
      }
      setResponse(data);
      setResponseContextKey(requestContextKey);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return;
      }
      if (myRequestId !== requestIdRef.current || activeContextRef.current !== requestContextKey) {
        return;
      }
      setError(err instanceof Error ? err.message : "Assistant request failed");
    } finally {
      if (myRequestId === requestIdRef.current && abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }

  const isCurrentContext = responseContextKey === contextKey;

  return (
    <section
      aria-label="AI Decision Intelligence Assistant"
      className="flex flex-col rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] p-4"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-default)] pb-2.5">
        <div>
          <h2 className="text-sm font-semibold">Decision Intelligence Assistant</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Read-only grounded explanations &amp; scenario previews. Cannot authorize movements.
          </p>
        </div>
        <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--brand-teal)]" aria-hidden="true" />
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {SUGGESTED_QUESTIONS.map((sq) => (
          <button
            key={sq}
            type="button"
            disabled={loading}
            onClick={() => {
              setQuestion(sq);
              void askAssistant(sq);
            }}
            className="rounded border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2 py-1 text-left text-xs text-[var(--text-primary)] hover:border-[var(--brand-teal)] disabled:opacity-50"
          >
            {sq}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void askAssistant(question);
        }}
        className="mt-3 flex gap-2"
      >
        <label htmlFor="ai-question-input" className="sr-only">
          Ask about stockout risk, expiry, transfers, or scenarios
        </label>
        <input
          id="ai-question-input"
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about stock, expiry, or what-if scenarios..."
          maxLength={500}
          className="min-w-0 flex-1 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] px-3 py-1.5 text-sm"
        />
        <button
          type="submit"
          disabled={loading || question.trim().length < 2}
          className="inline-flex items-center gap-1.5 rounded bg-[var(--btn-primary-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{loading ? "Analyzing..." : "Ask"}</span>
        </button>
      </form>

      <div aria-live="polite" className="sr-only">
        {loading ? "Analyzing inventory context..." : response ? "Assistant response ready." : ""}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 rounded border border-[var(--status-crit)] bg-[var(--status-crit-bg)] p-2.5 text-xs text-[var(--status-crit)]"
        >
          {error}
        </div>
      )}

      {response && (
        <div className="mt-3 space-y-2.5 rounded border border-[var(--border-default)] bg-[var(--bg-canvas)] p-3">
          <div className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--text-primary)]">
            {response.answer}
          </div>

          {response.parsedScenarioPatch && isCurrentContext && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--brand-teal)] bg-[var(--bg-surface)] p-2 text-xs">
              <span>
                Previewed scenario: demand x{response.parsedScenarioPatch.demandMultiplier ?? 1},
                supplier delay +{response.parsedScenarioPatch.supplierDelayDays ?? 0}d
              </span>
              <button
                type="button"
                onClick={() =>
                  onApplyScenarioPatch(response.parsedScenarioPatch!, responseContextKey!)
                }
                className="rounded bg-[var(--btn-primary-bg)] px-2.5 py-1 font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)]"
              >
                Apply to Scenario Lab
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] pt-2 text-[11px] text-[var(--text-secondary)]">
            <span>
              {response.providerUsed === "gemini"
                ? `Gemini response (${response.modelUsed})`
                : response.providerUsed === "groq"
                  ? `Groq fallback (${response.modelUsed})`
                  : "Engine explanation (deterministic)"}
              {" · "}
              <span className="font-mono-tabular">{response.latencyMs} ms</span>
              {" · "}
              Rev <span className="font-mono-tabular">{response.revision}</span>
            </span>

            <button
              type="button"
              aria-expanded={showTrace}
              aria-controls="ai-tool-trace-panel"
              onClick={() => setShowTrace((s) => !s)}
              className="inline-flex items-center gap-1 font-medium text-[var(--brand-teal)] hover:underline"
            >
              <Wrench className="h-3 w-3" aria-hidden="true" />
              <span>How this was answered ({response.toolTrace.length} tools)</span>
              {showTrace ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          </div>

          {showTrace && (
            <div
              id="ai-tool-trace-panel"
              className="space-y-1.5 border-t border-[var(--border-default)] pt-2 text-xs"
            >
              {response.toolTrace.map((t, i) => (
                <div
                  key={`${t.toolName}-${i}`}
                  className="rounded border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
                >
                  <div className="font-mono-tabular font-semibold">
                    {t.toolName}({JSON.stringify(t.args)})
                  </div>
                  <div className="mt-0.5 text-[var(--text-secondary)]">{t.summary}</div>
                </div>
              ))}
              {response.groundingNote && (
                <p className="text-[11px] text-[var(--text-secondary)]">{response.groundingNote}</p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
