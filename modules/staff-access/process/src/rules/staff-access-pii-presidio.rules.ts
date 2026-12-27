/**
 * Pure folding for `pii.presidio_by_org`: data-privacy's tallied Presidio batches summed per day,
 * and per organization with its PII levels and reasons.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { PiiUsageRow } from "./staff-access-pii-usage.rules.ts";
import { plainWordOf } from "./staff-access-platform-function.rules.ts";

type PresidioFigures = { batches: number; strings: number; characters: number };
type LastSeen = PresidioFigures & { lastDay: number };
type PresidioReason = LastSeen & { level: string; reason: string };

export type PresidioFold = PresidioFigures & {
  days: (PresidioFigures & { day: number; organizations: number })[];
  organizations: (LastSeen & { organizationId: string; reasons: PresidioReason[] })[];
};

const PRESIDIO_USE = "presidio";
const nothing = (): PresidioFigures => ({ batches: 0, strings: 0, characters: 0 });

function add({ sums, row }: { sums: PresidioFigures; row: PiiUsageRow }): void {
  sums.batches += row.batches;
  sums.strings += row.texts;
  sums.characters += row.characters;
}

/** The value at `key`, made by `create` when it is the first. */
function entryOf<Key, Value>({
  map,
  key,
  create,
}: {
  map: Map<Key, Value>;
  key: Key;
  create: () => Value;
}): Value {
  const known = map.get(key);
  if (known !== undefined) return known;
  const made = create();
  map.set(key, made);
  return made;
}

/** A tallied outcome is "<level>:<reason>"; each is answered as one plain word. */
function levelAndReasonOf(outcome: string): { level: string; reason: string } {
  const [level = "", reason = ""] = outcome.split(":", 2);
  return { level: plainWordOf(level), reason: plainWordOf(reason) };
}

/** Presidio's rows of the usage, days oldest first and each organization's reasons most first. */
export function foldPresidioUsage(usage: readonly PiiUsageRow[]): PresidioFold {
  const total = nothing();
  const days = new Map<number, PresidioFigures & { seen: Set<string> }>();
  const organizations = new Map<string, LastSeen & { reasons: Map<string, PresidioReason> }>();
  for (const row of usage) {
    if (row.use !== PRESIDIO_USE) continue;
    const day = entryOf({
      map: days,
      key: row.day,
      create: () => ({ ...nothing(), seen: new Set<string>() }),
    });
    day.seen.add(row.organizationId);
    const organization = entryOf({
      map: organizations,
      key: row.organizationId,
      create: () => ({ ...nothing(), lastDay: row.day, reasons: new Map() }),
    });
    const words = levelAndReasonOf(row.outcome);
    const reason = entryOf({
      map: organization.reasons,
      key: `${words.level}:${words.reason}`,
      create: () => ({ ...words, ...nothing(), lastDay: row.day }),
    });
    for (const sums of [total, day, organization, reason]) add({ sums, row });
    organization.lastDay = Math.max(organization.lastDay, row.day);
    reason.lastDay = Math.max(reason.lastDay, row.day);
  }
  return {
    ...total,
    days: [...days.entries()]
      .toSorted(([a], [b]) => a - b)
      .map(([day, { seen, ...sums }]) => ({ day, organizations: seen.size, ...sums })),
    organizations: [...organizations.entries()].map(([organizationId, { reasons, ...sums }]) => ({
      organizationId,
      ...sums,
      reasons: [...reasons.values()].toSorted((a, b) => b.batches - a.batches),
    })),
  };
}
