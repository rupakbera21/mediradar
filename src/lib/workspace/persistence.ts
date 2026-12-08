import {
  WorkspacePersistenceSchema,
  type DemoRole,
  type PurchaseProposal,
  type ScenarioSpec,
  type TransferProposal,
  type WorkspacePersistence,
} from "@/types/domain";
import type { LedgerState } from "@/lib/inventory/ledger";

export const WORKSPACE_STORAGE_KEY = "mediradar:workspace:v1";

export interface LoadedWorkspace {
  spec: ScenarioSpec;
  role: DemoRole;
  ledger?: LedgerState;
  committedTransfers: TransferProposal[];
  committedPurchases: PurchaseProposal[];
  recoveredFromCorrupt: boolean;
}

/** Loads and validates persisted synthetic workspace state, recovering safely from corrupt JSON. */
export function loadWorkspaceFromStorage(fallbackSpec: ScenarioSpec): LoadedWorkspace {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return {
        spec: fallbackSpec,
        role: "pharmacist",
        committedTransfers: [],
        committedPurchases: [],
        recoveredFromCorrupt: false,
      };
    }

    const raw = window.localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) {
      return {
        spec: fallbackSpec,
        role: "pharmacist",
        committedTransfers: [],
        committedPurchases: [],
        recoveredFromCorrupt: false,
      };
    }

    const json = JSON.parse(raw) as unknown;
    const parsed = WorkspacePersistenceSchema.safeParse(json);
    if (!parsed.success) {
      window.localStorage.removeItem(WORKSPACE_STORAGE_KEY);
      return {
        spec: fallbackSpec,
        role: "pharmacist",
        committedTransfers: [],
        committedPurchases: [],
        recoveredFromCorrupt: true,
      };
    }

    return {
      spec: parsed.data.spec,
      role: parsed.data.role,
      ledger: parsed.data.ledger,
      committedTransfers: parsed.data.committedTransfers,
      committedPurchases: parsed.data.committedPurchases,
      recoveredFromCorrupt: false,
    };
  } catch {
    try {
      window.localStorage.removeItem(WORKSPACE_STORAGE_KEY);
    } catch {
      // Ignore storage failures
    }
    return {
      spec: fallbackSpec,
      role: "pharmacist",
      committedTransfers: [],
      committedPurchases: [],
      recoveredFromCorrupt: true,
    };
  }
}

export function saveWorkspaceToStorage(payload: WorkspacePersistence): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const parsed = WorkspacePersistenceSchema.safeParse(payload);
    if (!parsed.success) return;
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(parsed.data));
  } catch {
    // Ignore storage quota or unavailable localStorage errors
  }
}

export function clearWorkspaceStorage(): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.removeItem(WORKSPACE_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
