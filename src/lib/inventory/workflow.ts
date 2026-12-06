import type {
  DemoRole,
  Facility,
  Product,
  PurchaseProposal,
  Route,
  TransferProposal,
} from "@/types/domain";
import { isBefore, isOnOrBefore } from "./date";
import {
  cloneLedgerState,
  getBatchAvailableToPromise,
  type LedgerState,
} from "./ledger";
import { computeShipmentMetrics } from "./units";

export type WorkflowAction =
  | "approve_transfer"
  | "reject_transfer"
  | "dispatch_transfer"
  | "receive_transfer"
  | "cancel_transfer"
  | "approve_purchase"
  | "place_purchase"
  | "receive_purchase"
  | "reject_purchase"
  | "cancel_purchase";

export const ROLE_ACTION_MATRIX: Record<DemoRole, WorkflowAction[]> = {
  pharmacist: ["approve_transfer", "reject_transfer", "receive_transfer", "approve_purchase", "reject_purchase"],
  store_manager: ["dispatch_transfer", "receive_transfer", "receive_purchase", "cancel_transfer"],
  district_officer: [
    "approve_transfer",
    "reject_transfer",
    "dispatch_transfer",
    "receive_transfer",
    "cancel_transfer",
    "approve_purchase",
    "place_purchase",
    "receive_purchase",
    "reject_purchase",
    "cancel_purchase",
  ],
};

export function canRolePerformAction(role: DemoRole, action: WorkflowAction): boolean {
  return ROLE_ACTION_MATRIX[role].includes(action);
}

export interface WorkflowTransitionResult {
  ok: boolean;
  error?: string;
  state: LedgerState;
  proposal?: TransferProposal;
  purchase?: PurchaseProposal;
}

function recordAudit(
  state: LedgerState,
  role: DemoRole,
  action: string,
  beforeRevision: number,
  afterRevision: number,
  affectedBatchIds: string[],
  reason: string,
  proposalId?: string
): void {
  state.auditEvents.unshift({
    id: `AUD-${state.asOfDate}-${state.auditEvents.length + 1}`,
    timestampDate: state.asOfDate,
    role,
    action,
    proposalId,
    beforeRevision,
    afterRevision,
    affectedBatchIds,
    reason,
  });
}

export function transitionTransferProposal(params: {
  state: LedgerState;
  proposal: TransferProposal;
  action: "approve_transfer" | "reject_transfer" | "dispatch_transfer" | "receive_transfer" | "cancel_transfer";
  role: DemoRole;
  facilities: Facility[];
  products: Product[];
  routes: Route[];
  reason?: string;
}): WorkflowTransitionResult {
  const { state: prevState, proposal: prevProp, action, role, facilities, products, routes, reason } = params;

  if (!canRolePerformAction(role, action)) {
    return {
      ok: false,
      error: `Role '${role}' is not authorized to perform '${action}' in the local demo matrix.`,
      state: prevState,
    };
  }

  const state = cloneLedgerState(prevState);
  const proposal: TransferProposal = { ...prevProp };
  const beforeRevision = state.revision;

  const batch = state.batches.find((b) => b.id === proposal.batchId);
  const product = products.find((p) => p.id === proposal.productId);
  const recipient = facilities.find((f) => f.id === proposal.recipientFacilityId);
  const route = routes.find((r) => r.id === proposal.routeId);

  if (action === "approve_transfer") {
    if (proposal.status !== "draft") {
      return { ok: false, error: `Cannot approve transfer in status '${proposal.status}'.`, state: prevState };
    }
    if (proposal.sourceRevision !== state.revision) {
      proposal.status = "needs_recalculation";
      return {
        ok: false,
        error: `Proposal revision (${proposal.sourceRevision}) is stale compared to ledger revision (${state.revision}). Needs recalculation.`,
        state: prevState,
        proposal,
      };
    }
    if (!batch || !product || !recipient || !route) {
      return { ok: false, error: "Referenced batch, product, facility, or route not found.", state: prevState };
    }
    if (!route.active) {
      return { ok: false, error: `Route ${route.id} is inactive: ${route.blockedReason ?? "closed"}.`, state: prevState };
    }
    const avail = getBatchAvailableToPromise(batch, state.reservations, state.asOfDate);
    if (avail < proposal.quantity) {
      return {
        ok: false,
        error: `Insufficient available-to-promise stock on batch ${batch.id}: available ${avail}, requested ${proposal.quantity}.`,
        state: prevState,
      };
    }
    if (!recipient.supportedStorage.includes(product.storageRequirement)) {
      return {
        ok: false,
        error: `Recipient ${recipient.name} does not support ${product.storageRequirement}.`,
        state: prevState,
      };
    }
    const metrics = computeShipmentMetrics(proposal.quantity, product);
    if (metrics.volumeLiters > route.maxVolumeLiters || metrics.weightKg > route.maxWeightKg) {
      return { ok: false, error: "Shipment exceeds route capacity.", state: prevState };
    }

    // Create validated reservation (does NOT move stock yet)
    const resId = `RES-${proposal.id}`;
    if (!state.reservations.some((r) => r.id === resId && r.status === "active")) {
      state.reservations.push({
        id: resId,
        proposalId: proposal.id,
        facilityId: proposal.donorFacilityId,
        productId: proposal.productId,
        batchId: proposal.batchId,
        quantity: proposal.quantity,
        createdAtDate: state.asOfDate,
        status: "active",
      });
    }
    proposal.status = "approved";
    state.revision += 1;
    proposal.sourceRevision = state.revision;
    recordAudit(
      state,
      role,
      "approve_transfer",
      beforeRevision,
      state.revision,
      [proposal.batchId],
      reason ?? `Approved reservation of ${proposal.quantity} ${product.baseUnit} from ${proposal.donorFacilityId} to ${proposal.recipientFacilityId}`,
      proposal.id
    );
    return { ok: true, state, proposal };
  }

  if (action === "dispatch_transfer") {
    if (proposal.status !== "approved") {
      return { ok: false, error: `Cannot dispatch transfer in status '${proposal.status}'.`, state: prevState };
    }
    if (!batch || !product || !route || !recipient) {
      return { ok: false, error: "Missing batch, product, route, or recipient.", state: prevState };
    }
    if (batch.status !== "available" || isOnOrBefore(batch.expiryDate, state.asOfDate)) {
      proposal.status = "needs_recalculation";
      for (const r of state.reservations) {
        if (r.proposalId === proposal.id && r.status === "active") {
          r.status = "released";
        }
      }
      return {
        ok: false,
        error: `Batch ${batch.id} is no longer eligible (status: ${batch.status}, expiry: ${batch.expiryDate}).`,
        state,
        proposal,
      };
    }
    if (!route.active) {
      return { ok: false, error: `Route ${route.id} is currently blocked.`, state: prevState };
    }
    const dispatchEventId = `trf_disp::${proposal.id}`;
    if (state.processedEventIds.includes(dispatchEventId)) {
      return { ok: false, error: "Transfer already dispatched (idempotent guard).", state: prevState };
    }
    if (batch.quantity < proposal.quantity) {
      return { ok: false, error: "Physical batch quantity is below proposal quantity.", state: prevState };
    }

    batch.quantity -= proposal.quantity;
    for (const r of state.reservations) {
      if (r.proposalId === proposal.id && r.status === "active") {
        r.status = "dispatched";
      }
    }

    state.processedEventIds.push(dispatchEventId);
    state.events.push({
      eventId: dispatchEventId,
      date: state.asOfDate,
      type: "transfer_dispatch",
      facilityId: proposal.donorFacilityId,
      productId: proposal.productId,
      batchId: proposal.batchId,
      quantity: proposal.quantity,
      relatedProposalId: proposal.id,
      note: `Dispatched to ${proposal.recipientFacilityId}`,
    });

    state.inTransit.push({
      id: `TRN-${proposal.id}`,
      proposalId: proposal.id,
      donorFacilityId: proposal.donorFacilityId,
      recipientFacilityId: proposal.recipientFacilityId,
      productId: proposal.productId,
      batchId: proposal.batchId,
      quantity: proposal.quantity,
      dispatchedDate: state.asOfDate,
      expectedArrivalDate: proposal.expectedArrivalDate,
      expiryDate: batch.expiryDate,
    });

    proposal.status = "dispatched";
    state.revision += 1;
    proposal.sourceRevision = state.revision;
    recordAudit(
      state,
      role,
      "dispatch_transfer",
      beforeRevision,
      state.revision,
      [proposal.batchId],
      reason ?? `Dispatched ${proposal.quantity} ${product.baseUnit} in transit`,
      proposal.id
    );
    return { ok: true, state, proposal };
  }

  if (action === "receive_transfer") {
    if (proposal.status !== "dispatched") {
      return { ok: false, error: `Cannot receive transfer in status '${proposal.status}'.`, state: prevState };
    }
    const shipmentIdx = state.inTransit.findIndex((t) => t.proposalId === proposal.id);
    if (shipmentIdx === -1) {
      return { ok: false, error: "In-transit shipment record not found (may already be received).", state: prevState };
    }
    const shipment = state.inTransit[shipmentIdx]!;
    const receiptEventId = `trf_rcpt::${shipment.id}`;
    if (state.processedEventIds.includes(receiptEventId)) {
      return { ok: false, error: "Shipment already received.", state: prevState };
    }

    state.inTransit.splice(shipmentIdx, 1);
    const destBatchId = `${shipment.batchId}-TO-${shipment.recipientFacilityId}`;
    const expired = !isBefore(state.asOfDate, shipment.expiryDate);

    state.processedEventIds.push(receiptEventId);
    state.events.push({
      eventId: receiptEventId,
      date: state.asOfDate,
      type: "transfer_receipt",
      facilityId: shipment.recipientFacilityId,
      productId: shipment.productId,
      batchId: destBatchId,
      quantity: shipment.quantity,
      relatedProposalId: proposal.id,
    });

    state.batches.push({
      id: destBatchId,
      facilityId: shipment.recipientFacilityId,
      productId: shipment.productId,
      quantity: expired ? 0 : shipment.quantity,
      expiryDate: shipment.expiryDate,
      status: expired ? "expired" : "available",
      provenance: `Transfer ${proposal.id} (${shipment.batchId})`,
      receivedDate: state.asOfDate,
    });

    if (expired) {
      state.events.push({
        eventId: `exp_arr::${state.asOfDate}::${destBatchId}`,
        date: state.asOfDate,
        type: "expiry_writeoff",
        facilityId: shipment.recipientFacilityId,
        productId: shipment.productId,
        batchId: destBatchId,
        quantity: shipment.quantity,
        note: "Expired before receipt",
      });
    }

    proposal.status = "received";
    state.revision += 1;
    proposal.sourceRevision = state.revision;
    recordAudit(
      state,
      role,
      "receive_transfer",
      beforeRevision,
      state.revision,
      [destBatchId],
      reason ?? `Received ${shipment.quantity} units at ${shipment.recipientFacilityId}`,
      proposal.id
    );
    return { ok: true, state, proposal };
  }

  if (action === "reject_transfer") {
    if (proposal.status !== "draft") {
      return { ok: false, error: `Cannot reject transfer in status '${proposal.status}'.`, state: prevState };
    }
    proposal.status = "rejected";
    state.revision += 1;
    recordAudit(
      state,
      role,
      "reject_transfer",
      beforeRevision,
      state.revision,
      [proposal.batchId],
      reason ?? "Rejected draft transfer proposal",
      proposal.id
    );
    return { ok: true, state, proposal };
  }

  if (action === "cancel_transfer") {
    if (proposal.status === "dispatched" || proposal.status === "received") {
      return {
        ok: false,
        error: "Dispatched or received shipments cannot be cancelled through an ordinary cancel action.",
        state: prevState,
      };
    }
    for (const r of state.reservations) {
      if (r.proposalId === proposal.id && r.status === "active") {
        r.status = "released";
      }
    }
    proposal.status = "cancelled";
    state.revision += 1;
    recordAudit(
      state,
      role,
      "cancel_transfer",
      beforeRevision,
      state.revision,
      [proposal.batchId],
      reason ?? "Cancelled proposal and released active reservations",
      proposal.id
    );
    return { ok: true, state, proposal };
  }

  return { ok: false, error: "Unsupported transfer action", state: prevState };
}

export function transitionPurchaseProposal(params: {
  state: LedgerState;
  purchase: PurchaseProposal;
  action: "approve_purchase" | "place_purchase" | "receive_purchase" | "reject_purchase" | "cancel_purchase";
  role: DemoRole;
  products: Product[];
  reason?: string;
}): WorkflowTransitionResult {
  const { state: prevState, purchase: prevPurchase, action, role, products, reason } = params;

  if (!canRolePerformAction(role, action)) {
    return {
      ok: false,
      error: `Role '${role}' is not authorized to perform '${action}'.`,
      state: prevState,
    };
  }

  const state = cloneLedgerState(prevState);
  const purchase: PurchaseProposal = { ...prevPurchase };
  const beforeRevision = state.revision;
  const product = products.find((p) => p.id === purchase.productId);

  if (action === "approve_purchase") {
    if (purchase.status !== "draft") {
      return { ok: false, error: `Cannot approve purchase in status '${purchase.status}'.`, state: prevState };
    }
    if (purchase.quantity <= 0) {
      return { ok: false, error: "Cannot approve zero-quantity purchase.", state: prevState };
    }
    purchase.status = "approved";
    state.revision += 1;
    purchase.sourceRevision = state.revision;
    recordAudit(
      state,
      role,
      "approve_purchase",
      beforeRevision,
      state.revision,
      [],
      reason ?? `Approved purchase of ${purchase.quantity} units for ${purchase.facilityId}`,
      purchase.id
    );
    return { ok: true, state, purchase };
  }

  if (action === "place_purchase") {
    if (purchase.status !== "approved") {
      return { ok: false, error: `Cannot place purchase in status '${purchase.status}'.`, state: prevState };
    }
    if (!product) {
      return { ok: false, error: "Product not found.", state: prevState };
    }
    purchase.status = "placed";
    state.supplierOrders.push({
      id: `ORD-${purchase.id}`,
      facilityId: purchase.facilityId,
      productId: purchase.productId,
      quantity: purchase.quantity,
      status: "placed",
      orderDate: state.asOfDate,
      expectedArrivalDate: purchase.expectedArrivalDate,
      leadTimeDays: product.defaultLeadTimeDays,
      remainingShelfLifeAtReceiptDays: 365,
      unitCostPaise: product.unitAcquisitionCostPaise,
    });
    state.revision += 1;
    purchase.sourceRevision = state.revision;
    recordAudit(
      state,
      role,
      "place_purchase",
      beforeRevision,
      state.revision,
      [],
      reason ?? `Placed simulated supplier order ORD-${purchase.id}`,
      purchase.id
    );
    return { ok: true, state, purchase };
  }

  if (action === "receive_purchase") {
    if (purchase.status !== "placed") {
      return { ok: false, error: `Cannot receive purchase in status '${purchase.status}'.`, state: prevState };
    }
    const order = state.supplierOrders.find((o) => o.id === `ORD-${purchase.id}`);
    if (!order || order.status === "received") {
      return { ok: false, error: "Supplier order not found or already received.", state: prevState };
    }
    const eventId = `sup_rcpt::${order.id}`;
    if (state.processedEventIds.includes(eventId)) {
      return { ok: false, error: "Order already received.", state: prevState };
    }
    const newBatchId = `BATCH-SUP-${order.id}`;
    state.processedEventIds.push(eventId);
    state.events.push({
      eventId,
      date: state.asOfDate,
      type: "external_receipt",
      facilityId: order.facilityId,
      productId: order.productId,
      batchId: newBatchId,
      quantity: order.quantity,
      note: `Simulated purchase receipt ${order.id}`,
    });
    order.status = "received";
    state.batches.push({
      id: newBatchId,
      facilityId: order.facilityId,
      productId: order.productId,
      quantity: order.quantity,
      expiryDate: "2027-12-31",
      status: "available",
      provenance: `Purchase ${purchase.id}`,
      receivedDate: state.asOfDate,
    });
    purchase.status = "received";
    state.revision += 1;
    purchase.sourceRevision = state.revision;
    recordAudit(
      state,
      role,
      "receive_purchase",
      beforeRevision,
      state.revision,
      [newBatchId],
      reason ?? `Received ${order.quantity} units from ${order.id}`,
      purchase.id
    );
    return { ok: true, state, purchase };
  }

  if (action === "reject_purchase") {
    if (purchase.status !== "draft") {
      return { ok: false, error: "Only draft purchases can be rejected.", state: prevState };
    }
    purchase.status = "rejected";
    state.revision += 1;
    recordAudit(
      state,
      role,
      "reject_purchase",
      beforeRevision,
      state.revision,
      [],
      reason ?? "Rejected draft purchase proposal",
      purchase.id
    );
    return { ok: true, state, purchase };
  }

  if (action === "cancel_purchase") {
    if (purchase.status === "received") {
      return { ok: false, error: "Received purchases cannot be cancelled.", state: prevState };
    }
    purchase.status = "cancelled";
    state.revision += 1;
    recordAudit(
      state,
      role,
      "cancel_purchase",
      beforeRevision,
      state.revision,
      [],
      reason ?? "Cancelled purchase proposal",
      purchase.id
    );
    return { ok: true, state, purchase };
  }

  return { ok: false, error: "Unsupported purchase action", state: prevState };
}

/**
 * Revalidates a quantity edit on a draft transfer proposal against current ledger,
 * whole-pack rules, donor ATP, recipient storage, and route capacity.
 */
export function revalidateEditedTransferProposal(params: {
  state: LedgerState;
  proposal: TransferProposal;
  newQuantity: number;
  facilities: Facility[];
  products: Product[];
  routes: Route[];
}): { ok: boolean; error?: string; proposal: TransferProposal } {
  const { state, proposal: prev, newQuantity, facilities, products, routes } = params;
  const proposal: TransferProposal = { ...prev };

  if (proposal.status !== "draft" && proposal.status !== "needs_recalculation") {
    return {
      ok: false,
      error: `Cannot edit quantity when proposal status is '${proposal.status}'.`,
      proposal,
    };
  }

  const product = products.find((p) => p.id === proposal.productId);
  const batch = state.batches.find((b) => b.id === proposal.batchId);
  const recipient = facilities.find((f) => f.id === proposal.recipientFacilityId);
  const route = routes.find((r) => r.id === proposal.routeId);

  if (!product || !batch || !recipient || !route) {
    proposal.status = "needs_recalculation";
    return { ok: false, error: "Missing product, batch, recipient, or route.", proposal };
  }

  if (!Number.isInteger(newQuantity) || newQuantity <= 0 || newQuantity % product.packSize !== 0) {
    proposal.status = "needs_recalculation";
    return {
      ok: false,
      error: `Quantity must be a positive multiple of pack size (${product.packSize} ${product.baseUnit}).`,
      proposal,
    };
  }

  const batchAtp = getBatchAvailableToPromise(batch, state.reservations, state.asOfDate);
  if (newQuantity > batchAtp) {
    proposal.status = "needs_recalculation";
    return {
      ok: false,
      error: `Edited quantity (${newQuantity}) exceeds batch available-to-promise (${batchAtp}).`,
      proposal,
    };
  }

  const metrics = computeShipmentMetrics(newQuantity, product);
  if (metrics.volumeLiters > route.maxVolumeLiters || metrics.weightKg > route.maxWeightKg) {
    proposal.status = "needs_recalculation";
    return {
      ok: false,
      error: `Edited shipment (${metrics.volumeLiters} L / ${metrics.weightKg} kg) exceeds route capacity.`,
      proposal,
    };
  }

  proposal.quantity = newQuantity;
  proposal.packs = newQuantity / product.packSize;
  proposal.sourceRevision = state.revision;
  proposal.status = "draft";
  return { ok: true, proposal };
}
