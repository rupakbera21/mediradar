"use client";

import React from "react";
import { AlertOctagon, AlertTriangle, CheckCircle2, Info } from "lucide-react";
import type { RiskResult } from "@/types/domain";

interface RiskBadgeProps {
  tier: RiskResult["riskTier"];
}

const TIER_CONFIG: Record<
  RiskResult["riskTier"],
  { label: string; classes: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  critical: {
    label: "Critical",
    classes:
      "border-[var(--status-crit)] bg-[var(--status-crit-bg)] text-[var(--status-crit)]",
    Icon: AlertOctagon,
  },
  high: {
    label: "High Risk",
    classes:
      "border-[var(--status-warn)] bg-[var(--status-warn-bg)] text-[var(--status-warn)]",
    Icon: AlertTriangle,
  },
  moderate: {
    label: "Watch",
    classes:
      "border-[var(--border-default)] bg-[var(--bg-subtle)] text-[var(--text-primary)]",
    Icon: Info,
  },
  low: {
    label: "Covered",
    classes:
      "border-[var(--status-ok)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]",
    Icon: CheckCircle2,
  },
};

/** Accessible risk tier badge encoding severity via text label, icon shape, and color token. */
export function RiskBadge({ tier }: RiskBadgeProps) {
  const cfg = TIER_CONFIG[tier];
  const Icon = cfg.Icon;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-semibold ${cfg.classes}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{cfg.label}</span>
    </span>
  );
}
