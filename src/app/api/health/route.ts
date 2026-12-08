import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * Returns minimal boolean readiness flags for Gemini, Groq, and Upstash Redis
 * without exposing credentials, inventory payloads, or stack details.
 */
export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      service: "mediradar",
      mode: "simulated",
      readiness: {
        geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
        groqConfigured: Boolean(process.env.GROQ_API_KEY?.trim()),
        redisConfigured: Boolean(
          process.env.UPSTASH_REDIS_REST_URL?.trim() &&
            process.env.UPSTASH_REDIS_REST_TOKEN?.trim()
        ),
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
