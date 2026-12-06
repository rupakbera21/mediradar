import { z } from "zod";

export const DateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD date string")
  .refine((val) => {
    const [y, m, d] = val.split("-").map(Number);
    if (!y || !m || !d) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
      dt.getUTCFullYear() === y &&
      dt.getUTCMonth() + 1 === m &&
      dt.getUTCDate() === d
    );
  }, "Invalid calendar date");

export type DateOnly = z.infer<typeof DateOnlySchema>;

export const BaseUnitSchema = z.enum(["tablets", "vials", "bottles", "sachets", "ampoules"]);
export type BaseUnit = z.infer<typeof BaseUnitSchema>;

export const StorageRequirementSchema = z.enum([
  "ambient_15_25",
  "cool_8_15",
  "cold_2_8",
]);
export type StorageRequirement = z.infer<typeof StorageRequirementSchema>;

export const FacilityTypeSchema = z.enum([
  "district_store",
  "district_hospital",
  "chc",
  "phc",
]);
export type FacilityType = z.infer<typeof FacilityTypeSchema>;

export const FacilitySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  facilityType: FacilityTypeSchema,
  regionLabel: z.string().min(1),
  coordinates: z.object({ x: z.number(), y: z.number() }), // schematic coordinates 0..100
  storageCapacityUnits: z.number().int().positive(),
  supportedStorage: z.array(StorageRequirementSchema).min(1),
  receivingDays: z.array(z.number().int().min(0).max(6)).min(1), // 0=Sun..6=Sat
  maxDailyReceivingVolumeLiters: z.number().positive(),
  isSynthetic: z.literal(true),
});
export type Facility = z.infer<typeof FacilitySchema>;

export const ProductSchema = z.object({
  id: z.string().min(1), // SKU ID
  genericName: z.string().min(1),
  formulation: z.string().min(1),
  strength: z.string().min(1),
  baseUnit: BaseUnitSchema,
  packSize: z.number().int().positive(), // base units per sealed pack
  unitAcquisitionCostPaise: z.number().int().nonnegative(),
  unitVolumeCm3: z.number().positive(),
  unitWeightGrams: z.number().positive(),
  storageRequirement: StorageRequirementSchema, // illustrative demo config
  minShelfLifeAtReceiptDays: z.number().int().nonnegative(),
  logisticsPriorityClass: z.enum(["essential_high", "essential_standard", "supportive"]),
  defaultLeadTimeDays: z.number().int().positive(),
  minOrderPacks: z.number().int().positive(),
});
export type Product = z.infer<typeof ProductSchema>;

export const BatchStatusSchema = z.enum([
  "available",
  "quarantined",
  "recalled",
  "damaged",
  "expired",
  "temp_excursion_blocked",
]);
export type BatchStatus = z.infer<typeof BatchStatusSchema>;

export const BatchSchema = z.object({
  id: z.string().min(1),
  facilityId: z.string().min(1),
  productId: z.string().min(1),
  quantity: z.number().int().nonnegative(), // physical on-hand base units
  expiryDate: DateOnlySchema,
  status: BatchStatusSchema,
  provenance: z.string().min(1),
  receivedDate: DateOnlySchema,
});
export type Batch = z.infer<typeof BatchSchema>;

export const ConsumptionRecordSchema = z.object({
  id: z.string().min(1),
  date: DateOnlySchema,
  facilityId: z.string().min(1),
  productId: z.string().min(1),
  dispensedUnits: z.number().int().nonnegative(),
  observedAvailableUnits: z.number().int().nonnegative(),
  isMissing: z.boolean().default(false),
  isStockoutCensored: z.boolean().default(false),
  rawUnitLabel: z.string().optional(),
  qualityNote: z.string().optional(),
});
export type ConsumptionRecord = z.infer<typeof ConsumptionRecordSchema>;

export const SupplierOrderStatusSchema = z.enum([
  "draft",
  "approved",
  "placed",
  "in_transit",
  "received",
  "cancelled",
]);
export type SupplierOrderStatus = z.infer<typeof SupplierOrderStatusSchema>;

export const SupplierOrderSchema = z.object({
  id: z.string().min(1),
  facilityId: z.string().min(1),
  productId: z.string().min(1),
  quantity: z.number().int().positive(),
  status: SupplierOrderStatusSchema,
  orderDate: DateOnlySchema,
  expectedArrivalDate: DateOnlySchema,
  leadTimeDays: z.number().int().positive(),
  remainingShelfLifeAtReceiptDays: z.number().int().positive(),
  unitCostPaise: z.number().int().nonnegative(),
});
export type SupplierOrder = z.infer<typeof SupplierOrderSchema>;

export const RouteSchema = z.object({
  id: z.string().min(1),
  fromFacilityId: z.string().min(1),
  toFacilityId: z.string().min(1),
  travelTimeHours: z.number().positive(),
  simulatedCostPaise: z.number().int().nonnegative(),
  maxVolumeLiters: z.number().positive(),
  maxWeightKg: z.number().positive(),
  coldChainCapable: z.boolean(),
  active: z.boolean(),
  blockedReason: z.string().optional(),
});
export type Route = z.infer<typeof RouteSchema>;

export const LedgerEventTypeSchema = z.enum([
  "opening_balance",
  "external_receipt",
  "dispense",
  "positive_adjustment",
  "negative_adjustment",
  "transfer_dispatch",
  "transfer_receipt",
  "expiry_writeoff",
  "status_change",
]);
export type LedgerEventType = z.infer<typeof LedgerEventTypeSchema>;

export const LedgerEventSchema = z.object({
  eventId: z.string().min(1),
  date: DateOnlySchema,
  type: LedgerEventTypeSchema,
  facilityId: z.string().min(1),
  productId: z.string().min(1),
  batchId: z.string().min(1),
  quantity: z.number().int(), // positive or negative depending on type, or magnitude
  relatedProposalId: z.string().optional(),
  note: z.string().optional(),
});
export type LedgerEvent = z.infer<typeof LedgerEventSchema>;

export const ReservationSchema = z.object({
  id: z.string().min(1),
  proposalId: z.string().min(1),
  facilityId: z.string().min(1),
  productId: z.string().min(1),
  batchId: z.string().min(1),
  quantity: z.number().int().positive(),
  createdAtDate: DateOnlySchema,
  status: z.enum(["active", "dispatched", "released"]),
});
export type Reservation = z.infer<typeof ReservationSchema>;

export const TransferProposalStatusSchema = z.enum([
  "draft",
  "approved",
  "dispatched",
  "received",
  "rejected",
  "cancelled",
  "needs_recalculation",
]);
export type TransferProposalStatus = z.infer<typeof TransferProposalStatusSchema>;

export const ConstraintCheckSchema = z.object({
  name: z.string(),
  passed: z.boolean(),
  detail: z.string(),
});
export type ConstraintCheck = z.infer<typeof ConstraintCheckSchema>;

export const TransferProposalSchema = z.object({
  id: z.string().min(1),
  donorFacilityId: z.string().min(1),
  recipientFacilityId: z.string().min(1),
  productId: z.string().min(1),
  batchId: z.string().min(1),
  quantity: z.number().int().positive(),
  packs: z.number().int().positive(),
  departureDate: DateOnlySchema,
  expectedArrivalDate: DateOnlySchema,
  routeId: z.string().min(1),
  transportCostPaise: z.number().int().nonnegative(),
  expiryMarginDays: z.number().int(),
  status: TransferProposalStatusSchema,
  sourceRevision: z.number().int().nonnegative(),
  constraintsChecked: z.array(ConstraintCheckSchema),
  projectedBeforeShortageUnits: z.number().nonnegative(),
  projectedAfterShortageUnits: z.number().nonnegative(),
  projectedBeforeWasteUnits: z.number().nonnegative(),
  projectedAfterWasteUnits: z.number().nonnegative(),
  reason: z.string(),
});
export type TransferProposal = z.infer<typeof TransferProposalSchema>;

export const PurchaseProposalStatusSchema = z.enum([
  "draft",
  "approved",
  "placed",
  "received",
  "rejected",
  "cancelled",
  "needs_recalculation",
]);
export type PurchaseProposalStatus = z.infer<typeof PurchaseProposalStatusSchema>;

export const PurchaseProposalSchema = z.object({
  id: z.string().min(1),
  facilityId: z.string().min(1),
  productId: z.string().min(1),
  quantity: z.number().int().nonnegative(),
  packs: z.number().int().nonnegative(),
  estimatedCostPaise: z.number().int().nonnegative(),
  expectedArrivalDate: DateOnlySchema,
  earliestUnpreventableShortageDate: DateOnlySchema.nullable(),
  status: PurchaseProposalStatusSchema,
  sourceRevision: z.number().int().nonnegative(),
  reason: z.string(),
  blockedByBudget: z.boolean(),
  uncoveredNeedUnits: z.number().int().nonnegative(),
  calculationBreakdown: z.object({
    usableOnHand: z.number().int().nonnegative(),
    confirmedOrders: z.number().int().nonnegative(),
    confirmedInboundTransfers: z.number().int().nonnegative(),
    plannedTransfersIfApproved: z.number().int().nonnegative(),
    projectedDemandHorizon: z.number().nonnegative(),
    safetyBufferUnits: z.number().nonnegative(),
    expectedExpiryLossUnits: z.number().nonnegative(),
    targetOrderUpToUnits: z.number().nonnegative(),
  }),
});
export type PurchaseProposal = z.infer<typeof PurchaseProposalSchema>;

export const ForecastMethodSchema = z.enum([
  "moving_average",
  "seasonal_naive",
  "croston_sba",
  "low_info_fallback",
]);
export type ForecastMethod = z.infer<typeof ForecastMethodSchema>;

export const DailyForecastPointSchema = z.object({
  date: DateOnlySchema,
  mean: z.number().nonnegative(),
  p10: z.number().nonnegative(),
  p50: z.number().nonnegative(),
  p90: z.number().nonnegative(),
});
export type DailyForecastPoint = z.infer<typeof DailyForecastPointSchema>;

export const ForecastResultSchema = z.object({
  facilityId: z.string().min(1),
  productId: z.string().min(1),
  asOfDate: DateOnlySchema,
  method: ForecastMethodSchema,
  methodVersion: z.string(),
  trainingWindowDays: z.number().int().nonnegative(),
  demandRegime: z.enum(["smooth", "intermittent", "trend_surge", "all_zero", "insufficient_history"]),
  meanDailyDemand: z.number().nonnegative(),
  uncertaintyRangeLabel: z.string(),
  dataQualityFlags: z.array(z.string()),
  points: z.array(DailyForecastPointSchema),
});
export type ForecastResult = z.infer<typeof ForecastResultSchema>;

export const RiskResultSchema = z.object({
  facilityId: z.string().min(1),
  productId: z.string().min(1),
  asOfDate: DateOnlySchema,
  usableOnHandUnits: z.number().int().nonnegative(),
  reservedUnits: z.number().int().nonnegative(),
  availableToPromiseUnits: z.number().int().nonnegative(),
  blockedUnits: z.number().int().nonnegative(),
  expectedCoverDays: z.number().nonnegative().nullable(), // null when zero demand
  probUnmetWithinLeadTime: z.number().min(0).max(1),
  probUnmetWithinHorizon: z.number().min(0).max(1),
  expectedUnmetUnits: z.number().nonnegative(),
  firstUnmetDemandDateP50: DateOnlySchema.nullable(),
  firstUnmetDemandDateP10: DateOnlySchema.nullable(),
  expectedExpiringUnits: z.number().nonnegative(),
  expectedExpiringValuePaise: z.number().nonnegative(),
  riskTier: z.enum(["critical", "high", "moderate", "low"]),
  horizonDays: z.number().int().positive(),
  simulationPaths: z.number().int().positive(),
});
export type RiskResult = z.infer<typeof RiskResultSchema>;

export const ScenarioSpecSchema = z.object({
  scenarioId: z.enum(["district_network", "challenge_example", "infeasible_case"]),
  asOfDate: DateOnlySchema,
  demandMultiplier: z.number().min(0.25).max(4).default(1),
  supplierDelayDays: z.number().int().min(0).max(30).default(0),
  targetFacilityIds: z.array(z.string()).default([]), // empty = all
  targetProductIds: z.array(z.string()).default([]), // empty = all
  closedRouteIds: z.array(z.string()).default([]),
  coldChainExcursionBatchIds: z.array(z.string()).default([]),
  horizonDays: z.number().int().min(7).max(45).default(30),
  simulationPaths: z.number().int().min(50).max(250).default(120),
  budgetLimitPaise: z.number().int().nonnegative().default(50000000), // INR 500,000
  seed: z.number().int().default(202604),
});
export type ScenarioSpec = z.infer<typeof ScenarioSpecSchema>;

export const FactSchema = z.object({
  factId: z.string().min(1),
  entity: z.string().min(1),
  metric: z.string().min(1),
  value: z.union([z.number(), z.string()]),
  unit: z.string(),
  period: z.string(),
  revision: z.number().int().nonnegative(),
  permittedInterpretation: z.string(),
});
export type Fact = z.infer<typeof FactSchema>;

export const DemoRoleSchema = z.enum(["pharmacist", "store_manager", "district_officer"]);
export type DemoRole = z.infer<typeof DemoRoleSchema>;

export const AuditEventSchema = z.object({
  id: z.string().min(1),
  timestampDate: DateOnlySchema,
  role: DemoRoleSchema,
  action: z.string().min(1),
  proposalId: z.string().optional(),
  beforeRevision: z.number().int().nonnegative(),
  afterRevision: z.number().int().nonnegative(),
  affectedBatchIds: z.array(z.string()),
  reason: z.string(),
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export const DataQualityIssueSchema = z.object({
  id: z.string().min(1),
  facilityId: z.string().min(1),
  productId: z.string().min(1),
  date: DateOnlySchema,
  issueType: z.enum([
    "missing_day",
    "duplicate_record_id",
    "ambiguous_unit",
    "mismatched_batch",
    "stale_record",
    "negative_consumption",
    "stockout_censored",
  ]),
  rawValue: z.string(),
  detectedIssue: z.string(),
  proposedCorrection: z.string(),
  acceptedResult: z.string(),
  quarantined: z.boolean(),
});
export type DataQualityIssue = z.infer<typeof DataQualityIssueSchema>;

export const InTransitShipmentSchema = z.object({
  id: z.string().min(1),
  proposalId: z.string().min(1),
  donorFacilityId: z.string().min(1),
  recipientFacilityId: z.string().min(1),
  productId: z.string().min(1),
  batchId: z.string().min(1),
  quantity: z.number().int().positive(),
  dispatchedDate: DateOnlySchema,
  expectedArrivalDate: DateOnlySchema,
  expiryDate: DateOnlySchema,
});
export type InTransitShipment = z.infer<typeof InTransitShipmentSchema>;

function hasUniqueIds<T>(items: T[], getId: (item: T) => string): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    const id = getId(item);
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export const LedgerStateSchema = z
  .object({
    asOfDate: DateOnlySchema,
    revision: z.number().int().nonnegative(),
    batches: z.array(BatchSchema).max(2000),
    reservations: z.array(ReservationSchema).max(500),
    inTransit: z.array(InTransitShipmentSchema).max(500),
    supplierOrders: z.array(SupplierOrderSchema).max(500),
    events: z.array(LedgerEventSchema).max(5000),
    processedEventIds: z.array(z.string().min(1).max(160)).max(5000),
    auditEvents: z.array(AuditEventSchema).max(1000),
    unmetDemandByFacilityProduct: z.record(z.string().min(1), z.number().int().nonnegative()),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!hasUniqueIds(val.batches, (b) => b.id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate batch ID in ledger" });
    }
    if (!hasUniqueIds(val.reservations, (r) => r.id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate reservation ID in ledger" });
    }
    if (!hasUniqueIds(val.events, (e) => e.eventId)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate eventId in ledger" });
    }
  });

export const WorkspacePersistenceSchema = z
  .object({
    version: z.literal(1),
    spec: ScenarioSpecSchema,
    role: DemoRoleSchema,
    ledger: LedgerStateSchema.optional(),
    committedTransfers: z.array(TransferProposalSchema).max(200).default([]),
    committedPurchases: z.array(PurchaseProposalSchema).max(200).default([]),
  })
  .strict();
export type WorkspacePersistence = z.infer<typeof WorkspacePersistenceSchema>;
