import fs from "fs";
import os from "os";
import path from "path";
import { expect, test } from "@playwright/test";

const SCRATCH_DIR =
  process.env.MEDIRADAR_SCREENSHOT_DIR || path.join(os.tmpdir(), "mediradar-screenshots");
fs.mkdirSync(SCRATCH_DIR, { recursive: true });

test.describe("MediRadar Production E2E & Layout", () => {
  test("verifies full transfer lifecycle, all 5 screens, brand assets, themes, contrast, and responsive layout", async ({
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

    // 1. Command Center & exact challenge notice
    await expect(page.getByRole("heading", { name: "Command Center" })).toBeVisible();
    await expect(page.getByText("Simulated Network", { exact: true })).toBeVisible();

    // 2. Check no horizontal overflow
    const overflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth + 1;
    });
    expect(overflow).toBe(false);
    expect(failedBrandRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);

    const isMobile = testInfo.project.name.includes("mobile");
    await page.screenshot({
      path: `${SCRATCH_DIR}/mediradar-${isMobile ? "mobile" : "desktop"}-light.png`,
      fullPage: false,
    });

    // 3. Complete Transfer Lifecycle: Approve -> Dispatch -> Confirm Receipt
    await page.getByRole("button", { name: "Action Workbench" }).first().click();
    await expect(page.getByRole("heading", { name: "Action Workbench" })).toBeVisible();

    await page.getByRole("button", { name: "Approve (Reserve)" }).first().click();
    await expect(page.getByText(/approve transfer succeeded/i)).toBeVisible();

    await page.getByLabel("Demo Role:").selectOption("store_manager");
    await page.getByRole("button", { name: "Dispatch Shipment" }).first().click();
    await expect(page.getByText(/dispatch transfer succeeded/i)).toBeVisible();

    // Confirm Receipt must remain accessible after dispatch!
    const confirmReceiptBtn = page.getByRole("button", { name: "Confirm Receipt" }).first();
    await expect(confirmReceiptBtn).toBeVisible();
    await confirmReceiptBtn.click();
    await expect(page.getByText(/receive transfer succeeded/i)).toBeVisible();

    // 4. Visit Inventory & Detail, Scenario Lab, and Trust & Evidence
    await page.getByRole("button", { name: "Inventory & Detail" }).first().click();
    await expect(page.getByRole("heading", { name: /Inventory/i })).toBeVisible();

    await page.getByRole("button", { name: "Scenario Lab" }).first().click();
    await expect(page.getByRole("heading", { name: "Scenario Lab" })).toBeVisible();

    await page.getByRole("button", { name: "Trust & Evidence" }).first().click();
    await expect(page.getByRole("heading", { name: /Methodology/i })).toBeVisible();

    // 5. Toggle Dark Mode & verify button contrast token is dark ink on #35B8AF (8.5:1)
    await page.getByRole("button", { name: "Action Workbench" }).first().click();
    await page.getByRole("button", { name: /Switch to dark theme/i }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);

    const approveColors = await page
      .getByRole("button", { name: "Approve (Reserve)" })
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, fg: s.color };
      });
    // Dark mode primary button uses #35b8af bg (rgb(53, 184, 175)) and #07131e fg (rgb(7, 19, 30))
    expect(approveColors.bg).toBe("rgb(53, 184, 175)");
    expect(approveColors.fg).toBe("rgb(7, 19, 30)");

    await page.screenshot({
      path: `${SCRATCH_DIR}/mediradar-${isMobile ? "mobile" : "desktop"}-dark.png`,
      fullPage: false,
    });
  });
});
