import type {
  Batch,
  ConsumptionRecord,
  DataQualityIssue,
  DateOnly,
  Facility,
  LedgerEvent,
  Product,
  Route,
  ScenarioSpec,
  SupplierOrder,
} from "@/types/domain";
import { addDays, createSeededRng, dayOfWeek, hashStringSeed } from "@/lib/inventory/date";
import type { LedgerState } from "@/lib/inventory/ledger";

export interface SeededScenarioData {
  spec: ScenarioSpec;
  facilities: Facility[];
  products: Product[];
  routes: Route[];
  initialLedger: LedgerState;
  consumptionHistory: ConsumptionRecord[];
  dataQualityIssues: DataQualityIssue[];
  /** Simulator-only latent future demand (never exposed to forecaster/planner/LLM) */
  latentFutureDemand: Record<string, Record<string, number>>; // date -> fpKey -> units
}

const DEFAULT_AS_OF: DateOnly = "2026-12-06";

function buildChallengeExampleData(
  scenarioId: "challenge_example" | "infeasible_case",
  specOverride?: Partial<ScenarioSpec>
): SeededScenarioData {
  const asOfDate = specOverride?.asOfDate ?? DEFAULT_AS_OF;
  const spec: ScenarioSpec = {
    scenarioId,
    asOfDate,
    demandMultiplier: specOverride?.demandMultiplier ?? 1,
    supplierDelayDays: specOverride?.supplierDelayDays ?? 0,
    targetFacilityIds: specOverride?.targetFacilityIds ?? [],
    targetProductIds: specOverride?.targetProductIds ?? [],
    closedRouteIds: specOverride?.closedRouteIds ?? [],
    coldChainExcursionBatchIds: specOverride?.coldChainExcursionBatchIds ?? [],
    horizonDays: specOverride?.horizonDays ?? 30,
    simulationPaths: specOverride?.simulationPaths ?? 120,
    budgetLimitPaise: specOverride?.budgetLimitPaise ?? 25000000,
    seed: specOverride?.seed ?? 202604,
  };

  const facilities: Facility[] = [
    {
      id: "FAC-A",
      name: "Facility A (Rural PHC)",
      facilityType: "phc",
      regionLabel: "North Block",
      coordinates: { x: 20, y: 28 },
      storageCapacityUnits: 2000,
      supportedStorage:
        scenarioId === "infeasible_case"
          ? ["ambient_15_25"]
          : ["ambient_15_25", "cool_8_15", "cold_2_8"],
      receivingDays: [0, 1, 2, 3, 4, 5, 6],
      maxDailyReceivingVolumeLiters: 200,
      isSynthetic: true,
    },
    {
      id: "FAC-B",
      name: "Facility B (District Store)",
      facilityType: "district_store",
      regionLabel: "Central Hub",
      coordinates: { x: 52, y: 50 },
      storageCapacityUnits: 10000,
      supportedStorage: ["ambient_15_25", "cool_8_15", "cold_2_8"],
      receivingDays: [0, 1, 2, 3, 4, 5, 6],
      maxDailyReceivingVolumeLiters: 1000,
      isSynthetic: true,
    },
    {
      id: "FAC-C",
      name: "Facility C (Sub-District CHC)",
      facilityType: "chc",
      regionLabel: "South Block",
      coordinates: { x: 80, y: 72 },
      storageCapacityUnits: 4000,
      supportedStorage: ["ambient_15_25", "cool_8_15", "cold_2_8"],
      receivingDays: [0, 1, 2, 3, 4, 5, 6],
      maxDailyReceivingVolumeLiters: 400,
      isSynthetic: true,
    },
  ];

  const products: Product[] = [
    {
      id: "MED-X",
      genericName: "Medicine X",
      formulation: scenarioId === "infeasible_case" ? "Cold-Chain Injection" : "Oral Tablet",
      strength: "500 mg",
      baseUnit: scenarioId === "infeasible_case" ? "vials" : "tablets",
      packSize: 5,
      unitAcquisitionCostPaise: 1200,
      unitVolumeCm3: 15,
      unitWeightGrams: 12,
      storageRequirement: scenarioId === "infeasible_case" ? "cold_2_8" : "ambient_15_25",
      minShelfLifeAtReceiptDays: 30,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 10,
      minOrderPacks: 4,
    },
    {
      id: "MED-Y",
      genericName: "Medicine Y",
      formulation: "Oral Suspension",
      strength: "250 mg/5 mL",
      baseUnit: "bottles",
      packSize: 5,
      unitAcquisitionCostPaise: 4500,
      unitVolumeCm3: 120,
      unitWeightGrams: 180,
      storageRequirement: "cool_8_15",
      minShelfLifeAtReceiptDays: 45,
      logisticsPriorityClass: "essential_standard",
      defaultLeadTimeDays: 7,
      minOrderPacks: 2,
    },
    {
      id: "MED-Z",
      genericName: "Medicine Z",
      formulation: "Sterile Vial",
      strength: "1 g",
      baseUnit: "vials",
      packSize: 5,
      unitAcquisitionCostPaise: 8500,
      unitVolumeCm3: 45,
      unitWeightGrams: 55,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 60,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 8,
      minOrderPacks: 2,
    },
  ];

  // Exact challenge stock table:
  // Medicine X: A=5, B=100, C=20
  // Medicine Y: A=80, B=10, C=15
  // Medicine Z: A=20, B=15, C=120
  const batches: Batch[] = [
    {
      id: "BX-A1",
      facilityId: "FAC-A",
      productId: "MED-X",
      quantity: 5,
      expiryDate: addDays(asOfDate, 90),
      status: "available",
      provenance: "Opening District Snapshot",
      receivedDate: addDays(asOfDate, -20),
    },
    {
      id: "BX-B1-EXP",
      facilityId: "FAC-B",
      productId: "MED-X",
      quantity: 30,
      expiryDate: addDays(asOfDate, scenarioId === "infeasible_case" ? 4 : 22),
      status: "available",
      provenance: "Prior Central Allocation",
      receivedDate: addDays(asOfDate, -60),
    },
    {
      id: "BX-B2",
      facilityId: "FAC-B",
      productId: "MED-X",
      quantity: 70,
      expiryDate: addDays(asOfDate, scenarioId === "infeasible_case" ? 5 : 140),
      status: "available",
      provenance: "Routine Supplier Receipt",
      receivedDate: addDays(asOfDate, -15),
    },
    {
      id: "BX-C1",
      facilityId: "FAC-C",
      productId: "MED-X",
      quantity: 20,
      expiryDate: addDays(asOfDate, 110),
      status: scenarioId === "infeasible_case" ? "temp_excursion_blocked" : "available",
      provenance: "Routine Supplier Receipt",
      receivedDate: addDays(asOfDate, -25),
    },
    // Medicine Y
    {
      id: "BY-A1",
      facilityId: "FAC-A",
      productId: "MED-Y",
      quantity: 80,
      expiryDate: addDays(asOfDate, 150),
      status: "available",
      provenance: "Opening District Snapshot",
      receivedDate: addDays(asOfDate, -10),
    },
    {
      id: "BY-B1",
      facilityId: "FAC-B",
      productId: "MED-Y",
      quantity: 10,
      expiryDate: addDays(asOfDate, 120),
      status: "available",
      provenance: "Opening District Snapshot",
      receivedDate: addDays(asOfDate, -18),
    },
    {
      id: "BY-C1",
      facilityId: "FAC-C",
      productId: "MED-Y",
      quantity: 15,
      expiryDate: addDays(asOfDate, 130),
      status: "available",
      provenance: "Opening District Snapshot",
      receivedDate: addDays(asOfDate, -18),
    },
    // Medicine Z
    {
      id: "BZ-A1",
      facilityId: "FAC-A",
      productId: "MED-Z",
      quantity: 20,
      expiryDate: addDays(asOfDate, 140),
      status: "available",
      provenance: "Opening District Snapshot",
      receivedDate: addDays(asOfDate, -12),
    },
    {
      id: "BZ-B1",
      facilityId: "FAC-B",
      productId: "MED-Z",
      quantity: 15,
      expiryDate: addDays(asOfDate, 115),
      status: "available",
      provenance: "Opening District Snapshot",
      receivedDate: addDays(asOfDate, -22),
    },
    {
      id: "BZ-C1",
      facilityId: "FAC-C",
      productId: "MED-Z",
      quantity: 120,
      expiryDate: addDays(asOfDate, 160),
      status: "available",
      provenance: "Bulk District Receipt",
      receivedDate: addDays(asOfDate, -14),
    },
  ];

  // Apply cold-chain excursion override from scenario spec
  for (const b of batches) {
    if (spec.coldChainExcursionBatchIds.includes(b.id)) {
      b.status = "temp_excursion_blocked";
    }
  }

  const routes: Route[] = [
    {
      id: "RT-B-A",
      fromFacilityId: "FAC-B",
      toFacilityId: "FAC-A",
      travelTimeHours: 6,
      simulatedCostPaise: 45000,
      maxVolumeLiters: 180,
      maxWeightKg: 120,
      coldChainCapable: scenarioId !== "infeasible_case",
      active: !spec.closedRouteIds.includes("RT-B-A"),
      blockedReason: spec.closedRouteIds.includes("RT-B-A")
        ? "Route closed in scenario"
        : scenarioId === "infeasible_case"
          ? "Insulated cold-chain vehicle unavailable"
          : undefined,
    },
    {
      id: "RT-C-A",
      fromFacilityId: "FAC-C",
      toFacilityId: "FAC-A",
      travelTimeHours: 10,
      simulatedCostPaise: 68000,
      maxVolumeLiters: 150,
      maxWeightKg: 100,
      coldChainCapable: scenarioId !== "infeasible_case",
      active: !spec.closedRouteIds.includes("RT-C-A"),
    },
    {
      id: "RT-C-B",
      fromFacilityId: "FAC-C",
      toFacilityId: "FAC-B",
      travelTimeHours: 5,
      simulatedCostPaise: 38000,
      maxVolumeLiters: 250,
      maxWeightKg: 180,
      coldChainCapable: true,
      active: !spec.closedRouteIds.includes("RT-C-B"),
    },
    {
      id: "RT-B-C",
      fromFacilityId: "FAC-B",
      toFacilityId: "FAC-C",
      travelTimeHours: 5,
      simulatedCostPaise: 38000,
      maxVolumeLiters: 250,
      maxWeightKg: 180,
      coldChainCapable: true,
      active: !spec.closedRouteIds.includes("RT-B-C"),
    },
  ];

  // 42 days of synthetic history so Facility A Medicine X has ~1.25 units/day => 5 / 1.25 = 4.0 days cover
  const consumptionHistory: ConsumptionRecord[] = [];
  const demandPatternMedXA = [1, 1, 2, 1, 1, 2, 1]; // mean = 9/7 = 1.2857/day -> 5 / 1.2857 = 3.89 days (~4 days)
  const demandPatternMedXB = [1, 1, 1, 1, 1, 1, 1]; // 1.0/day (30 units expire at day 22 if unused!)
  const demandPatternMedXC = [1, 2, 1, 1, 1, 2, 1]; // 1.29/day
  const demandPatternMedYA = [2, 2, 1, 2, 2, 1, 2];
  const demandPatternMedYB = [1, 0, 1, 0, 1, 0, 1];
  const demandPatternMedYC = [1, 1, 0, 1, 1, 1, 0];
  const demandPatternMedZA = [1, 0, 1, 1, 0, 1, 0];
  const demandPatternMedZB = [1, 1, 0, 1, 1, 0, 1];
  const demandPatternMedZC = [2, 2, 3, 2, 2, 2, 1];

  const patternMap: Record<string, number[]> = {
    "FAC-A::MED-X": demandPatternMedXA,
    "FAC-B::MED-X": demandPatternMedXB,
    "FAC-C::MED-X": demandPatternMedXC,
    "FAC-A::MED-Y": demandPatternMedYA,
    "FAC-B::MED-Y": demandPatternMedYB,
    "FAC-C::MED-Y": demandPatternMedYC,
    "FAC-A::MED-Z": demandPatternMedZA,
    "FAC-B::MED-Z": demandPatternMedZB,
    "FAC-C::MED-Z": demandPatternMedZC,
  };

  for (let offset = -41; offset <= 0; offset++) {
    const d = addDays(asOfDate, offset);
    const idx = ((offset % 7) + 7) % 7;
    for (const [key, pattern] of Object.entries(patternMap)) {
      const [facilityId, productId] = key.split("::") as [string, string];
      const val = pattern[idx] ?? 1;
      consumptionHistory.push({
        id: `CON-${d}-${facilityId}-${productId}`,
        date: d,
        facilityId,
        productId,
        dispensedUnits: val,
        observedAvailableUnits: val + 10,
        isMissing: false,
        isStockoutCensored: false,
      });
    }
  }

  const supplierOrders: SupplierOrder[] = [
    {
      id: "PO-EXT-101",
      facilityId: "FAC-A",
      productId: "MED-X",
      quantity: 40,
      status: "placed",
      orderDate: addDays(asOfDate, -2),
      expectedArrivalDate: addDays(asOfDate, 10 + spec.supplierDelayDays),
      leadTimeDays: 12,
      remainingShelfLifeAtReceiptDays: 180,
      unitCostPaise: 1200,
    },
  ];

  const events: LedgerEvent[] = batches.map((b) => ({
    eventId: `open::${b.id}`,
    date: asOfDate,
    type: "opening_balance",
    facilityId: b.facilityId,
    productId: b.productId,
    batchId: b.id,
    quantity: b.quantity,
  }));

  const initialLedger: LedgerState = {
    asOfDate,
    revision: 1,
    batches,
    reservations: [],
    inTransit: [],
    supplierOrders,
    events,
    processedEventIds: events.map((e) => e.eventId),
    auditEvents: [],
    unmetDemandByFacilityProduct: {},
  };

  const latentFutureDemand: Record<string, Record<string, number>> = {};
  for (let day = 1; day <= 45; day++) {
    const d = addDays(asOfDate, day);
    latentFutureDemand[d] = {};
    const idx = day % 7;
    for (const [key, pattern] of Object.entries(patternMap)) {
      latentFutureDemand[d]![key] = Math.round((pattern[idx] ?? 1) * spec.demandMultiplier);
    }
  }

  return {
    spec,
    facilities,
    products,
    routes,
    initialLedger,
    consumptionHistory,
    dataQualityIssues: [],
    latentFutureDemand,
  };
}

function buildDistrictNetworkData(specOverride?: Partial<ScenarioSpec>): SeededScenarioData {
  const asOfDate = specOverride?.asOfDate ?? DEFAULT_AS_OF;
  const spec: ScenarioSpec = {
    scenarioId: "district_network",
    asOfDate,
    demandMultiplier: specOverride?.demandMultiplier ?? 1,
    supplierDelayDays: specOverride?.supplierDelayDays ?? 0,
    targetFacilityIds: specOverride?.targetFacilityIds ?? [],
    targetProductIds: specOverride?.targetProductIds ?? [],
    closedRouteIds: specOverride?.closedRouteIds ?? [],
    coldChainExcursionBatchIds: specOverride?.coldChainExcursionBatchIds ?? [],
    horizonDays: specOverride?.horizonDays ?? 30,
    simulationPaths: specOverride?.simulationPaths ?? 120,
    budgetLimitPaise: specOverride?.budgetLimitPaise ?? 50000000,
    seed: specOverride?.seed ?? 202604,
  };

  const facilities: Facility[] = [
    {
      id: "FAC-DMS",
      name: "Central District Medical Store",
      facilityType: "district_store",
      regionLabel: "District HQ",
      coordinates: { x: 50, y: 50 },
      storageCapacityUnits: 50000,
      supportedStorage: ["ambient_15_25", "cool_8_15", "cold_2_8"],
      receivingDays: [0, 1, 2, 3, 4, 5, 6],
      maxDailyReceivingVolumeLiters: 2000,
      isSynthetic: true,
    },
    {
      id: "FAC-DH1",
      name: "North District Hospital",
      facilityType: "district_hospital",
      regionLabel: "North Zone",
      coordinates: { x: 26, y: 22 },
      storageCapacityUnits: 16000,
      supportedStorage: ["ambient_15_25", "cool_8_15", "cold_2_8"],
      receivingDays: [0, 1, 2, 3, 4, 5, 6],
      maxDailyReceivingVolumeLiters: 800,
      isSynthetic: true,
    },
    {
      id: "FAC-DH2",
      name: "East District Hospital",
      facilityType: "district_hospital",
      regionLabel: "East Zone",
      coordinates: { x: 80, y: 34 },
      storageCapacityUnits: 14000,
      supportedStorage: ["ambient_15_25", "cool_8_15", "cold_2_8"],
      receivingDays: [1, 2, 3, 4, 5, 6],
      maxDailyReceivingVolumeLiters: 700,
      isSynthetic: true,
    },
    {
      id: "FAC-CHC1",
      name: "Kaveri CHC",
      facilityType: "chc",
      regionLabel: "West Zone",
      coordinates: { x: 18, y: 58 },
      storageCapacityUnits: 6000,
      supportedStorage: ["ambient_15_25", "cool_8_15", "cold_2_8"],
      receivingDays: [1, 2, 3, 4, 5],
      maxDailyReceivingVolumeLiters: 350,
      isSynthetic: true,
    },
    {
      id: "FAC-CHC2",
      name: "Narmada CHC",
      facilityType: "chc",
      regionLabel: "South Zone",
      coordinates: { x: 54, y: 82 },
      storageCapacityUnits: 6000,
      supportedStorage: ["ambient_15_25", "cool_8_15"],
      receivingDays: [1, 2, 3, 4, 5],
      maxDailyReceivingVolumeLiters: 350,
      isSynthetic: true,
    },
    {
      id: "FAC-CHC3",
      name: "Godavari CHC",
      facilityType: "chc",
      regionLabel: "South-East Zone",
      coordinates: { x: 84, y: 74 },
      storageCapacityUnits: 5500,
      supportedStorage: ["ambient_15_25", "cool_8_15", "cold_2_8"],
      receivingDays: [1, 2, 3, 4, 5],
      maxDailyReceivingVolumeLiters: 300,
      isSynthetic: true,
    },
    {
      id: "FAC-PHC1",
      name: "Rampur Rural PHC",
      facilityType: "phc",
      regionLabel: "North-West",
      coordinates: { x: 14, y: 36 },
      storageCapacityUnits: 2500,
      supportedStorage: ["ambient_15_25", "cool_8_15"],
      receivingDays: [1, 2, 3, 4, 5],
      maxDailyReceivingVolumeLiters: 180,
      isSynthetic: true,
    },
    {
      id: "FAC-PHC2",
      name: "Sundarpur PHC",
      facilityType: "phc",
      regionLabel: "South-West",
      coordinates: { x: 28, y: 84 },
      storageCapacityUnits: 2500,
      supportedStorage: ["ambient_15_25", "cold_2_8"],
      receivingDays: [1, 3, 5],
      maxDailyReceivingVolumeLiters: 160,
      isSynthetic: true,
    },
    {
      id: "FAC-PHC3",
      name: "Chandpur PHC",
      facilityType: "phc",
      regionLabel: "North-East",
      coordinates: { x: 68, y: 18 },
      storageCapacityUnits: 2200,
      supportedStorage: ["ambient_15_25"],
      receivingDays: [2, 4, 6],
      maxDailyReceivingVolumeLiters: 150,
      isSynthetic: true,
    },
  ];

  const products: Product[] = [
    {
      id: "SKU-ORS-20",
      genericName: "Oral Rehydration Salts (ORS)",
      formulation: "Oral Powder Sachet",
      strength: "20.5 g/L",
      baseUnit: "sachets",
      packSize: 20,
      unitAcquisitionCostPaise: 450,
      unitVolumeCm3: 25,
      unitWeightGrams: 22,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 6,
      minOrderPacks: 5,
    },
    {
      id: "SKU-AMOX-500",
      genericName: "Amoxicillin",
      formulation: "Capsule",
      strength: "500 mg",
      baseUnit: "tablets",
      packSize: 10,
      unitAcquisitionCostPaise: 320,
      unitVolumeCm3: 8,
      unitWeightGrams: 6,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 7,
      minOrderPacks: 5,
    },
    {
      id: "SKU-PARA-500",
      genericName: "Paracetamol",
      formulation: "Tablet",
      strength: "500 mg",
      baseUnit: "tablets",
      packSize: 10,
      unitAcquisitionCostPaise: 120,
      unitVolumeCm3: 6,
      unitWeightGrams: 5,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_standard",
      defaultLeadTimeDays: 5,
      minOrderPacks: 10,
    },
    {
      id: "SKU-OXY-10",
      genericName: "Oxytocin",
      formulation: "Injection Ampoule",
      strength: "10 IU/mL",
      baseUnit: "ampoules",
      packSize: 5,
      unitAcquisitionCostPaise: 2400,
      unitVolumeCm3: 18,
      unitWeightGrams: 15,
      storageRequirement: "cold_2_8",
      minShelfLifeAtReceiptDays: 60,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 9,
      minOrderPacks: 2,
    },
    {
      id: "SKU-INS-40",
      genericName: "Human Insulin (Regular)",
      formulation: "Vial",
      strength: "40 IU/mL",
      baseUnit: "vials",
      packSize: 5,
      unitAcquisitionCostPaise: 14500,
      unitVolumeCm3: 35,
      unitWeightGrams: 40,
      storageRequirement: "cold_2_8",
      minShelfLifeAtReceiptDays: 60,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 10,
      minOrderPacks: 2,
    },
    {
      id: "SKU-CEF-1G",
      genericName: "Ceftriaxone",
      formulation: "Powder for Injection",
      strength: "1 g",
      baseUnit: "vials",
      packSize: 5,
      unitAcquisitionCostPaise: 5200,
      unitVolumeCm3: 40,
      unitWeightGrams: 48,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 8,
      minOrderPacks: 3,
    },
    {
      id: "SKU-MET-500",
      genericName: "Metformin",
      formulation: "Tablet",
      strength: "500 mg",
      baseUnit: "tablets",
      packSize: 10,
      unitAcquisitionCostPaise: 180,
      unitVolumeCm3: 7,
      unitWeightGrams: 6,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 120,
      logisticsPriorityClass: "essential_standard",
      defaultLeadTimeDays: 6,
      minOrderPacks: 10,
    },
    {
      id: "SKU-AML-5",
      genericName: "Amlodipine",
      formulation: "Tablet",
      strength: "5 mg",
      baseUnit: "tablets",
      packSize: 10,
      unitAcquisitionCostPaise: 160,
      unitVolumeCm3: 6,
      unitWeightGrams: 5,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 120,
      logisticsPriorityClass: "essential_standard",
      defaultLeadTimeDays: 6,
      minOrderPacks: 8,
    },
    {
      id: "SKU-ZINC-20",
      genericName: "Zinc Sulfate",
      formulation: "Dispersible Tablet",
      strength: "20 mg",
      baseUnit: "tablets",
      packSize: 10,
      unitAcquisitionCostPaise: 190,
      unitVolumeCm3: 7,
      unitWeightGrams: 6,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 6,
      minOrderPacks: 5,
    },
    {
      id: "SKU-AZI-500",
      genericName: "Azithromycin",
      formulation: "Tablet",
      strength: "500 mg",
      baseUnit: "tablets",
      packSize: 5,
      unitAcquisitionCostPaise: 980,
      unitVolumeCm3: 10,
      unitWeightGrams: 8,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_standard",
      defaultLeadTimeDays: 7,
      minOrderPacks: 4,
    },
    {
      id: "SKU-SAL-100",
      genericName: "Salbutamol",
      formulation: "Nebuliser Solution Bottle",
      strength: "5 mg/mL",
      baseUnit: "bottles",
      packSize: 2,
      unitAcquisitionCostPaise: 4200,
      unitVolumeCm3: 80,
      unitWeightGrams: 95,
      storageRequirement: "cool_8_15",
      minShelfLifeAtReceiptDays: 60,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 8,
      minOrderPacks: 2,
    },
    {
      id: "SKU-IFA-60",
      genericName: "Ferrous Sulfate + Folic Acid",
      formulation: "Tablet",
      strength: "60 mg / 400 mcg",
      baseUnit: "tablets",
      packSize: 10,
      unitAcquisitionCostPaise: 140,
      unitVolumeCm3: 6,
      unitWeightGrams: 5,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 120,
      logisticsPriorityClass: "supportive",
      defaultLeadTimeDays: 7,
      minOrderPacks: 10,
    },
    {
      id: "SKU-RL-500",
      genericName: "Ringer's Lactate",
      formulation: "IV Infusion Bottle",
      strength: "500 mL",
      baseUnit: "bottles",
      packSize: 5,
      unitAcquisitionCostPaise: 3800,
      unitVolumeCm3: 560,
      unitWeightGrams: 540,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 7,
      minOrderPacks: 4,
    },
    {
      id: "SKU-MAG-50",
      genericName: "Magnesium Sulfate",
      formulation: "Injection Ampoule",
      strength: "50% w/v",
      baseUnit: "ampoules",
      packSize: 5,
      unitAcquisitionCostPaise: 1900,
      unitVolumeCm3: 22,
      unitWeightGrams: 25,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 9,
      minOrderPacks: 2,
    },
    {
      id: "SKU-ART-80",
      genericName: "Artemether-Lumefantrine",
      formulation: "Tablet",
      strength: "80/480 mg",
      baseUnit: "tablets",
      packSize: 6,
      unitAcquisitionCostPaise: 1650,
      unitVolumeCm3: 10,
      unitWeightGrams: 9,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 10,
      minOrderPacks: 3,
    },
    {
      id: "SKU-ALB-400",
      genericName: "Albendazole",
      formulation: "Chewable Tablet",
      strength: "400 mg",
      baseUnit: "tablets",
      packSize: 10,
      unitAcquisitionCostPaise: 210,
      unitVolumeCm3: 7,
      unitWeightGrams: 6,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 120,
      logisticsPriorityClass: "supportive",
      defaultLeadTimeDays: 7,
      minOrderPacks: 5,
    },
    {
      id: "SKU-ADR-1",
      genericName: "Adrenaline (Epinephrine)",
      formulation: "Injection Ampoule",
      strength: "1 mg/mL",
      baseUnit: "ampoules",
      packSize: 5,
      unitAcquisitionCostPaise: 1500,
      unitVolumeCm3: 15,
      unitWeightGrams: 14,
      storageRequirement: "cool_8_15",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_high",
      defaultLeadTimeDays: 8,
      minOrderPacks: 2,
    },
    {
      id: "SKU-DEX-4",
      genericName: "Dexamethasone",
      formulation: "Injection Vial",
      strength: "4 mg/mL",
      baseUnit: "vials",
      packSize: 5,
      unitAcquisitionCostPaise: 2200,
      unitVolumeCm3: 24,
      unitWeightGrams: 28,
      storageRequirement: "ambient_15_25",
      minShelfLifeAtReceiptDays: 90,
      logisticsPriorityClass: "essential_standard",
      defaultLeadTimeDays: 7,
      minOrderPacks: 3,
    },
  ];

  // Build bidirectional hub-and-spoke + neighboring CHC routes
  const routes: Route[] = [];
  const nonHub = facilities.filter((f) => f.id !== "FAC-DMS");
  for (const f of nonHub) {
    const isFar = f.id === "FAC-PHC2" || f.id === "FAC-CHC3";
    const rtOutId = `RT-DMS-${f.id.replace("FAC-", "")}`;
    const rtInId = `RT-${f.id.replace("FAC-", "")}-DMS`;
    routes.push({
      id: rtOutId,
      fromFacilityId: "FAC-DMS",
      toFacilityId: f.id,
      travelTimeHours: isFar ? 8 : 4,
      simulatedCostPaise: isFar ? 65000 : 38000,
      maxVolumeLiters: 300,
      maxWeightKg: 240,
      coldChainCapable: f.supportedStorage.includes("cold_2_8"),
      active: !spec.closedRouteIds.includes(rtOutId),
      blockedReason: spec.closedRouteIds.includes(rtOutId) ? "Closed in scenario" : undefined,
    });
    routes.push({
      id: rtInId,
      fromFacilityId: f.id,
      toFacilityId: "FAC-DMS",
      travelTimeHours: isFar ? 8 : 4,
      simulatedCostPaise: isFar ? 65000 : 38000,
      maxVolumeLiters: 200,
      maxWeightKg: 160,
      coldChainCapable: f.supportedStorage.includes("cold_2_8"),
      active: !spec.closedRouteIds.includes(rtInId),
      blockedReason: spec.closedRouteIds.includes(rtInId) ? "Closed in scenario" : undefined,
    });
  }
  // Inter-facility lateral routes
  routes.push(
    {
      id: "RT-DH1-PHC1",
      fromFacilityId: "FAC-DH1",
      toFacilityId: "FAC-PHC1",
      travelTimeHours: 3,
      simulatedCostPaise: 24000,
      maxVolumeLiters: 140,
      maxWeightKg: 100,
      coldChainCapable: false,
      active: !spec.closedRouteIds.includes("RT-DH1-PHC1"),
    },
    {
      id: "RT-CHC1-PHC2",
      fromFacilityId: "FAC-CHC1",
      toFacilityId: "FAC-PHC2",
      travelTimeHours: 4,
      simulatedCostPaise: 29000,
      maxVolumeLiters: 140,
      maxWeightKg: 100,
      coldChainCapable: true,
      active: !spec.closedRouteIds.includes("RT-CHC1-PHC2"),
    },
    {
      id: "RT-DH2-CHC3",
      fromFacilityId: "FAC-DH2",
      toFacilityId: "FAC-CHC3",
      travelTimeHours: 5,
      simulatedCostPaise: 32000,
      maxVolumeLiters: 180,
      maxWeightKg: 130,
      coldChainCapable: true,
      active: !spec.closedRouteIds.includes("RT-DH2-CHC3"),
    }
  );

  const batches: Batch[] = [];
  const consumptionHistory: ConsumptionRecord[] = [];
  const dataQualityIssues: DataQualityIssue[] = [];
  const latentFutureDemand: Record<string, Record<string, number>> = {};

  const rng = createSeededRng(spec.seed);

  for (const fac of facilities) {
    for (const prod of products) {
      // Skip cold-chain products at facilities without cold-chain storage
      if (!fac.supportedStorage.includes(prod.storageRequirement)) {
        continue;
      }

      const pairSeed = hashStringSeed(`${fac.id}::${prod.id}::${spec.seed}`);
      const pairRng = createSeededRng(pairSeed);

      // Assign demand regime
      const isStore = fac.facilityType === "district_store";
      const isZero = !isStore && prod.id === "SKU-ART-80" && fac.id === "FAC-PHC3";
      const isShortHistory = prod.id === "SKU-DEX-4" && fac.id === "FAC-PHC2";
      const isSurge = prod.id === "SKU-ORS-20" && (fac.id === "FAC-PHC1" || fac.id === "FAC-CHC1");
      const isIntermittent =
        prod.id === "SKU-MAG-50" || prod.id === "SKU-ADR-1" || prod.id === "SKU-OXY-10";

      const baseDaily = isZero
        ? 0
        : isStore
          ? 2 + Math.floor(pairRng() * 4)
          : fac.facilityType === "district_hospital"
            ? 3 + Math.floor(pairRng() * 5)
            : 1 + Math.floor(pairRng() * 3);

      // Create realistic stock batches: some critical low stock, some healthy, some near expiry at DMS/DH
      const isAtRiskPair =
        (fac.id === "FAC-PHC1" && prod.id === "SKU-ORS-20") ||
        (fac.id === "FAC-PHC2" && prod.id === "SKU-INS-40") ||
        (fac.id === "FAC-CHC1" && prod.id === "SKU-AMOX-500") ||
        (fac.id === "FAC-DH1" && prod.id === "SKU-OXY-10");

      if (isAtRiskPair) {
        batches.push({
          id: `B-${fac.id.replace("FAC-", "")}-${prod.id}-1`,
          facilityId: fac.id,
          productId: prod.id,
          quantity: prod.packSize, // 1 pack -> ~2-4 days cover!
          expiryDate: addDays(asOfDate, 95),
          status: "available",
          provenance: "District Allocation",
          receivedDate: addDays(asOfDate, -25),
        });
      } else if (isStore) {
        // Store has surplus + one near-expiry batch for key items
        batches.push({
          id: `B-DMS-${prod.id}-EXP`,
          facilityId: fac.id,
          productId: prod.id,
          quantity: prod.packSize * 8,
          expiryDate: addDays(asOfDate, 24),
          status: "available",
          provenance: "Central Buffer",
          receivedDate: addDays(asOfDate, -90),
        });
        batches.push({
          id: `B-DMS-${prod.id}-MAIN`,
          facilityId: fac.id,
          productId: prod.id,
          quantity: prod.packSize * 22,
          expiryDate: addDays(asOfDate, 210),
          status: "available",
          provenance: "Routine Supplier Receipt",
          receivedDate: addDays(asOfDate, -14),
        });
      } else {
        batches.push({
          id: `B-${fac.id.replace("FAC-", "")}-${prod.id}-1`,
          facilityId: fac.id,
          productId: prod.id,
          quantity: prod.packSize * (3 + Math.floor(pairRng() * 6)),
          expiryDate: addDays(asOfDate, 80 + Math.floor(pairRng() * 140)),
          status: "available",
          provenance: "Routine District Replenishment",
          receivedDate: addDays(asOfDate, -20),
        });
      }

      // Add a quarantined/excursion batch for realism
      if (fac.id === "FAC-DH2" && prod.id === "SKU-INS-40") {
        batches.push({
          id: "B-DH2-INS-EXC",
          facilityId: fac.id,
          productId: prod.id,
          quantity: 25,
          expiryDate: addDays(asOfDate, 100),
          status: "temp_excursion_blocked",
          provenance: "Cold-chain excursion alert #44",
          receivedDate: addDays(asOfDate, -5),
        });
      }

      // 180 days of history
      const startOffset = isShortHistory ? -5 : -179;
      for (let offset = startOffset; offset <= 0; offset++) {
        const d = addDays(asOfDate, offset);
        const dow = dayOfWeek(d);
        const weekendFactor = dow === 0 ? 0.6 : 1.05;
        const surgeFactor = isSurge && offset > -14 ? 2.1 : 1.0;

        let demand = 0;
        if (isZero) {
          demand = 0;
        } else if (isIntermittent) {
          demand = pairRng() < 0.28 ? Math.max(1, Math.round(baseDaily * 1.6)) : 0;
        } else {
          const noise = 0.75 + pairRng() * 0.5;
          demand = Math.max(0, Math.round(baseDaily * weekendFactor * surgeFactor * noise));
        }

        // Inject realistic data-quality cases
        const isMissing = fac.id === "FAC-CHC1" && prod.id === "SKU-AMOX-500" && offset === -3;
        const isCensored = fac.id === "FAC-PHC1" && prod.id === "SKU-ORS-20" && offset === -1;

        consumptionHistory.push({
          id: `CON-${d}-${fac.id}-${prod.id}`,
          date: d,
          facilityId: fac.id,
          productId: prod.id,
          dispensedUnits: isMissing ? 0 : isCensored ? Math.min(demand, 2) : demand,
          observedAvailableUnits: isCensored ? 2 : demand + 15,
          isMissing,
          isStockoutCensored: isCensored,
          qualityNote: isMissing
            ? "Missing daily report"
            : isCensored
              ? "Stockout-censored dispensing"
              : undefined,
        });
      }

      // Future 45 days latent truth (hidden from forecaster/planner)
      for (let day = 1; day <= 45; day++) {
        const d = addDays(asOfDate, day);
        if (!latentFutureDemand[d]) latentFutureDemand[d] = {};
        const dow = dayOfWeek(d);
        const weekendFactor = dow === 0 ? 0.6 : 1.05;
        const surgeFactor = isSurge ? 1.8 : 1.0;
        let trueDemand = 0;
        if (isZero) {
          trueDemand = 0;
        } else if (isIntermittent) {
          trueDemand = rng() < 0.28 ? Math.max(1, Math.round(baseDaily * 1.6)) : 0;
        } else {
          trueDemand = Math.max(
            0,
            Math.round(baseDaily * weekendFactor * surgeFactor * (0.75 + rng() * 0.5))
          );
        }
        latentFutureDemand[d]![`${fac.id}::${prod.id}`] = Math.round(
          trueDemand * spec.demandMultiplier
        );
      }
    }
  }

  for (const b of batches) {
    if (spec.coldChainExcursionBatchIds.includes(b.id)) {
      b.status = "temp_excursion_blocked";
    }
  }

  dataQualityIssues.push(
    {
      id: "DQ-1",
      facilityId: "FAC-CHC1",
      productId: "SKU-AMOX-500",
      date: addDays(asOfDate, -3),
      issueType: "missing_day",
      rawValue: "NULL (unreported)",
      detectedIssue: "Missing daily dispensing log; must not be treated as zero demand.",
      proposedCorrection: "Exclude from zero-demand count; impute from 14-day window.",
      acceptedResult: "Flagged missing; excluded from point average.",
      quarantined: false,
    },
    {
      id: "DQ-2",
      facilityId: "FAC-PHC1",
      productId: "SKU-ORS-20",
      date: addDays(asOfDate, -1),
      issueType: "stockout_censored",
      rawValue: "2 sachets dispensed (0 closing stock)",
      detectedIssue: "Dispensed units capped by available stock (stockout censoring).",
      proposedCorrection: "Retain censoring flag; widen uncertainty interval.",
      acceptedResult: "Censored flag preserved for forecaster.",
      quarantined: false,
    },
    {
      id: "DQ-3",
      facilityId: "FAC-DH1",
      productId: "SKU-PARA-500",
      date: addDays(asOfDate, -6),
      issueType: "duplicate_record_id",
      rawValue: "CON-DUP-9921 (120 tablets)",
      detectedIssue: "Duplicate event ID submitted twice during sync.",
      proposedCorrection: "Deduplicate by validated event ID.",
      acceptedResult: "Single event retained; duplicate dropped.",
      quarantined: false,
    },
    {
      id: "DQ-4",
      facilityId: "FAC-CHC2",
      productId: "SKU-RL-500",
      date: addDays(asOfDate, -4),
      issueType: "ambiguous_unit",
      rawValue: "10 'boxes' (unspecified pack size)",
      detectedIssue: "Unit 'boxes' cannot be safely mapped without pack verification.",
      proposedCorrection: "Quarantine record until store manager confirms 5-bottle pack.",
      acceptedResult: "Quarantined; excluded from automated demand fit.",
      quarantined: true,
    },
    {
      id: "DQ-5",
      facilityId: "FAC-DMS",
      productId: "SKU-CEF-1G",
      date: addDays(asOfDate, -8),
      issueType: "negative_consumption",
      rawValue: "-15 vials (ward return)",
      detectedIssue: "Legitimate ward return / stock adjustment, not negative patient demand.",
      proposedCorrection: "Classify as positive stock adjustment; exclude from demand series.",
      acceptedResult: "Recorded as ledger adjustment.",
      quarantined: false,
    }
  );

  const supplierOrders: SupplierOrder[] = [
    {
      id: "PO-DMS-201",
      facilityId: "FAC-DMS",
      productId: "SKU-ORS-20",
      quantity: 1000,
      status: "placed",
      orderDate: addDays(asOfDate, -3),
      expectedArrivalDate: addDays(asOfDate, 4 + spec.supplierDelayDays),
      leadTimeDays: 7,
      remainingShelfLifeAtReceiptDays: 240,
      unitCostPaise: 450,
    },
    {
      id: "PO-DH1-202",
      facilityId: "FAC-DH1",
      productId: "SKU-OXY-10",
      quantity: 100,
      status: "placed",
      orderDate: addDays(asOfDate, -2),
      expectedArrivalDate: addDays(asOfDate, 7 + spec.supplierDelayDays),
      leadTimeDays: 9,
      remainingShelfLifeAtReceiptDays: 180,
      unitCostPaise: 2400,
    },
  ];

  const events: LedgerEvent[] = batches.map((b) => ({
    eventId: `open::${b.id}`,
    date: asOfDate,
    type: "opening_balance",
    facilityId: b.facilityId,
    productId: b.productId,
    batchId: b.id,
    quantity: b.quantity,
  }));

  return {
    spec,
    facilities,
    products,
    routes,
    initialLedger: {
      asOfDate,
      revision: 1,
      batches,
      reservations: [],
      inTransit: [],
      supplierOrders,
      events,
      processedEventIds: events.map((e) => e.eventId),
      auditEvents: [],
      unmetDemandByFacilityProduct: {},
    },
    consumptionHistory,
    dataQualityIssues,
    latentFutureDemand,
  };
}

/**
 * Generates deterministic synthetic scenario data (`challenge_example`, `infeasible_case`,
 * or `district_network`) while keeping simulator-only `latentFutureDemand` separate from observable history.
 */
export function buildSeededScenario(
  scenarioId: ScenarioSpec["scenarioId"],
  specOverride?: Partial<ScenarioSpec>
): SeededScenarioData {
  if (scenarioId === "challenge_example" || scenarioId === "infeasible_case") {
    return buildChallengeExampleData(scenarioId, specOverride);
  }
  return buildDistrictNetworkData(specOverride);
}
