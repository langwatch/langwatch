/**
 * The platform ops functions' pure decisions (ADR-202): plain words or "other", upgrade error
 * codes, the 12 UTC months, how a project ran an evaluator type, and PII fallback folds.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { Instant } from "@langwatch/time";

import { asKnownErrorType } from "../features/traces/rules/trace-vocabulary.rules.ts";

const OTHER = "other";
const PLAIN_WORD = /^[a-z][a-z0-9_-]{0,39}$/;
const RELEASE = /^[0-9A-Za-z.+-]{1,64}$/;
const IMAGE_TAG = /^[A-Za-z0-9._-]{1,128}$/;
const LEADING_CODE = /^([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?=$|[:\s])/;

/** A stored role, state or mode as one plain lower-case word, else "other". */
export function plainWordOf(value: string): string {
  return PLAIN_WORD.test(value) ? value : OTHER;
}

/** Counts keyed by stored word, re-keyed by {@link plainWordOf}; words that collapse are summed. */
export function countsByPlainWord(
  counts: Readonly<Record<string, number>>,
): Record<string, number> {
  const summed = new Map<string, number>();
  for (const [word, count] of Object.entries(counts)) {
    const plain = plainWordOf(word);
    summed.set(plain, (summed.get(plain) ?? 0) + count);
  }
  return Object.fromEntries(summed);
}

export function releaseOf(value: string): string {
  return RELEASE.test(value) ? value : OTHER;
}

/** An image reference's tag, without registry, repository or digest; digest-only is "other". */
export function imageTagOf(image: string): string {
  const [reference = "", digest] = image.split("@");
  const name = reference.slice(reference.lastIndexOf("/") + 1);
  const colon = name.lastIndexOf(":");
  if (colon < 0) return name === "" || digest !== undefined ? OTHER : "latest";
  const tag = name.slice(colon + 1);
  return IMAGE_TAG.test(tag) ? tag : OTHER;
}

/** A step's error text as the registered code it opens with, a known shape, else "other". */
export function upgradeErrorCodeOf(lastError: string): string {
  const text = lastError.trim();
  if (text.startsWith("failed on ")) return "targets_failed";
  if (text.includes("declares no such step")) return "step_not_declared";
  return asKnownErrorType({ value: LEADING_CODE.exec(text)?.[1] ?? "" }) ?? OTHER;
}

export type UtcMonth = Readonly<{ key: string; since: number; until: number }>;

/** The `count` UTC months up to the one `at` falls in, oldest first; the last ends at `at`. */
export function utcMonthsUntil({ at, count }: { at: Instant; count: number }): UtcMonth[] {
  const current = at.toZonedDateTimeISO("UTC").with({ day: 1 }).startOfDay();
  return Array.from({ length: count }, (_, index) => {
    const start = current.subtract({ months: count - 1 - index });
    const next = start.add({ months: 1 });
    const startMs = start.epochMilliseconds;
    return {
      key: `${start.year}-${String(start.month).padStart(2, "0")}`,
      since: startMs,
      until: Math.min(next.epochMilliseconds, at.epochMilliseconds),
    };
  });
}

export type EvaluatorKind = "monitor" | "guardrail" | "experiment" | "api";

/** The parts of a monitor that say how it runs an evaluator. */
export type MonitorKindFacts = Readonly<{
  id: string;
  experimentId: string | null;
  executionMode: string;
}>;

/**
 * How a project ran an evaluator type, from the evaluators behind its runs: a known monitor by
 * its own kind, else a guardrail run as "guardrail" and anything else as "api". Sorted.
 */
export function evaluatorKindsOf({
  evaluators,
  monitors,
}: {
  evaluators: readonly { evaluatorId: string; guardrail: boolean }[];
  monitors: readonly MonitorKindFacts[];
}): EvaluatorKind[] {
  const byId = new Map(monitors.map((monitor) => [monitor.id, monitor]));
  const kinds = new Set<EvaluatorKind>();
  for (const evaluator of evaluators) {
    const monitor = byId.get(evaluator.evaluatorId);
    if (monitor) kinds.add(monitorKindOf(monitor));
    else kinds.add(evaluator.guardrail ? "guardrail" : "api");
  }
  return [...kinds].toSorted();
}

function monitorKindOf(monitor: MonitorKindFacts): EvaluatorKind {
  if (monitor.experimentId !== null) return "experiment";
  return monitor.executionMode === "AS_GUARDRAIL" ? "guardrail" : "monitor";
}

/** One tallied count: one organization's batches with one outcome on one UTC day. */
export type OutcomeTally = Readonly<{
  day: number;
  organizationId: string;
  outcome: string;
  batches: number;
}>;

type ReasonCounts = Record<string, number>;

/** The fallbacks of a fold: per day, per organization, and the totals over both. */
export type FallbackFold = {
  fallbacks: number;
  modelBatches: number;
  organizationsAffected: number;
  days: {
    day: number;
    modelBatches: number;
    fallbacks: number;
    fallbacksByReason: ReasonCounts;
    organizations: number;
  }[];
  organizations: {
    organizationId: string;
    fallbacks: number;
    fallbacksByReason: ReasonCounts;
    modelBatches: number;
  }[];
};

/**
 * Tallied outcomes folded into fallbacks: `answered` outcomes count as model batches, every
 * other one as a fallback by its reason (a reason that is not a plain word reads as "other").
 * Only organizations with a fallback are listed; days come oldest first.
 */
export function foldFallbacks({
  tallies,
  answered,
}: {
  tallies: readonly OutcomeTally[];
  answered: readonly string[];
}): FallbackFold {
  const days = new Map<number, FallbackFold["days"][number] & { fellBack: Set<string> }>();
  const organizations = new Map<string, FallbackFold["organizations"][number]>();
  for (const tally of tallies) {
    const day = days.get(tally.day) ?? {
      day: tally.day,
      modelBatches: 0,
      fallbacks: 0,
      fallbacksByReason: {},
      organizations: 0,
      fellBack: new Set<string>(),
    };
    const organization = organizations.get(tally.organizationId) ?? {
      organizationId: tally.organizationId,
      fallbacks: 0,
      fallbacksByReason: {},
      modelBatches: 0,
    };
    if (answered.includes(tally.outcome)) {
      day.modelBatches += tally.batches;
      organization.modelBatches += tally.batches;
    } else if (tally.batches > 0) {
      const reason = plainWordOf(tally.outcome);
      day.fallbacks += tally.batches;
      day.fallbacksByReason[reason] = (day.fallbacksByReason[reason] ?? 0) + tally.batches;
      day.fellBack.add(tally.organizationId);
      organization.fallbacks += tally.batches;
      organization.fallbacksByReason[reason] =
        (organization.fallbacksByReason[reason] ?? 0) + tally.batches;
    }
    days.set(tally.day, day);
    organizations.set(tally.organizationId, organization);
  }
  const affected = [...organizations.values()].filter((row) => row.fallbacks > 0);
  const dayRows = [...days.values()]
    .map(({ fellBack, ...row }) => ({ ...row, organizations: fellBack.size }))
    .toSorted((a, b) => a.day - b.day);
  return {
    fallbacks: dayRows.reduce((sum, row) => sum + row.fallbacks, 0),
    modelBatches: dayRows.reduce((sum, row) => sum + row.modelBatches, 0),
    organizationsAffected: affected.length,
    days: dayRows,
    organizations: affected,
  };
}

const MOST_FIRST_CEILING = 1_000_000_000;

/** A page key that sorts the largest count first, then by id, for `pageOf`'s key order. */
export function mostFirstKey({ count, id }: { count: number; id: string }): string {
  const inverted = Math.max(0, MOST_FIRST_CEILING - count);
  return `${String(inverted).padStart(10, "0")}:${id}`;
}
