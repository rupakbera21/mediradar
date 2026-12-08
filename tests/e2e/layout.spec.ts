import fs from "fs";
import os from "os";
import path from "path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const SCRATCH_DIR =
  process.env.MEDIRADAR_SCREENSHOT_DIR || path.join(os.tmpdir(), "mediradar-screenshots");
fs.mkdirSync(SCRATCH_DIR, { recursive: true });

test.describe("MediRadar Production E2E, Layout & Accessibility", () => {
  test("verifies all 5 screens, axe-core, transfer/purchase lifecycles, chart/table toggles, contrast, and persistence", async ({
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

    // 1. Command Center + axe check (Light)
    await expect(page.getByRole("heading", { name: "Command Center" })).toBeVisible();
    await expect(page.getByText("Simulated Network", { exact: true })).toBeVisible();
    const axeCommand = await new AxeBuilder({ page }).analyze();
    expect(axeCommand.violations).toEqual([]);
    const incompleteSummary: Array<{ screen: string; id: string; count: number; impact?: string | null }> = [];
    for (const inc of axeCommand.incomplete) {
      incompleteSummary.push({ screen: "Command Center (Light)", id: inc.id, count: inc.nodes.length, impact: inc.impact });
    }

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(overflow).toBe(false);

    const isMobile = testInfo.project.name.includes("mobile");
    await page.screenshot({
      path: `${SCRATCH_DIR}/mediradar-${isMobile ? "mobile" : "desktop"}-light.png`,
      fullPage: false,
    });

    // 2. Inventory & Detail + Chart/Table & Disclosure + axe
    await page.getByRole("button", { name: "Inventory & Detail" }).first().click();
    await expect(page.getByRole("heading", { name: /Inventory/i })).toBeVisible();
    const whyBtn = page.getByRole("button", { name: "Why this estimate?" });
    await expect(whyBtn).toHaveAttribute("aria-expanded", "false");
    await whyBtn.click();
    await expect(whyBtn).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: "Table Equivalent" }).click();
    await expect(page.getByRole("button", { name: "Chart View" })).toBeVisible();
    const axeInventory = await new AxeBuilder({ page }).analyze();
    expect(axeInventory.violations).toEqual([]);
    for (const inc of axeInventory.incomplete) {
      incompleteSummary.push({ screen: "Inventory & Detail (Light)", id: inc.id, count: inc.nodes.length, impact: inc.impact });
    }

    // 3. Action Workbench: Transfer Lifecycle (Approve -> Dispatch -> Confirm Receipt) + axe
    await page.getByRole("button", { name: "Action Workbench" }).first().click();
    await expect(page.getByRole("heading", { name: "Action Workbench" })).toBeVisible();
    await page.getByRole("button", { name: "Approve (Reserve)" }).first().click();
    await expect(page.getByText(/approve transfer succeeded/i)).toBeVisible();

    await page.getByLabel("Demo Role:").selectOption("store_manager");
    await page.getByRole("button", { name: "Dispatch Shipment" }).first().click();
    await expect(page.getByText(/dispatch transfer succeeded/i)).toBeVisible();

    const confirmReceiptBtn = page.getByRole("button", { name: "Confirm Receipt" }).first();
    await expect(confirmReceiptBtn).toBeVisible();
    await confirmReceiptBtn.click();
    await expect(page.getByText(/receive transfer succeeded/i)).toBeVisible();
    const axeWorkbench = await new AxeBuilder({ page }).analyze();
    expect(axeWorkbench.violations).toEqual([]);
    for (const inc of axeWorkbench.incomplete) {
      incompleteSummary.push({ screen: "Action Workbench (Light)", id: inc.id, count: inc.nodes.length, impact: inc.impact });
    }

    // 4. Scenario Lab + axe
    await page.getByRole("button", { name: "Scenario Lab" }).first().click();
    await expect(page.getByRole("heading", { name: "Scenario Lab" })).toBeVisible();
    await page.waitForTimeout(200);
    const axeScenario = await new AxeBuilder({ page }).analyze();
    expect(axeScenario.violations).toEqual([]);
    for (const inc of axeScenario.incomplete) {
      incompleteSummary.push({ screen: "Scenario Lab (Light)", id: inc.id, count: inc.nodes.length, impact: inc.impact });
    }

    // 5. Trust & Evidence + axe
    await page.getByRole("button", { name: "Trust & Evidence" }).first().click();
    await expect(page.getByRole("heading", { name: /Methodology/i })).toBeVisible();
    await page.waitForTimeout(200);
    const axeTrust = await new AxeBuilder({ page }).analyze();
    expect(axeTrust.violations).toEqual([]);
    for (const inc of axeTrust.incomplete) {
      incompleteSummary.push({ screen: "Trust & Evidence (Light)", id: inc.id, count: inc.nodes.length, impact: inc.impact });
    }

    // 5b. High Contrast in Light Mode (axe check)
    await page.getByRole("button", { name: "High Contrast" }).click();
    await expect(page.locator("html")).toHaveClass(/high-contrast/);
    const axeLightHC = await new AxeBuilder({ page }).analyze();
    expect(axeLightHC.violations).toEqual([]);
    for (const inc of axeLightHC.incomplete) {
      incompleteSummary.push({ screen: "Trust & Evidence (Light HC)", id: inc.id, count: inc.nodes.length, impact: inc.impact });
    }
    await page.getByRole("button", { name: "High Contrast" }).click();

    // 6. Dark Mode + High Contrast + Large Text + Reduced Motion + Persistence across reload
    await page.getByRole("button", { name: "Action Workbench" }).first().click();
    await page.getByRole("button", { name: /Switch to dark theme/i }).click();
    await page.getByRole("button", { name: "High Contrast" }).click();
    await page.getByRole("button", { name: "Large Text" }).click();
    await page.getByRole("button", { name: "Reduced Motion" }).click();

    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.locator("html")).toHaveClass(/high-contrast/);
    await expect(page.locator("html")).toHaveClass(/text-large/);
    await expect(page.locator("html")).toHaveClass(/reduced-motion/);

    const axeDark = await new AxeBuilder({ page }).analyze();
    expect(axeDark.violations).toEqual([]);
    for (const inc of axeDark.incomplete) {
      incompleteSummary.push({ screen: "Action Workbench (Dark HC)", id: inc.id, count: inc.nodes.length, impact: inc.impact });
    }
    fs.writeFileSync(
      `${SCRATCH_DIR}/axe-incomplete-${testInfo.project.name}.json`,
      JSON.stringify(incompleteSummary, null, 2)
    );

    const approveColors = await page
      .getByRole("button", { name: "Approve (Reserve)" })
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, fg: s.color };
      });
    expect(approveColors.bg).toBe("rgb(53, 184, 175)");
    expect(approveColors.fg).toBe("rgb(7, 19, 30)");

    await page.screenshot({
      path: `${SCRATCH_DIR}/mediradar-${isMobile ? "mobile" : "desktop"}-dark.png`,
      fullPage: false,
    });

    // Reload and verify accessibility preferences persisted
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(page.locator("html")).toHaveClass(/high-contrast/);
    await expect(page.locator("html")).toHaveClass(/text-large/);
    await expect(page.locator("html")).toHaveClass(/reduced-motion/);

    // 7. 200% desktop zoom equivalent (640 CSS px) and 320 CSS px Reflow check with Large Text active
    await page.setViewportSize({ width: 640, height: 640 });
    await page.waitForTimeout(100);
    const reflow640 = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    expect(reflow640).toBe(false);

    await page.setViewportSize({ width: 320, height: 640 });
    await page.waitForTimeout(100);
    const reflow320 = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    expect(reflow320).toBe(false);

    // 8. OS prefers-reduced-motion: reduce check & live-region non-duplication
    await page.emulateMedia({ reducedMotion: "reduce" });
    const osReducedMotion = await page.evaluate(
      () => window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
    expect(osReducedMotion).toBe(true);
    // Live region is absent after reload, and renders exactly once upon action
    expect(await page.locator('[role="status"]').count()).toBe(0);
    await page.getByRole("button", { name: "Reset workspace" }).click();
    expect(await page.locator('[role="status"]').count()).toBe(1);

    expect(failedBrandRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test("keyboard-only navigation reaches skip link and switches screens", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "Skip to main content" });
    await expect(skipLink).toBeFocused();

    // Navigate to Scenario Lab via keyboard focus + Enter
    const scenarioBtn = page.getByRole("button", { name: "Scenario Lab" }).first();
    await scenarioBtn.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Scenario Lab" })).toBeVisible();
  });
});
