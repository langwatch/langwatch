import {
  GROWTH_INCLUDED_RETENTION_DAYS,
  GROWTH_RETENTION_OPTIONS,
  INDEFINITE_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  type RetentionCategory,
  type RetentionScopeType,
} from "@langwatch/data-retention-contract";
import { createListCollection } from "@langwatch/design-system/primitives";
import { Building2, Folder, Users } from "lucide-react";

export const CATEGORY_LABELS: Record<RetentionCategory, string> = {
  traces: "Traces & Spans",
  scenarios: "Scenarios",
  experiments: "Experiments",
};

export const SCOPE_ICON: Record<RetentionScopeType, typeof Building2> = {
  ORGANIZATION: Building2,
  TEAM: Users,
  PROJECT: Folder,
};

// Retention is always stored in days, but the picker speaks human time. All
// units round-trip through whole weeks so the resulting day count is always
// a valid 7-multiple — 1 month = 4 weeks (28 days), 1 year = 52 weeks (364
// days). This is the same calendar arithmetic ClickHouse partition pruning
// expects.
export const DAYS_PER_UNIT = { weeks: 7, months: 28, years: 364 } as const;
export type RetentionUnit = keyof typeof DAYS_PER_UNIT;

export const RETENTION_UNIT_LABELS: Record<RetentionUnit, string> = {
  weeks: "weeks",
  months: "months",
  years: "years",
};

export const retentionUnitCollection = createListCollection({
  items: (Object.keys(DAYS_PER_UNIT) as RetentionUnit[]).map((u) => ({
    value: u,
    label: RETENTION_UNIT_LABELS[u],
  })),
});

export type RetentionPreset = { value: string; label: string; days: number };

/**
 * The menu a paid plan picks from: one and two weeks, the Growth options offered at upgrade
 * and five years, cut at the plan's maximum. A custom whole-week value sits below it. The server
 * re-enforces the range at the mutation boundary; this list only shapes the UI.
 */
export const RETENTION_PRESETS: RetentionPreset[] = [
  { value: "7", label: "7 days", days: 7 },
  { value: "14", label: "14 days", days: 14 },
  ...GROWTH_RETENTION_OPTIONS.map((option) => ({
    value: String(option.days),
    label: option.label,
    days: option.days,
  })),
  { value: "1827", label: "5 years", days: 1827 },
];

/**
 * A new policy opens on "30 days", never on the shortest length, so Create deletes nothing by
 * surprise.
 */
export const DEFAULT_RETENTION_PRESET_VALUE = String(GROWTH_RETENTION_OPTIONS[0].days);

/** Select value for a grandfathered policy whose stored retention isn't offered
 *  on the org's current plan. Rendered read-only so editing never silently
 *  coerces (or shortens → deletes) an out-of-menu value. */
export const LEGACY_PRESET_VALUE = "legacy";

/** Human label for the read-only legacy option. */
export function legacyLabel(days: number): string {
  return days === INDEFINITE_RETENTION_DAYS
    ? "Current: keep forever (legacy)"
    : `Current: ${days} days (legacy)`;
}

export type RetentionMenuItem = { value: string; label: string; disabled?: boolean };

/** Whether saving `retentionDays` adds storage to the bill, so it goes through the billed write. */
export function retentionLengthBillsStorage({
  storageBilled,
  retentionDays,
}: {
  storageBilled: boolean;
  retentionDays: number;
}): boolean {
  if (!storageBilled) return false;
  return (
    retentionDays === INDEFINITE_RETENTION_DAYS || retentionDays > GROWTH_INCLUDED_RETENTION_DAYS
  );
}

/** Why a billed length is greyed out for a reader who cannot change the subscription. */
export const BILLED_LENGTH_LOCKED_NOTE = "needs billing access";

function lockedWhenBilled({
  item,
  days,
  billedLocked,
}: {
  item: RetentionMenuItem;
  days: number;
  billedLocked: boolean;
}): RetentionMenuItem {
  if (!billedLocked || !retentionLengthBillsStorage({ storageBilled: true, retentionDays: days })) {
    return item;
  }
  return { ...item, label: `${item.label} (${BILLED_LENGTH_LOCKED_NOTE})`, disabled: true };
}

/**
 * Builds the retention menu (legacy, presets up to the plan's maximum, keep-forever for admins,
 * custom). `billedLocked` disables the lengths that bill storage, for a reader without
 * `subscription:manage`.
 */
export function buildRetentionMenuItems({
  isPlatformAdmin,
  legacyDays,
  billedLocked = false,
  maxRetentionDays = MAX_RETENTION_DAYS,
}: {
  isPlatformAdmin: boolean;
  legacyDays: number | null;
  billedLocked?: boolean;
  maxRetentionDays?: number;
}): RetentionMenuItem[] {
  return [
    ...(legacyDays !== null
      ? [{ value: LEGACY_PRESET_VALUE, label: legacyLabel(legacyDays) }]
      : []),
    ...RETENTION_PRESETS.filter((p) => p.days <= maxRetentionDays).map((p) =>
      lockedWhenBilled({ item: { value: p.value, label: p.label }, days: p.days, billedLocked }),
    ),
    ...(isPlatformAdmin
      ? [
          lockedWhenBilled({
            item: { value: INDEFINITE_PRESET_VALUE, label: "No retention (keep forever)" },
            days: INDEFINITE_RETENTION_DAYS,
            billedLocked,
          }),
        ]
      : []),
    { value: CUSTOM_PRESET_VALUE, label: "Custom…" },
  ];
}

export const CUSTOM_PRESET_VALUE = "custom";

/** The "keep forever" option's select value — the stringified indefinite
 *  sentinel. Only offered to platform admins (see AddOverrideDrawer); the
 *  mutation route authorizes it independently. */
export const INDEFINITE_PRESET_VALUE = String(INDEFINITE_RETENTION_DAYS);

export const BINDING_SCOPE_TIERS: Record<RetentionScopeType, number> = {
  ORGANIZATION: 0,
  TEAM: 1,
  PROJECT: 2,
};
