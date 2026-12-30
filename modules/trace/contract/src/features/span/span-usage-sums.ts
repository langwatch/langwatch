import { z } from "zod";

/** Trace-level cache and reasoning token sums, held on reserved trace attributes. */
export const RESERVED_CACHE_READ_TOKENS = "langwatch.reserved.cache_read_tokens";
export const RESERVED_CACHE_CREATION_TOKENS = "langwatch.reserved.cache_creation_tokens";
export const RESERVED_REASONING_TOKENS = "langwatch.reserved.reasoning_tokens";

/** The trace's model-call and report sums, written once a trace holds a report. */
export const RESERVED_USAGE_CALLS = "langwatch.reserved.usage_calls";
export const RESERVED_USAGE_REPORTS = "langwatch.reserved.usage_reports";

const usageSumsSchema = z.object({
  promptTokens: z.number().finite().nonnegative(),
  completionTokens: z.number().finite().nonnegative(),
  cost: z.number().finite().nonnegative(),
  nonBilledCost: z.number().finite().nonnegative(),
  cacheReadTokens: z.number().finite().nonnegative(),
  cacheCreationTokens: z.number().finite().nonnegative(),
  reasoningTokens: z.number().finite().nonnegative(),
});

/** One set of additive usage metrics: a span's, or a running trace sum. */
export type UsageSums = z.infer<typeof usageSumsSchema>;

export const ZERO_USAGE: UsageSums = {
  promptTokens: 0,
  completionTokens: 0,
  cost: 0,
  nonBilledCost: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  reasoningTokens: 0,
};

const CACHE_KEYS: readonly [keyof UsageSums, string][] = [
  ["cacheReadTokens", RESERVED_CACHE_READ_TOKENS],
  ["cacheCreationTokens", RESERVED_CACHE_CREATION_TOKENS],
  ["reasoningTokens", RESERVED_REASONING_TOKENS],
];

function combine(a: UsageSums, b: UsageSums, pick: (x: number, y: number) => number): UsageSums {
  return {
    promptTokens: pick(a.promptTokens, b.promptTokens),
    completionTokens: pick(a.completionTokens, b.completionTokens),
    cost: pick(a.cost, b.cost),
    nonBilledCost: pick(a.nonBilledCost, b.nonBilledCost),
    cacheReadTokens: pick(a.cacheReadTokens, b.cacheReadTokens),
    cacheCreationTokens: pick(a.cacheCreationTokens, b.cacheCreationTokens),
    reasoningTokens: pick(a.reasoningTokens, b.reasoningTokens),
  };
}

/** Adds a span to a sum, rounding cost the way the trace total rounds after each span. */
function addRounded(sum: UsageSums, usage: UsageSums): UsageSums {
  const added = combine(sum, usage, (a, b) => a + b);
  return {
    ...added,
    cost: Number(added.cost.toFixed(6)),
    nonBilledCost: Number(added.nonBilledCost.toFixed(6)),
  };
}

/** Sums held on a reserved attribute; absent or unreadable reads as zero. */
function sumsOf(raw: string | undefined): UsageSums {
  if (raw === void 0) return ZERO_USAGE;
  try {
    const parsed = usageSumsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : ZERO_USAGE;
  } catch {
    return ZERO_USAGE;
  }
}

/** A trace's cache and reasoning sums as its reserved attributes hold them. */
export function readCacheSums(
  attributes: Record<string, string>,
): Pick<UsageSums, "cacheReadTokens" | "cacheCreationTokens" | "reasoningTokens"> {
  const read = (key: string) => {
    const value = Number(attributes[key] ?? "0");
    return Number.isFinite(value) && value > 0 ? value : 0;
  };

  return {
    cacheReadTokens: read(RESERVED_CACHE_READ_TOKENS),
    cacheCreationTokens: read(RESERVED_CACHE_CREATION_TOKENS),
    reasoningTokens: read(RESERVED_REASONING_TOKENS),
  };
}

/** The side the trace counts: reports only when they hold more tokens; a tie counts the calls. */
function winner(calls: UsageSums, reports: UsageSums): UsageSums {
  // Cached tokens count too: one side may split them out of its input count.
  const tokens = (sums: UsageSums) =>
    sums.promptTokens + sums.completionTokens + sums.cacheReadTokens + sums.cacheCreationTokens;
  return tokens(reports) > tokens(calls) ? reports : calls;
}

/** What a stored total holds beyond its sums: spans a worker without this rule added. */
function unexplained(totals: UsageSums, explained: UsageSums): UsageSums {
  return combine(totals, explained, (total, sum) => (total - sum > 1e-9 ? total - sum : 0));
}

/**
 * Folds one span's usage into the trace: model calls and reports are two running sums, and
 * the trace counts one side whole, tokens and cost alike. A trace with no report keeps the
 * plain sum and gets no sum attributes. Spec: modules/trace/specs/agent-span-token-reports.feature.
 */
export function foldUsageSums({
  totals,
  attributes,
  usage,
  isReport,
}: {
  totals: UsageSums;
  attributes: Record<string, string>;
  usage: UsageSums;
  isReport: boolean;
}): { totals: UsageSums; attributes: Record<string, string> } {
  const written: Record<string, string> = {};
  const reportsSeen = attributes[RESERVED_USAGE_REPORTS] !== void 0;
  let next: UsageSums;
  if (!reportsSeen && !isReport) {
    next = combine(totals, usage, (a, b) => a + b);
  } else {
    // Before the first report the totals are the calls' sum.
    const storedCalls = reportsSeen ? sumsOf(attributes[RESERVED_USAGE_CALLS]) : totals;
    const storedReports = sumsOf(attributes[RESERVED_USAGE_REPORTS]);
    // Kept on both sides, so it stays in the total whichever side counts.
    const kept = unexplained(totals, winner(storedCalls, storedReports));
    const calls = addRounded(storedCalls, kept);
    const reports = addRounded(storedReports, kept);
    const nextCalls = isReport ? calls : addRounded(calls, usage);
    const nextReports = isReport ? addRounded(reports, usage) : reports;
    written[RESERVED_USAGE_CALLS] = JSON.stringify(nextCalls);
    written[RESERVED_USAGE_REPORTS] = JSON.stringify(nextReports);
    next = winner(nextCalls, nextReports);
  }

  for (const [metric, key] of CACHE_KEYS) {
    // Written when present too, so a sum can go back to 0 when the counted side changes.
    if (next[metric] > 0 || attributes[key] !== void 0) written[key] = String(next[metric]);
  }

  return { totals: next, attributes: written };
}

/** A positive finite number a log lifted, else zero. */
function liftedAmount(raw: unknown): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Once a trace holds a report, a log's tokens and cost join the calls' sum like a chat span,
 * so the next span fold keeps them. Before the first report, logs add as they always did.
 */
export function foldLogUsageSums({
  attributes,
  liftedAttributes,
  nonBillable,
}: {
  attributes: Record<string, string>;
  liftedAttributes: Record<string, unknown>;
  nonBillable: boolean;
}):
  | { reportsSeen: false }
  | { reportsSeen: true; totals: UsageSums; attributes: Record<string, string> } {
  if (attributes[RESERVED_USAGE_REPORTS] === void 0) return { reportsSeen: false };
  const cost = liftedAmount(liftedAttributes["langwatch.cost.usd"]);
  const usage: UsageSums = {
    ...ZERO_USAGE,
    promptTokens: liftedAmount(liftedAttributes["langwatch.input_tokens"]),
    completionTokens: liftedAmount(liftedAttributes["langwatch.output_tokens"]),
    cost,
    nonBilledCost: nonBillable ? cost : 0,
  };

  return {
    reportsSeen: true,
    ...foldUsageSums({ totals: ZERO_USAGE, attributes, usage, isReport: false }),
  };
}
