import { expect, test } from "@playwright/test";

const SCRATCH_DIR =
  "C:/Users/RUPAK/.gemini/antigravity/brain/197cb776-d64a-42f5-b9f0-8fa3844c783e/scratch";

test.describe("MediRadar Production E2E & Layout", () => {
  test("loads challenge example, verifies brand assets, workflow, themes, and responsive layout", async ({
    page,
  }, testInfo) => {
    const failedBrandRequests: string[] = [];
    const consoleErrors: string[] = [];

    page.on("response", (res) => {
      if (res.url().includes("/brand/mediradar/") && res.status() >= 400) {
        failedBrandRequests.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto("/", { waitUntil: "networkidle" });

    // 1. Check heading & simulated network notice
    await expect(page.getByRole("heading", { name: "Command Center" })).toBeVisible();
    await expect(page.getByText("Simulated Network", { exact: true })).toBeVisible();

    // 2. Check no horizontal overflow
    const overflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth + 1;
    });
    expect(overflow).toBe(false);

    // 3. Verify brand assets loaded cleanly (no 404s)
    expect(failedBrandRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);

    // Capture Light Mode screenshot
    const isMobile = testInfo.project.name.includes("mobile");
    await page.screenshot({
      path: `${SCRATCH_DIR}/mediradar-${isMobile ? "mobile" : "desktop"}-light.png`,
      fullPage: false,
    });

    // 4. Switch to Action Workbench and approve transfer
    await page.getByRole("button", { name: "Action Workbench" }).first().click();
    await expect(page.getByRole("heading", { name: "Action Workbench" })).toBeVisible();

    const approveBtn = page.getByRole("button", { name: "Approve (Reserve)" }).first();
    await expect(approveBtn).toBeVisible();
    await approveBtn.click();
    await expect(page.getByText(/approve transfer succeeded/i)).toBeVisible();

    // 5. Toggle Dark Mode & capture screenshot
    await page.getByRole("button", { name: /Switch to dark theme/i }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.screenshot({
      path: `${SCRATCH_DIR}/mediradar-${isMobile ? "mobile" : "desktop"}-dark.png`,
      fullPage: false,
    });
  });
});
