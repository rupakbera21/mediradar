/**
 * Minimal smoke check for local readiness without printing secrets.
 */
async function main() {
  const baseUrl = process.env.MEDIRADAR_URL || "http://127.0.0.1:3000";
  const res = await fetch(`${baseUrl}/api/health`);
  const json = await res.json();
  console.log("Health check:", res.status, json);
}

main().catch((err) => {
  console.error("Smoke check failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
