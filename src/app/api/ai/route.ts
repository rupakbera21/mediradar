import { NextResponse } from "next/server";
import { z } from "zod";
import { runAiDecisionAssistant } from "@/lib/ai/providers";
import { runSupplyAnalysis } from "@/lib/planning/engine";
import {
  admitPaidProviderCall,
  readBoundedJsonBody,
  withLocalInflightSlot,
} from "@/lib/server/admission";
import { ScenarioSpecSchema } from "@/types/domain";

export const runtime = "nodejs";

const AiRequestSchema = z
  .object({
    task: z.enum(["explainRisk", "askInventory", "parseScenario", "draftProposal"]),
    question: z.string().min(2).max(500),
    spec: ScenarioSpecSchema,
  })
  .strict();

export async function POST(request: Request) {
  const bodyRes = await readBoundedJsonBody(request, 32 * 1024);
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

  const { task, question, spec } = parsed.data;
  const clientIp =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local-demo";

  const admission = await admitPaidProviderCall(clientIp);
  const analysis = runSupplyAnalysis(spec);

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
