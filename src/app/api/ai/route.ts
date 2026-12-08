import { NextResponse } from "next/server";
import { z } from "zod";
import { runAiDecisionAssistant } from "@/lib/ai/providers";
import { runSupplyAnalysis } from "@/lib/planning/engine";
import {
  admitPaidProviderCall,
  readBoundedJsonBody,
  withLocalInflightSlot,
} from "@/lib/server/admission";
import {
  LedgerStateSchema,
  PurchaseProposalSchema,
  ScenarioSpecSchema,
  TransferProposalSchema,
} from "@/types/domain";

export const runtime = "nodejs";

const AiRequestSchema = z
  .object({
    task: z.enum(["explainRisk", "askInventory", "parseScenario", "draftProposal"]),
    question: z.string().min(2).max(500),
    spec: ScenarioSpecSchema,
    ledger: LedgerStateSchema.optional(),
    committedTransfers: z.array(TransferProposalSchema).max(100).optional(),
    committedPurchases: z.array(PurchaseProposalSchema).max(100).optional(),
  })
  .strict();

/**
 * Executes a bounded, quota-admitted AI decision-support request against
 * the current workspace scenario and ledger snapshot using read-only tools.
 */
export async function POST(request: Request) {
  const bodyRes = await readBoundedJsonBody(request, 256 * 1024);
  if (!bodyRes.ok) {
    return NextResponse.json({ error: bodyRes.error }, { status: bodyRes.status });
  }

  const parsed = AiRequestSchema.safeParse(bodyRes.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid AI request", details: parsed.error.issues.slice(0, 5) },
      { status: 400 }
    );
  }

  const { task, question, spec, ledger, committedTransfers, committedPurchases } = parsed.data;
  const clientIp =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local-demo";

  const admission = await admitPaidProviderCall(clientIp);
  const baseAnalysis = runSupplyAnalysis(spec, ledger);

  // Merge active committed workflow records into analysis context so getProposal sees them
  const mergedTransfers = committedTransfers
    ? [
        ...committedTransfers,
        ...baseAnalysis.transferProposals.filter(
          (t) => !committedTransfers.some((ct) => ct.id === t.id)
        ),
      ]
    : baseAnalysis.transferProposals;

  const mergedPurchases = committedPurchases
    ? [
        ...committedPurchases,
        ...baseAnalysis.purchaseProposals.filter(
          (p) => !committedPurchases.some((cp) => cp.id === p.id)
        ),
      ]
    : baseAnalysis.purchaseProposals;

  const analysis = {
    ...baseAnalysis,
    transferProposals: mergedTransfers,
    purchaseProposals: mergedPurchases,
  };

  const aiResponse = await withLocalInflightSlot(() =>
    runAiDecisionAssistant({
      task,
      question,
      analysis,
      allowPaidProvider: admission.allowed,
      admissionNote: admission.reason,
    })
  );

  return NextResponse.json(aiResponse, {
    status: 200,
    headers: {
      "Cache-Control": "private, no-store",
    },
  });
}
