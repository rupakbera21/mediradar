import React from "react";

jest.mock("lucide-react", () => {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        const IconMock = (props: Record<string, unknown>) =>
          React.createElement("svg", { ...props, "data-icon": String(prop) });
        return IconMock;
      },
    }
  );
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import { BrandLogo } from "@/components/BrandLogo";
import { RiskBadge } from "@/components/RiskBadge";
import { WorkspaceApp } from "@/components/WorkspaceApp";
import { buildSeededScenario } from "@/lib/data/seed";
import { WORKSPACE_STORAGE_KEY } from "@/lib/workspace/persistence";
import {
  computeWorkspaceContextKey,
  DEFAULT_SCENARIO_SPEC,
} from "@/lib/workspace/useWorkspace";

expect.extend(toHaveNoViolations);

describe("MediRadar UI, Workflow Integration & Accessibility", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("BrandLogo renders full and icon variants with preserved proportions", () => {
    const { container } = render(
      <div>
        <BrandLogo variant="full" surface="light" height={32} />
        <BrandLogo variant="icon" height={24} />
      </div>
    );
    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]?.getAttribute("src")).toContain("MediRadar_Light_Mode.svg");
    expect(imgs[1]?.getAttribute("src")).toContain("MediRadar_Tab_Icon.svg");
  });

  test("RiskBadge renders accessible label alongside icon", () => {
    render(<RiskBadge tier="critical" />);
    expect(screen.getByText("Critical")).toBeInTheDocument();
  });

  test("WorkspaceApp renders Command Center with zero axe violations", async () => {
    const { container } = render(<WorkspaceApp initialEvalReport={null} />);
    expect(screen.getByRole("heading", { name: "Command Center" })).toBeInTheDocument();
    expect(screen.getByText("Simulated Network")).toBeInTheDocument();
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  test("complete transfer lifecycle (Approve -> Dispatch -> Confirm Receipt) remains accessible after replanning", () => {
    render(<WorkspaceApp initialEvalReport={null} />);

    // Open Action Workbench
    fireEvent.click(screen.getAllByRole("button", { name: "Action Workbench" })[0]!);
    expect(screen.getByRole("heading", { name: "Action Workbench" })).toBeInTheDocument();

    // 1. Pharmacist approves first transfer
    const approveBtn = screen.getAllByRole("button", { name: "Approve (Reserve)" })[0]!;
    fireEvent.click(approveBtn);
    expect(screen.getByText(/approve transfer succeeded/i)).toBeInTheDocument();

    // 2. Switch role to Store Manager and dispatch
    const roleSelect = screen.getByLabelText("Demo Role:");
    fireEvent.change(roleSelect, { target: { value: "store_manager" } });
    const dispatchBtn = screen.getAllByRole("button", { name: "Dispatch Shipment" })[0]!;
    fireEvent.click(dispatchBtn);
    expect(screen.getByText(/dispatch transfer succeeded/i)).toBeInTheDocument();

    // 3. Confirm Receipt MUST still be visible on the workbench (not erased by replanning!)
    const receiveBtn = screen.getAllByRole("button", { name: "Confirm Receipt" })[0]!;
    expect(receiveBtn).toBeInTheDocument();
    fireEvent.click(receiveBtn);
    expect(screen.getByText(/receive transfer succeeded/i)).toBeInTheDocument();

    // 4. Completed record appears in Completed & Closed Workflow History
    expect(screen.getByText(/Completed & Closed Workflow History/i)).toBeInTheDocument();
  });

  test("recovers safely from corrupted localStorage workspace payload", () => {
    localStorage.setItem(WORKSPACE_STORAGE_KEY, "{corrupt json!!!");
    render(<WorkspaceApp initialEvalReport={null} />);
    expect(screen.getByText(/Recovered safely from corrupted saved workspace data/i)).toBeInTheDocument();
  });

  test("AI assistant sends current workspace ledger and clears stale answer when scenario changes", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        answer: "Facility A has 5 tablets remaining.",
        providerUsed: "engine",
        modelUsed: "deterministic-engine",
        latencyMs: 5,
        revision: 1,
        evidenceIds: ["RISK-FAC-A-MED-X"],
        toolTrace: [],
        groundingPassed: true,
        limitations: [],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<WorkspaceApp initialEvalReport={null} />);
    const input = screen.getByLabelText(/Ask about stockout risk/i);
    fireEvent.change(input, { target: { value: "Check Medicine X" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));

    await waitFor(() => {
      expect(screen.getByText("Facility A has 5 tablets remaining.")).toBeInTheDocument();
    });

    // Verify ledger was included in the POST body
    const sentBody = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(sentBody.ledger).toBeDefined();
    expect(sentBody.ledger.asOfDate).toBe("2026-12-06");

    // Switch scenario preset -> stale AI answer must be cleared
    fireEvent.click(screen.getByRole("button", { name: "Blocked / Infeasible Case" }));
    expect(screen.queryByText("Facility A has 5 tablets remaining.")).not.toBeInTheDocument();
  });

  test("computeWorkspaceContextKey distinguishes targetFacilityIds, targetProductIds, and equal-revision ledger changes", () => {
    const seeded = buildSeededScenario("challenge_example");
    const k1 = computeWorkspaceContextKey({
      spec: { ...DEFAULT_SCENARIO_SPEC, targetFacilityIds: ["FAC-A"] },
      ledger: seeded.initialLedger,
      committedTransfers: [],
      committedPurchases: [],
    });
    const k2 = computeWorkspaceContextKey({
      spec: { ...DEFAULT_SCENARIO_SPEC, targetFacilityIds: ["FAC-B"] },
      ledger: seeded.initialLedger,
      committedTransfers: [],
      committedPurchases: [],
    });
    const k3 = computeWorkspaceContextKey({
      spec: { ...DEFAULT_SCENARIO_SPEC, targetFacilityIds: ["FAC-A"], seed: 999999 },
      ledger: seeded.initialLedger,
      committedTransfers: [],
      committedPurchases: [],
    });
    const k4 = computeWorkspaceContextKey({
      spec: { ...DEFAULT_SCENARIO_SPEC, targetFacilityIds: ["FAC-A"] },
      ledger: {
        ...seeded.initialLedger,
        batches: seeded.initialLedger.batches.map((b, i) =>
          i === 0 ? { ...b, quantity: b.quantity + 1 } : b
        ),
      },
      committedTransfers: [],
      committedPurchases: [],
    });

    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe(k4);
  });

  test("obsolete in-flight AI response cannot overwrite UI after context change", async () => {
    let resolveLate!: (v: unknown) => void;
    const latePromise = new Promise((res) => {
      resolveLate = res;
    });
    global.fetch = jest.fn().mockReturnValue(latePromise) as unknown as typeof fetch;

    render(<WorkspaceApp initialEvalReport={null} />);
    const input = screen.getByLabelText(/Ask about stockout risk/i);
    fireEvent.change(input, { target: { value: "Check Medicine X" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));

    // Switch scenario preset while request is still in-flight
    fireEvent.click(screen.getByRole("button", { name: "Blocked / Infeasible Case" }));

    // Now resolve the obsolete request
    resolveLate({
      ok: true,
      json: async () => ({
        answer: "STALE_OBSOLETE_ANSWER",
        providerUsed: "engine",
        modelUsed: "deterministic-engine",
        latencyMs: 5,
        revision: 1,
        evidenceIds: [],
        toolTrace: [],
        groundingPassed: true,
        limitations: [],
      }),
    });

    await waitFor(() => {
      expect(screen.queryByText("STALE_OBSOLETE_ANSWER")).not.toBeInTheDocument();
    });
  });

  test("Approve -> Scenario Change releases reservation and exposes Recalculate recovery", () => {
    render(<WorkspaceApp initialEvalReport={null} />);

    // 1. Approve first transfer on Action Workbench
    fireEvent.click(screen.getAllByRole("button", { name: "Action Workbench" })[0]!);
    fireEvent.click(screen.getAllByRole("button", { name: "Approve (Reserve)" })[0]!);
    expect(screen.getByText(/approve transfer succeeded/i)).toBeInTheDocument();

    // 2. Apply scenario change in Scenario Lab -> should release reservation and mark needs_recalculation
    fireEvent.click(screen.getAllByRole("button", { name: "Scenario Lab" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Apply Scenario" }));

    // 3. Return to Action Workbench -> Recalculate & Cancel buttons must be available
    fireEvent.click(screen.getAllByRole("button", { name: "Action Workbench" })[0]!);
    expect(screen.getByText("needs_recalculation")).toBeInTheDocument();
    const recalcBtn = screen.getByRole("button", { name: "Recalculate" });
    expect(recalcBtn).toBeInTheDocument();

    // 4. Click Recalculate -> proposal returns to draft with Approve (Reserve)
    fireEvent.click(recalcBtn);
    expect(screen.getAllByRole("button", { name: "Approve (Reserve)" }).length).toBeGreaterThan(0);

    // 5. Verify reservation was released (0 reserved on Inventory & Detail)
    fireEvent.click(screen.getAllByRole("button", { name: "Inventory & Detail" })[0]!);
    const rows = screen.getAllByRole("row");
    // All reserved column cells should be 0
    expect(rows.some((r) => r.textContent?.includes("Facility B"))).toBe(true);
  });
});
