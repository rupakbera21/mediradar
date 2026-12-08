import { buildSeededScenario } from "@/lib/data/seed";
import { addDays, parseDateOnly } from "@/lib/inventory/date";
import {
  advanceLedgerDays,
  getBatchAvailableToPromise,
  getEligibleFefoBatches,
  isBatchEligibleForDate,
  type LedgerState,
  stepLedgerOneDay,
  verifyConservationInvariant,
} from "@/lib/inventory/ledger";
import {
  assertWholeNonNegative,
  assertWholePositive,
  packsToBaseUnits,
  roundUpToPacks,
} from "@/lib/inventory/units";
import {
  revalidateEditedTransferProposal,
  transitionPurchaseProposal,
  transitionTransferProposal,
} from "@/lib/inventory/workflow";
import { runSupplyAnalysis } from "@/lib/planning/engine";
import {
  clearWorkspaceStorage,
  loadWorkspaceFromStorage,
  saveWorkspaceToStorage,
  WORKSPACE_STORAGE_KEY,
} from "@/lib/workspace/persistence";
import { DEFAULT_SCENARIO_SPEC } from "@/lib/workspace/useWorkspace";

describe("Inventory, Date, Units, Workflow & Persistence Full Branch Coverage", () => {
  test("date.ts and units.ts validate invalid inputs and pack conversions", () => {
    expect(() => parseDateOnly("2026-12")).toThrow(/Invalid DateOnly/);
    expect(() => parseDateOnly("2026-xx-01")).toThrow(/Invalid DateOnly/);
    expect(() => addDays("2026-12-06", 1.5)).toThrow(/integer days/);

    expect(assertWholeNonNegative(0, "q")).toBe(0);
    expect(() => assertWholeNonNegative(-1, "q")).toThrow();
    expect(() => assertWholeNonNegative(1.5, "q")).toThrow();

    expect(assertWholePositive(5, "q")).toBe(5);
    expect(() => assertWholePositive(0, "q")).toThrow();

    const prod = buildSeededScenario("challenge_example").products[0]!;
    expect(packsToBaseUnits(3, prod)).toBe(3 * prod.packSize);
    expect(roundUpToPacks(0, prod)).toEqual({ packs: 0, units: 0 });
    expect(roundUpToPacks(3, prod, false)).toEqual({ packs: 1, units: prod.packSize });
  });

  test("ledger.ts handles supplier arrivals, in-transit receipts, expired-on-arrival, adjustments, and violations", () => {
    const seeded = buildSeededScenario("challenge_example");
    const ledger = seeded.initialLedger;

    // Add an in-transit shipment arriving tomorrow, and one arriving tomorrow already expired
    const nextDay = addDays(ledger.asOfDate, 1);
    const withTransit = {
      ...ledger,
      inTransit: [
        {
          id: "TRN-OK",
          proposalId: "P-OK",
          donorFacilityId: "FAC-B",
          recipientFacilityId: "FAC-A",
          productId: "MED-X",
          batchId: "BX-B2",
          quantity: 5,
          dispatchedDate: ledger.asOfDate,
          expectedArrivalDate: nextDay,
          expiryDate: addDays(nextDay, 30),
        },
        {
          id: "TRN-EXP",
          proposalId: "P-EXP",
          donorFacilityId: "FAC-B",
          recipientFacilityId: "FAC-A",
          productId: "MED-X",
          batchId: "BX-B1-EXP",
          quantity: 5,
          dispatchedDate: ledger.asOfDate,
          expectedArrivalDate: nextDay,
          expiryDate: nextDay, // expires on arrival!
        },
        {
          id: "TRN-LATER",
          proposalId: "P-LATER",
          donorFacilityId: "FAC-B",
          recipientFacilityId: "FAC-C",
          productId: "MED-X",
          batchId: "BX-B2",
          quantity: 5,
          dispatchedDate: ledger.asOfDate,
          expectedArrivalDate: addDays(nextDay, 5),
          expiryDate: addDays(nextDay, 30),
        },
      ],
    };

    const stepped = stepLedgerOneDay(withTransit, { "FAC-A::MED-X": 0 });
    expect(stepped.inTransit).toHaveLength(1);
    expect(stepped.batches.some((b) => b.id === "BX-B2-TO-FAC-A" && b.status === "available")).toBe(
      true
    );
    expect(stepped.batches.some((b) => b.id === "BX-B1-EXP-TO-FAC-A" && b.status === "expired")).toBe(
      true
    );

    // Advance 10 days so PO-EXT-101 arrives
    const after10 = advanceLedgerDays(ledger, 10, () => ({}));
    expect(after10.supplierOrders.find((o) => o.id === "PO-EXT-101")?.status).toBe("received");
    expect(verifyConservationInvariant(after10, seeded.products).valid).toBe(true);

    // Positive & negative adjustments + violation check
    const withAdj = {
      ...ledger,
      events: [
        ...ledger.events,
        {
          eventId: "adj-pos",
          date: ledger.asOfDate,
          type: "positive_adjustment" as const,
          facilityId: "FAC-A",
          productId: "MED-X",
          batchId: "BX-A1",
          quantity: 2,
        },
        {
          eventId: "adj-neg",
          date: ledger.asOfDate,
          type: "negative_adjustment" as const,
          facilityId: "FAC-A",
          productId: "MED-X",
          batchId: "BX-A1",
          quantity: 2,
        },
      ],
    };
    expect(verifyConservationInvariant(withAdj, seeded.products).valid).toBe(true);

    const broken = {
      ...ledger,
      batches: ledger.batches.map((b) => (b.id === "BX-A1" ? { ...b, quantity: 999 } : b)),
    };
    const viol = verifyConservationInvariant(broken, seeded.products);
    expect(viol.valid).toBe(false);
    expect(viol.violations[0]?.productId).toBe("MED-X");

    expect(() => advanceLedgerDays(ledger, -1, () => ({}))).toThrow();
    expect(isBatchEligibleForDate(ledger.batches[0]!, ledger.asOfDate)).toBe(true);
  });

  test("workflow.ts covers all transfer and purchase error guards, rejections, receipts, and edits", () => {
    const base = runSupplyAnalysis({
      scenarioId: "challenge_example",
      asOfDate: "2026-12-06",
      demandMultiplier: 1,
      supplierDelayDays: 0,
      targetFacilityIds: [],
      targetProductIds: [],
      closedRouteIds: [],
      coldChainExcursionBatchIds: [],
      horizonDays: 30,
      simulationPaths: 60,
      budgetLimitPaise: 25000000,
      seed: 202604,
    });
    const trf = base.transferProposals[0]!;

    // Transfer approve guards
    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: { ...trf, status: "approved" },
        action: "approve_transfer",
        role: "pharmacist",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: { ...trf, batchId: "MISSING" },
        action: "approve_transfer",
        role: "pharmacist",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: trf,
        action: "approve_transfer",
        role: "pharmacist",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes.map((r) => (r.id === trf.routeId ? { ...r, active: false } : r)),
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: { ...trf, quantity: 9999 },
        action: "approve_transfer",
        role: "pharmacist",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: trf,
        action: "approve_transfer",
        role: "pharmacist",
        facilities: base.facilities.map((f) =>
          f.id === trf.recipientFacilityId ? { ...f, supportedStorage: ["cold_2_8"] } : f
        ),
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: trf,
        action: "approve_transfer",
        role: "pharmacist",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes.map((r) =>
          r.id === trf.routeId ? { ...r, maxVolumeLiters: 0.001 } : r
        ),
      }).ok
    ).toBe(false);

    // Reject transfer (draft & non-draft)
    const rej = transitionTransferProposal({
      state: base.ledger,
      proposal: trf,
      action: "reject_transfer",
      role: "pharmacist",
      facilities: base.facilities,
      products: base.products,
      routes: base.routes,
    });
    expect(rej.ok).toBe(true);
    expect(rej.proposal?.status).toBe("rejected");
    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: { ...trf, status: "approved" },
        action: "reject_transfer",
        role: "pharmacist",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    // Dispatch & receive error guards
    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: trf,
        action: "dispatch_transfer",
        role: "store_manager",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: { ...trf, status: "approved", routeId: "MISSING" },
        action: "dispatch_transfer",
        role: "store_manager",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: { ...trf, status: "approved" },
        action: "dispatch_transfer",
        role: "store_manager",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes.map((r) => (r.id === trf.routeId ? { ...r, active: false } : r)),
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: { ...trf, status: "approved", quantity: 9999 },
        action: "dispatch_transfer",
        role: "store_manager",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: { ...trf, status: "draft" },
        action: "receive_transfer",
        role: "pharmacist",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: { ...trf, status: "dispatched" },
        action: "receive_transfer",
        role: "pharmacist",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    // Purchase full lifecycle & guards
    const pur = base.purchaseProposals[0]!;
    expect(
      transitionPurchaseProposal({
        state: base.ledger,
        purchase: pur,
        action: "approve_purchase",
        role: "store_manager", // unauthorized
        products: base.products,
      }).ok
    ).toBe(false);

    expect(
      transitionPurchaseProposal({
        state: base.ledger,
        purchase: { ...pur, quantity: 0 },
        action: "approve_purchase",
        role: "pharmacist",
        products: base.products,
      }).ok
    ).toBe(false);

    const pApp = transitionPurchaseProposal({
      state: base.ledger,
      purchase: pur,
      action: "approve_purchase",
      role: "pharmacist",
      products: base.products,
    });
    expect(pApp.ok).toBe(true);

    const pPlaced = transitionPurchaseProposal({
      state: pApp.state,
      purchase: pApp.purchase!,
      action: "place_purchase",
      role: "district_officer",
      products: base.products,
    });
    expect(pPlaced.ok).toBe(true);

    const pRec = transitionPurchaseProposal({
      state: pPlaced.state,
      purchase: pPlaced.purchase!,
      action: "receive_purchase",
      role: "store_manager",
      products: base.products,
    });
    expect(pRec.ok).toBe(true);
    expect(pRec.purchase?.status).toBe("received");
    expect(verifyConservationInvariant(pRec.state, base.products).valid).toBe(true);

    // Cannot cancel received purchase
    expect(
      transitionPurchaseProposal({
        state: pRec.state,
        purchase: pRec.purchase!,
        action: "cancel_purchase",
        role: "district_officer",
        products: base.products,
      }).ok
    ).toBe(false);

    // Reject & cancel draft purchase
    const pRej = transitionPurchaseProposal({
      state: base.ledger,
      purchase: pur,
      action: "reject_purchase",
      role: "pharmacist",
      products: base.products,
    });
    expect(pRej.ok).toBe(true);
    const pCan = transitionPurchaseProposal({
      state: base.ledger,
      purchase: pur,
      action: "cancel_purchase",
      role: "district_officer",
      products: base.products,
    });
    expect(pCan.ok).toBe(true);

    // revalidateEditedTransferProposal guards
    expect(
      revalidateEditedTransferProposal({
        state: base.ledger,
        proposal: { ...trf, status: "approved" },
        newQuantity: 10,
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      revalidateEditedTransferProposal({
        state: base.ledger,
        proposal: { ...trf, batchId: "MISSING" },
        newQuantity: 10,
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      revalidateEditedTransferProposal({
        state: base.ledger,
        proposal: trf,
        newQuantity: 9999,
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      revalidateEditedTransferProposal({
        state: base.ledger,
        proposal: trf,
        newQuantity: 10,
        facilities: base.facilities,
        products: base.products,
        routes: base.routes.map((r) =>
          r.id === trf.routeId ? { ...r, maxVolumeLiters: 0.001 } : r
        ),
      }).ok
    ).toBe(false);

    // Additional workflow branches: duplicate receipt, expired arrival, unsupported actions, purchase guards, ATP exceeded
    const trfApp = transitionTransferProposal({
      state: base.ledger,
      proposal: trf,
      action: "approve_transfer",
      role: "pharmacist",
      facilities: base.facilities,
      products: base.products,
      routes: base.routes,
    });
    const trfDisp = transitionTransferProposal({
      state: trfApp.state,
      proposal: trfApp.proposal!,
      action: "dispatch_transfer",
      role: "store_manager",
      facilities: base.facilities,
      products: base.products,
      routes: base.routes,
    });
    const shipId = trfDisp.state.inTransit.find((s) => s.proposalId === trf.id)!.id;
    expect(
      transitionTransferProposal({
        state: {
          ...trfDisp.state,
          processedEventIds: [...trfDisp.state.processedEventIds, `trf_rcpt::${shipId}`],
        },
        proposal: trfDisp.proposal!,
        action: "receive_transfer",
        role: "store_manager",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    const expiredShipState = {
      ...trfDisp.state,
      inTransit: trfDisp.state.inTransit.map((s) =>
        s.proposalId === trf.id ? { ...s, expiryDate: trfDisp.state.asOfDate } : s
      ),
    };
    const recExpired = transitionTransferProposal({
      state: expiredShipState,
      proposal: trfDisp.proposal!,
      action: "receive_transfer",
      role: "store_manager",
      facilities: base.facilities,
      products: base.products,
      routes: base.routes,
    });
    expect(recExpired.ok).toBe(true);
    expect(recExpired.state.events.some((e) => e.type === "expiry_writeoff")).toBe(true);

    expect(
      transitionTransferProposal({
        state: base.ledger,
        proposal: trf,
        action: "unknown_action" as never,
        role: "district_officer",
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);

    expect(
      transitionPurchaseProposal({
        state: base.ledger,
        purchase: { ...pur, status: "approved" },
        action: "approve_purchase",
        role: "pharmacist",
        products: base.products,
      }).ok
    ).toBe(false);

    expect(
      transitionPurchaseProposal({
        state: base.ledger,
        purchase: pur,
        action: "place_purchase",
        role: "district_officer",
        products: base.products,
      }).ok
    ).toBe(false);

    expect(
      transitionPurchaseProposal({
        state: base.ledger,
        purchase: { ...pur, status: "approved", productId: "MISSING-PROD" },
        action: "place_purchase",
        role: "district_officer",
        products: base.products,
      }).ok
    ).toBe(false);

    expect(
      transitionPurchaseProposal({
        state: base.ledger,
        purchase: pur,
        action: "receive_purchase",
        role: "store_manager",
        products: base.products,
      }).ok
    ).toBe(false);

    expect(
      transitionPurchaseProposal({
        state: base.ledger,
        purchase: { ...pur, status: "placed" },
        action: "receive_purchase",
        role: "store_manager",
        products: base.products,
      }).ok
    ).toBe(false);

    expect(
      transitionPurchaseProposal({
        state: {
          ...pPlaced.state,
          processedEventIds: [...pPlaced.state.processedEventIds, `sup_rcpt::ORD-${pur.id}`],
        },
        purchase: pPlaced.purchase!,
        action: "receive_purchase",
        role: "store_manager",
        products: base.products,
      }).ok
    ).toBe(false);

    expect(
      transitionPurchaseProposal({
        state: base.ledger,
        purchase: { ...pur, status: "approved" },
        action: "reject_purchase",
        role: "pharmacist",
        products: base.products,
      }).ok
    ).toBe(false);

    expect(
      transitionPurchaseProposal({
        state: base.ledger,
        purchase: pur,
        action: "unknown_purchase_action" as never,
        role: "district_officer",
        products: base.products,
      }).ok
    ).toBe(false);

    const smallAtpState = {
      ...base.ledger,
      batches: base.ledger.batches.map((b) =>
        b.id === trf.batchId ? { ...b, quantity: 10 } : b
      ),
    };
    const trfPackSize = base.products.find((p) => p.id === trf.productId)!.packSize;
    expect(
      revalidateEditedTransferProposal({
        state: smallAtpState,
        proposal: trf,
        newQuantity: 10 + trfPackSize,
        facilities: base.facilities,
        products: base.products,
        routes: base.routes,
      }).ok
    ).toBe(false);
  });

  test("ledger.ts covers FEFO tie-break sorting, idempotent expiry writeoff, and active reservation release", () => {
    const ledger: LedgerState = {
      asOfDate: "2026-12-06",
      revision: 1,
      batches: [
        {
          id: "B-LATE",
          facilityId: "FAC-A",
          productId: "MED-X",
          quantity: 10,
          expiryDate: "2026-12-20",
          status: "available",
          provenance: "Seed",
          receivedDate: "2026-11-01",
        },
        {
          id: "B-TIE-2",
          facilityId: "FAC-A",
          productId: "MED-X",
          quantity: 10,
          expiryDate: "2026-12-07",
          status: "available",
          provenance: "Seed",
          receivedDate: "2026-11-01",
        },
        {
          id: "B-TIE-1",
          facilityId: "FAC-A",
          productId: "MED-X",
          quantity: 10,
          expiryDate: "2026-12-07",
          status: "available",
          provenance: "Seed",
          receivedDate: "2026-11-01",
        },
      ],
      reservations: [
        {
          id: "RES-EXP",
          proposalId: "TRF-EXP",
          facilityId: "FAC-A",
          productId: "MED-X",
          batchId: "B-TIE-1",
          quantity: 5,
          status: "active",
          createdAtDate: "2026-12-06",
        },
      ],
      supplierOrders: [],
      inTransit: [],
      events: [],
      processedEventIds: [],
      auditEvents: [],
      unmetDemandByFacilityProduct: {},
    };

    const fefo = getEligibleFefoBatches(ledger, "FAC-A", "MED-X");
    expect(fefo.map((x) => x.batch.id)).toEqual(["B-TIE-1", "B-TIE-2", "B-LATE"]);

    // Pre-mark B-TIE-2 expiry event as processed to exercise idempotent skip
    const withPreProcessed = {
      ...ledger,
      processedEventIds: [...ledger.processedEventIds, "exp::2026-12-07::B-TIE-2"],
    };
    const stepped = stepLedgerOneDay(withPreProcessed, {
      "FAC-A::MED-X": 0,
      "BADKEY": 5,
      "FAC-A::UNDEFINED": undefined as unknown as number,
    });
    expect(stepped.reservations.find((r) => r.id === "RES-EXP")?.status).toBe("released");
    expect(stepped.batches.find((b) => b.id === "B-TIE-1")?.status).toBe("expired");
    expect(stepped.batches.find((b) => b.id === "B-TIE-2")?.status).toBe("available");
    expect(
      getBatchAvailableToPromise(
        { ...ledger.batches[1]!, status: "available", expiryDate: "2026-12-06" },
        [],
        "2026-12-06"
      )
    ).toBe(0);
  });

  test("persistence.ts handles valid save/load, schema mismatch, missing localStorage, and storage exceptions", () => {
    localStorage.clear();
    expect(loadWorkspaceFromStorage(DEFAULT_SCENARIO_SPEC).recoveredFromCorrupt).toBe(false);

    // Structurally invalid version
    localStorage.setItem(
      WORKSPACE_STORAGE_KEY,
      JSON.stringify({ version: 99, spec: DEFAULT_SCENARIO_SPEC, role: "pharmacist" })
    );
    expect(loadWorkspaceFromStorage(DEFAULT_SCENARIO_SPEC).recoveredFromCorrupt).toBe(true);

    // Valid save & load
    saveWorkspaceToStorage({
      version: 1,
      spec: DEFAULT_SCENARIO_SPEC,
      role: "district_officer",
      committedTransfers: [],
      committedPurchases: [],
    });
    const loaded = loadWorkspaceFromStorage(DEFAULT_SCENARIO_SPEC);
    expect(loaded.recoveredFromCorrupt).toBe(false);
    expect(loaded.role).toBe("district_officer");

    // Storage throwing on getItem/setItem/removeItem does not crash
    const getSpy = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Quota/Access error");
    });
    const setSpy = jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    const remSpy = jest.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("Denied");
    });

    expect(loadWorkspaceFromStorage(DEFAULT_SCENARIO_SPEC).recoveredFromCorrupt).toBe(true);
    saveWorkspaceToStorage({
      version: 1,
      spec: DEFAULT_SCENARIO_SPEC,
      role: "pharmacist",
      committedTransfers: [],
      committedPurchases: [],
    });
    clearWorkspaceStorage();

    getSpy.mockRestore();
    setSpy.mockRestore();
    remSpy.mockRestore();

    // Missing window.localStorage branch & invalid payload in saveWorkspaceToStorage
    const origDesc = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", { value: undefined, configurable: true });
    expect(loadWorkspaceFromStorage(DEFAULT_SCENARIO_SPEC).recoveredFromCorrupt).toBe(false);
    saveWorkspaceToStorage({
      version: 1,
      spec: DEFAULT_SCENARIO_SPEC,
      role: "pharmacist",
      committedTransfers: [],
      committedPurchases: [],
    });
    clearWorkspaceStorage();
    if (origDesc) {
      Object.defineProperty(window, "localStorage", origDesc);
    }

    saveWorkspaceToStorage({
      version: 99 as 1,
      spec: DEFAULT_SCENARIO_SPEC,
      role: "pharmacist",
      committedTransfers: [],
      committedPurchases: [],
    });
  });
});
