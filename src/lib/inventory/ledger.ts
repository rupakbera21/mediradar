import type {
  AuditEvent,
  Batch,
  DateOnly,
  InTransitShipment,
  LedgerEvent,
  Product,
  Reservation,
  SupplierOrder,
} from "@/types/domain";
import { addDays, isBefore, isOnOrBefore } from "./date";

export interface LedgerState {
  asOfDate: DateOnly;
  revision: number;
  batches: Batch[];
  reservations: Reservation[];
  inTransit: InTransitShipment[];
  supplierOrders: SupplierOrder[];
  events: LedgerEvent[];
  processedEventIds: string[];
  auditEvents: AuditEvent[];
  unmetDemandByFacilityProduct: Record<string, number>;
}

export function cloneLedgerState(state: LedgerState): LedgerState {
  return {
    asOfDate: state.asOfDate,
    revision: state.revision,
    batches: state.batches.map((b) => ({ ...b })),
    reservations: state.reservations.map((r) => ({ ...r })),
    inTransit: state.inTransit.map((t) => ({ ...t })),
    supplierOrders: state.supplierOrders.map((o) => ({ ...o })),
    events: state.events.map((e) => ({ ...e })),
    processedEventIds: [...state.processedEventIds],
    auditEvents: state.auditEvents.map((a) => ({
      ...a,
      affectedBatchIds: [...a.affectedBatchIds],
    })),
    unmetDemandByFacilityProduct: { ...state.unmetDemandByFacilityProduct },
  };
}

export function fpKey(facilityId: string, productId: string): string {
  return `${facilityId}::${productId}`;
}

export function getReservedQuantityForBatch(
  reservations: Reservation[],
  batchId: string
): number {
  let sum = 0;
  for (const r of reservations) {
    if (r.batchId === batchId && r.status === "active") {
      sum += r.quantity;
    }
  }
  return sum;
}

export function getBatchAvailableToPromise(
  batch: Batch,
  reservations: Reservation[],
  asOfDate: DateOnly
): number {
  if (batch.status !== "available") return 0;
  if (isOnOrBefore(batch.expiryDate, asOfDate)) return 0;
  const reserved = getReservedQuantityForBatch(reservations, batch.id);
  return Math.max(0, batch.quantity - reserved);
}

export function getFacilityProductStockSummary(
  state: LedgerState,
  facilityId: string,
  productId: string
): {
  physicalOnHand: number;
  usableOnHand: number;
  reservedUnits: number;
  availableToPromise: number;
  blockedUnits: number;
  inTransitInbound: number;
} {
  let physicalOnHand = 0;
  let usableOnHand = 0;
  let reservedUnits = 0;
  let blockedUnits = 0;

  for (const b of state.batches) {
    if (b.facilityId !== facilityId || b.productId !== productId) continue;
    physicalOnHand += b.quantity;
    const isExpiredByDate = isOnOrBefore(b.expiryDate, state.asOfDate);
    if (b.status === "available" && !isExpiredByDate) {
      usableOnHand += b.quantity;
      reservedUnits += getReservedQuantityForBatch(state.reservations, b.id);
    } else {
      blockedUnits += b.quantity;
    }
  }

  let inTransitInbound = 0;
  for (const t of state.inTransit) {
    if (t.recipientFacilityId === facilityId && t.productId === productId) {
      inTransitInbound += t.quantity;
    }
  }

  return {
    physicalOnHand,
    usableOnHand,
    reservedUnits,
    availableToPromise: Math.max(0, usableOnHand - reservedUnits),
    blockedUnits,
    inTransitInbound,
  };
}

/**
 * Computes eligible FEFO batches sorted by earliest expiryDate first, then batch ID.
 */
export function getEligibleFefoBatches(
  state: LedgerState,
  facilityId: string,
  productId: string
): Array<{ batch: Batch; availableUnits: number }> {
  const eligible: Array<{ batch: Batch; availableUnits: number }> = [];
  for (const b of state.batches) {
    if (b.facilityId !== facilityId || b.productId !== productId) continue;
    const avail = getBatchAvailableToPromise(b, state.reservations, state.asOfDate);
    if (avail > 0) {
      eligible.push({ batch: b, availableUnits: avail });
    }
  }
  eligible.sort((a, b) => {
    if (a.batch.expiryDate < b.batch.expiryDate) return -1;
    if (a.batch.expiryDate > b.batch.expiryDate) return 1;
    return a.batch.id.localeCompare(b.batch.id);
  });
  return eligible;
}

function appendEventIdempotent(state: LedgerState, event: LedgerEvent): boolean {
  if (state.processedEventIds.includes(event.eventId)) {
    return false;
  }
  state.processedEventIds.push(event.eventId);
  state.events.push(event);
  return true;
}

/**
 * Advances the ledger by exactly one simulation day following the documented daily event order:
 * 1. Opening expiry/status changes
 * 2. Receive eligible inbound arrivals (supplier orders & in-transit shipments)
 * 3. Apply authorized dispatches/reservations (handled explicitly or via scheduled arrivals)
 * 4. Fulfill simulated demand using eligible FEFO stock
 * 5. Record unmet demand and closing balances
 */
export function stepLedgerOneDay(
  prevState: LedgerState,
  dailyDemandByFacilityProduct: Record<string, number>
): LedgerState {
  const state = cloneLedgerState(prevState);
  const currentDate = addDays(state.asOfDate, 1);
  state.asOfDate = currentDate;
  state.revision += 1;

  // 1. Opening expiry / status changes (idempotent)
  for (const batch of state.batches) {
    if (
      batch.status !== "expired" &&
      batch.quantity > 0 &&
      isOnOrBefore(batch.expiryDate, currentDate)
    ) {
      const writeoffQty = batch.quantity;
      const eventId = `exp::${currentDate}::${batch.id}`;
      if (
        appendEventIdempotent(state, {
          eventId,
          date: currentDate,
          type: "expiry_writeoff",
          facilityId: batch.facilityId,
          productId: batch.productId,
          batchId: batch.id,
          quantity: writeoffQty,
          note: `Expired on ${batch.expiryDate}`,
        })
      ) {
        batch.quantity = 0;
        batch.status = "expired";
        // Release any active reservations on expired batch
        for (const r of state.reservations) {
          if (r.batchId === batch.id && r.status === "active") {
            r.status = "released";
          }
        }
      }
    }
  }

  // 2a. Receive eligible supplier orders
  for (const order of state.supplierOrders) {
    if (
      (order.status === "placed" || order.status === "in_transit") &&
      isOnOrBefore(order.expectedArrivalDate, currentDate)
    ) {
      const eventId = `sup_rcpt::${order.id}`;
      const newBatchId = `BATCH-SUP-${order.id}`;
      const expiryDate = addDays(currentDate, order.remainingShelfLifeAtReceiptDays);
      if (
        appendEventIdempotent(state, {
          eventId,
          date: currentDate,
          type: "external_receipt",
          facilityId: order.facilityId,
          productId: order.productId,
          batchId: newBatchId,
          quantity: order.quantity,
          note: `Supplier order ${order.id} received`,
        })
      ) {
        order.status = "received";
        state.batches.push({
          id: newBatchId,
          facilityId: order.facilityId,
          productId: order.productId,
          quantity: order.quantity,
          expiryDate,
          status: "available",
          provenance: `Supplier Order ${order.id}`,
          receivedDate: currentDate,
        });
      }
    }
  }

  // 2b. Receive eligible in-transit internal transfers
  const remainingInTransit: InTransitShipment[] = [];
  for (const shipment of state.inTransit) {
    if (isOnOrBefore(shipment.expectedArrivalDate, currentDate)) {
      const eventId = `trf_rcpt::${shipment.id}`;
      const destBatchId = `${shipment.batchId}-TO-${shipment.recipientFacilityId}`;
      if (
        appendEventIdempotent(state, {
          eventId,
          date: currentDate,
          type: "transfer_receipt",
          facilityId: shipment.recipientFacilityId,
          productId: shipment.productId,
          batchId: destBatchId,
          quantity: shipment.quantity,
          relatedProposalId: shipment.proposalId,
          note: `Transfer ${shipment.proposalId} received from ${shipment.donorFacilityId}`,
        })
      ) {
        const isExpiredAtArrival = isOnOrBefore(shipment.expiryDate, currentDate);
        state.batches.push({
          id: destBatchId,
          facilityId: shipment.recipientFacilityId,
          productId: shipment.productId,
          quantity: isExpiredAtArrival ? 0 : shipment.quantity,
          expiryDate: shipment.expiryDate,
          status: isExpiredAtArrival ? "expired" : "available",
          provenance: `Transfer ${shipment.proposalId} (${shipment.batchId})`,
          receivedDate: currentDate,
        });
        if (isExpiredAtArrival) {
          appendEventIdempotent(state, {
            eventId: `exp_arr::${currentDate}::${destBatchId}`,
            date: currentDate,
            type: "expiry_writeoff",
            facilityId: shipment.recipientFacilityId,
            productId: shipment.productId,
            batchId: destBatchId,
            quantity: shipment.quantity,
            note: "Expired on arrival",
          });
        }
      }
    } else {
      remainingInTransit.push(shipment);
    }
  }
  state.inTransit = remainingInTransit;

  // 4 & 5. Fulfill simulated demand via eligible FEFO stock & record unmet demand
  const sortedKeys = Object.keys(dailyDemandByFacilityProduct).sort();
  for (const key of sortedKeys) {
    const demand = Math.max(0, Math.floor(dailyDemandByFacilityProduct[key] ?? 0));
    if (demand === 0) continue;
    const [facilityId, productId] = key.split("::");
    if (!facilityId || !productId) continue;

    let remainingDemand = demand;
    const fefoBatches = getEligibleFefoBatches(state, facilityId, productId);
    for (const { batch, availableUnits } of fefoBatches) {
      if (remainingDemand <= 0) break;
      const take = Math.min(remainingDemand, availableUnits);
      if (take > 0) {
        const eventId = `disp::${currentDate}::${facilityId}::${productId}::${batch.id}`;
        if (
          appendEventIdempotent(state, {
            eventId,
            date: currentDate,
            type: "dispense",
            facilityId,
            productId,
            batchId: batch.id,
            quantity: take,
          })
        ) {
          batch.quantity -= take;
          remainingDemand -= take;
        }
      }
    }

    if (remainingDemand > 0) {
      state.unmetDemandByFacilityProduct[key] =
        (state.unmetDemandByFacilityProduct[key] ?? 0) + remainingDemand;
    }
  }

  return state;
}

export function advanceLedgerDays(
  initialState: LedgerState,
  days: number,
  getDemandForDate: (date: DateOnly) => Record<string, number>
): LedgerState {
  if (!Number.isInteger(days) || days < 0) {
    throw new Error(`advanceLedgerDays requires non-negative integer days, got ${days}`);
  }
  let state = cloneLedgerState(initialState);
  for (let i = 0; i < days; i++) {
    const nextDate = addDays(state.asOfDate, 1);
    state = stepLedgerOneDay(state, getDemandForDate(nextDate));
  }
  return state;
}

/**
 * Verifies the conservation invariant per product across the network:
 * Initial + ExternalReceipts + PositiveAdjustments
 * == PhysicalAtFacilities + StockInTransit + Dispensed + ExpiredDisposed + NegativeAdjustments
 */
export function verifyConservationInvariant(
  state: LedgerState,
  products: Product[]
): {
  valid: boolean;
  violations: Array<{
    productId: string;
    lhsSources: number;
    rhsSinks: number;
    diff: number;
  }>;
} {
  const violations: Array<{
    productId: string;
    lhsSources: number;
    rhsSinks: number;
    diff: number;
  }> = [];

  for (const product of products) {
    let initial = 0;
    let externalReceipts = 0;
    let posAdj = 0;
    let dispensed = 0;
    let expiredDisposed = 0;
    let negAdj = 0;

    for (const ev of state.events) {
      if (ev.productId !== product.id) continue;
      switch (ev.type) {
        case "opening_balance":
          initial += ev.quantity;
          break;
        case "external_receipt":
          externalReceipts += ev.quantity;
          break;
        case "positive_adjustment":
          posAdj += ev.quantity;
          break;
        case "dispense":
          dispensed += ev.quantity;
          break;
        case "expiry_writeoff":
          expiredDisposed += ev.quantity;
          break;
        case "negative_adjustment":
          negAdj += ev.quantity;
          break;
        case "transfer_dispatch":
        case "transfer_receipt":
        case "status_change":
          break;
      }
    }

    let physicalAtFacilities = 0;
    for (const b of state.batches) {
      if (b.productId === product.id) {
        physicalAtFacilities += b.quantity;
      }
    }

    let stockInTransit = 0;
    for (const t of state.inTransit) {
      if (t.productId === product.id) {
        stockInTransit += t.quantity;
      }
    }

    const lhsSources = initial + externalReceipts + posAdj;
    const rhsSinks =
      physicalAtFacilities + stockInTransit + dispensed + expiredDisposed + negAdj;

    if (lhsSources !== rhsSinks) {
      violations.push({
        productId: product.id,
        lhsSources,
        rhsSinks,
        diff: lhsSources - rhsSinks,
      });
    }
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}

export function isBatchEligibleForDate(batch: Batch, asOfDate: DateOnly): boolean {
  return batch.status === "available" && batch.quantity > 0 && isBefore(asOfDate, batch.expiryDate);
}
