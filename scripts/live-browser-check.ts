import fs from "fs";
import os from "os";
import path from "path";
import { chromium } from "playwright";

const SCRATCH_DIR =
  process.env.MEDIRADAR_SCREENSHOT_DIR || path.join(os.tmpdir(), "mediradar-screenshots");
fs.mkdirSync(SCRATCH_DIR, { recursive: true });

async function askAndCheck(
  page: import("playwright").Page,
  question: string,
  expectScenarioButton = false
) {
  const input = page.getByLabel(/Ask about stockout risk/i);
  await input.fill(question);
  await page.getByRole("button", { name: "Ask", exact: true }).click();

  // Wait for provider response footer to appear
  const footer = page.getByText(/Gemini response|Groq fallback|Engine explanation/);
  await footer.waitFor({ state: "visible", timeout: 25000 });
  const footerText = await footer.textContent();

  // Expand tool trace
  const traceBtn = page.getByRole("button", { name: /How this was answered/i });
  await traceBtn.click();

  if (expectScenarioButton) {
    await page.getByRole("button", { name: "Apply to Scenario Lab" }).waitFor({
      state: "visible",
      timeout: 5000,
    });
  }

  console.log(`Q: "${question}" -> ${footerText?.trim()}`);
}

async function main() {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

  await page.goto("http://127.0.0.1:4100", { waitUntil: "networkidle" });

  await askAndCheck(page, "Which facilities may run out of Medicine X before their next delivery?");
  await askAndCheck(page, "Why is Facility A at risk?");

  // Switch to Blocked / Infeasible Case to ask why a donor was rejected
  await page.getByRole("button", { name: "Blocked / Infeasible Case" }).click();
  await askAndCheck(page, "Why was a donor rejected?");

  // Switch back to Challenge Example and test scenario preview
  await page.getByRole("button", { name: "Challenge Example (3×3)" }).click();
  await askAndCheck(page, "What if the supplier is seven days late?", true);

  await page.screenshot({
    path: `${SCRATCH_DIR}/mediradar-live-ai-browser.png`,
    fullPage: false,
  });

  // Test error state clears stale success response when /api/ai fails
  await page.route("**/api/ai", (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"Injected 500"}' })
  );
  await page.getByLabel(/Ask about stockout risk/i).fill("Test error state");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByRole("alert").waitFor({ state: "visible", timeout: 5000 });
  const staleVisible = await page
    .getByText(/Gemini response|Groq fallback|Engine explanation/)
    .isVisible()
    .catch(() => false);
  console.log("Stale response visible after error (must be false):", staleVisible);
  if (staleVisible) {
    throw new Error("Stale success response remained visible after API error!");
  }

  await browser.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
