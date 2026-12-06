export type ReviewProfileId = "quick" | "balanced" | "deep";
export type EngineVariant = "lite" | "full";
export type SearchBudget = { kind: "nodes" | "time"; value: number };

export type ReviewProfile = {
  id: ReviewProfileId;
  label: string;
  engine: EngineVariant;
  budgetKind: SearchBudget["kind"];
  scanBudget: number;
  criticalMultiplier: number;
};

export const REVIEW_PROFILES: readonly ReviewProfile[] = [
  { id: "quick", label: "Quick · Lite Single", engine: "lite", budgetKind: "nodes", scanBudget: 40_000, criticalMultiplier: 2.5 },
  { id: "balanced", label: "Balanced · Lite Single", engine: "lite", budgetKind: "nodes", scanBudget: 180_000, criticalMultiplier: 3 },
  { id: "deep", label: "Deep · Full Single", engine: "full", budgetKind: "time", scanBudget: 400, criticalMultiplier: 5 },
];

export const DEFAULT_REVIEW_PROFILE: ReviewProfileId = "quick";

export function resolveSearchBudget(profile: ReviewProfile, configuredScanBudget = profile.scanBudget) {
  const scanValue = Math.max(1, Math.floor(configuredScanBudget));
  const criticalValue = Math.max(scanValue, Math.floor(scanValue * profile.criticalMultiplier));
  return {
    scan: { kind: profile.budgetKind, value: scanValue } satisfies SearchBudget,
    critical: { kind: profile.budgetKind, value: criticalValue } satisfies SearchBudget,
  };
}

export function toGoCommand(budget: SearchBudget) {
  return budget.kind === "nodes" ? `go nodes ${Math.max(1, Math.floor(budget.value))}` : `go movetime ${Math.max(1, Math.floor(budget.value))}`;
}
