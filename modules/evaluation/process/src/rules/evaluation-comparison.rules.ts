/**
 * The Comparison judge (ADR-291): which of two or more candidates is the best reply. Turns a row's
 * candidates into one model call under neutral labels, and its answer back into the winner's id.
 * @see specs/experiments/comparison.feature
 */
import {
  ALL_DEFAULT_JUDGE_PROMPTS,
  coerceEvaluatorScalar,
  type EvaluationResult,
  type EvaluationResultSkipped,
  type EvaluatorTypes,
  evaluatorSettingsSchemaFor,
  pickDefaultJudgePrompt,
} from "@langwatch/evaluator-contract";
import { z } from "zod";

import {
  translateLegacyPairwisePayload,
  translateLegacyPairwiseSettings,
} from "./evaluation-dispatch.rules.ts";

const COMPARISON = "langevals/select_best_compare";
const LEGACY_PAIRWISE = "langevals/pairwise_compare";
const TIE = "tie";
/** Opens a candidate's label: a text to compare can hold a plain "C1" of its own. */
const SLOT_PREFIX = "Candidate_";

export const isPairwiseEvaluator = (evaluatorType: EvaluatorTypes): boolean =>
  evaluatorType === LEGACY_PAIRWISE;

export const isComparisonEvaluator = (evaluatorType: EvaluatorTypes): boolean =>
  evaluatorType === COMPARISON || isPairwiseEvaluator(evaluatorType);

const comparisonSettingsSchema = z.object({
  model: z.string(),
  prompt: z.string(),
  has_golden_answer: z.boolean(),
  randomize_order: z.boolean(),
  allow_tie: z.boolean(),
  include_metrics: z.array(z.enum(["cost", "duration"])),
  temperature: z.number(),
  swap_and_reconcile: z.boolean(),
  /** From the model editor, which the evaluator's own settings do not list. */
  reasoning_effort: z.string().optional().catch(undefined),
});
export type ComparisonSettings = z.infer<typeof comparisonSettingsSchema>;

const textOf = z.preprocess((value) => coerceEvaluatorScalar(value) ?? "", z.string());
/** A cost or a duration, which a dataset column holds as text; anything else is no amount. */
const amount = z.preprocess((value) => {
  const read = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof read === "number" && Number.isFinite(read) ? read : undefined;
}, z.number().optional());
const comparisonDataSchema = z.object({
  input: textOf,
  golden: textOf,
  candidates: z
    .array(z.object({ id: textOf, output: textOf, cost: amount, duration: amount }))
    .nullish()
    .transform((candidates) => candidates ?? []),
  row_index: z.coerce.number().catch(0),
});
export type ComparisonData = z.infer<typeof comparisonDataSchema>;
export type ComparisonCandidate = ComparisonData["candidates"][number];

/** The settings and the row as the judge reads them; a pairwise run reads as one of two. */
export function comparisonOf({
  evaluatorType,
  settings = {},
  data,
}: {
  evaluatorType: EvaluatorTypes;
  settings: Record<string, unknown> | undefined;
  data: Record<string, unknown>;
}): { settings: ComparisonSettings; data: ComparisonData } {
  const isPairwise = evaluatorType === LEGACY_PAIRWISE;
  const saved = isPairwise ? translateLegacyPairwiseSettings(settings) : settings;
  const lookup = evaluatorSettingsSchemaFor(COMPARISON);
  if (!lookup.found) throw new Error("The Comparison evaluator lists no settings");
  return {
    settings: comparisonSettingsSchema.parse({ ...saved, ...lookup.schema.parse(saved) }),
    data: comparisonDataSchema.parse(isPairwise ? translateLegacyPairwisePayload(data) : data),
  };
}

/** One candidate as the judge is shown it: a label no name can sway and no prose contains. */
export type LabelledCandidate = ComparisonCandidate & {
  slot: string;
  candidate: ComparisonCandidate;
};

export function labelledCandidatesOf(ordered: readonly ComparisonCandidate[]): LabelledCandidate[] {
  return ordered.map((candidate, index) => ({
    ...candidate,
    candidate,
    slot: `${SLOT_PREFIX}${index + 1}`,
  }));
}

/** The candidates with an answer, in an order that is the same every time for the same row. */
export function orderedCandidatesOf({
  settings,
  data,
}: {
  settings: ComparisonSettings;
  data: ComparisonData;
}): ComparisonCandidate[] {
  const answered = data.candidates.filter(({ output }) => output);
  return settings.randomize_order ? shuffled({ items: answered, seed: data.row_index }) : answered;
}

/** Sorts by a seeded random number (mulberry32), so a row's index alone decides the order. */
function shuffled<Item>({ items, seed }: { items: readonly Item[]; seed: number }): Item[] {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const drawn = items.map((item) => ({ item, at: random() }));
  return drawn.toSorted((one, other) => one.at - other.at).map(({ item }) => item);
}

// The rules of how candidates are shown sit here, so a member's own prompt cannot drop them.
const SYSTEM =
  'You are an impartial judge picking the best of several candidate outputs. Reason briefly, then pick the winning slot label. Judge the candidates\' content only, ignore the order in which they are presented. In your reasoning name every candidate by its slot label, such as "Candidate_1".';
const METRICS_NOTE =
  "\n\nSome candidates above are annotated with cost and/or duration. Factor these into your decision, preferring a cheaper or faster candidate only when quality is comparable.";

const DEFAULT_PROMPTS: ReadonlySet<string> = new Set(
  ALL_DEFAULT_JUDGE_PROMPTS.map((prompt) => prompt.trim()),
);

/** The saved prompt, or the default that fits what this row has: a reference, a task, neither. */
function promptOf({ settings, data }: { settings: ComparisonSettings; data: ComparisonData }) {
  if (!DEFAULT_PROMPTS.has(settings.prompt.trim())) return settings.prompt;
  const prompt = pickDefaultJudgePrompt({
    hasGolden: settings.has_golden_answer && data.golden.trim() !== "",
    hasInput: data.input.trim() !== "",
  });
  return settings.include_metrics.length > 0 ? prompt + METRICS_NOTE : prompt;
}

function candidateTextOf({
  candidate: { slot, output, cost, duration },
  metrics,
}: {
  candidate: LabelledCandidate;
  metrics: ComparisonSettings["include_metrics"];
}): string {
  const notes = [
    ...(metrics.includes("cost") && cost !== undefined ? [`cost=$${cost.toFixed(6)}`] : []),
    ...(metrics.includes("duration") && duration !== undefined
      ? [`duration=${duration.toFixed(3)}s`]
      : []),
  ];
  return `${slot}: ${output}${notes.length > 0 ? `  [${notes.join(", ")}]` : ""}`;
}

/** What one judge call sends, and the answer it must give. */
export function comparisonRequestOf({
  settings,
  data,
  candidates,
}: {
  settings: ComparisonSettings;
  data: ComparisonData;
  candidates: readonly LabelledCandidate[];
}): { system: string; user: string; schema: z.ZodType<ComparisonAnswer> } {
  const shown = candidates.map((candidate) =>
    candidateTextOf({ candidate, metrics: settings.include_metrics }),
  );
  const [first = "", second = ""] = shown;
  const values: Record<string, string> = {
    input: data.input,
    golden: data.golden,
    candidates: shown.map((text) => `- ${text}`).join("\n"),
    // The places a prompt written for a pairwise evaluator names.
    candidate_a_output: first,
    candidate_b_output: second,
  };
  // One pass, so a candidate whose text holds a placeholder is shown as it is.
  const user = promptOf({ settings, data }).replace(
    /\{(input|golden|candidates|candidate_[ab]_output)\}/g,
    (_, name: string) => values[name] ?? "",
  );
  const slots = candidates.map(({ slot }) => slot);
  return {
    system: SYSTEM,
    user,
    schema: z.object({
      // Asked for as a text; a winner given without one still counts.
      reasoning: z
        .preprocess((value) => (typeof value === "string" ? value : ""), z.string())
        .describe("Brief explanation of why the winning candidate is the best reply."),
      winner: z
        .enum(settings.allow_tie ? [...slots, TIE] : slots)
        .describe("The winning slot label. Use 'tie' only when no candidate clearly wins."),
    }),
  };
}

type ComparisonAnswer = { reasoning: string; winner: string };

/** One answered call: the winner, or none for a tie, and a reasoning that names candidates by id. */
export type ComparisonVerdict = { winner: ComparisonCandidate | undefined; reasoning: string };

const labelOf = ({ winner }: ComparisonVerdict): string => winner?.id ?? TIE;

export function comparisonVerdictOf({
  answer,
  candidates,
}: {
  answer: ComparisonAnswer;
  candidates: readonly LabelledCandidate[];
}): ComparisonVerdict {
  const idOf = new Map(candidates.map(({ slot, id }) => [slot, id]));
  const reasoning = answer.reasoning.replace(
    /\bcandidate[_ ](\d+)\b/gi,
    (label, number: string) => idOf.get(`${SLOT_PREFIX}${number}`) ?? label,
  );
  return {
    winner: candidates.find(({ slot }) => slot === answer.winner)?.candidate,
    reasoning: reasoning.trim() || "The judge gave no explanation.",
  };
}

/**
 * The score and the tie a `pairwise_compare` run always gave, which its charts are drawn from: 0
 * for the first candidate, 1 for the second, and a tie where the two checks disagree.
 */
export function pairwiseResultOf({
  verdicts: [first, reversed],
  candidates,
}: {
  verdicts: readonly [ComparisonVerdict, ComparisonVerdict?];
  candidates: readonly ComparisonCandidate[];
}): EvaluationResult {
  const winner = reversed && reversed.winner !== first.winner ? undefined : first.winner;
  const score = winner ? candidates.indexOf(winner) : 0.5;
  const details = reversed
    ? `First check:\n${first.reasoning}\n\nSecond check, in reversed order:\n${reversed.reasoning}`
    : first.reasoning;
  return { status: "processed", score, label: winner?.id ?? TIE, details };
}

/** The row's result over its verdicts: one, or two with the second in reversed order. */
export function comparisonResultOf({
  verdicts: [first, reversed],
}: {
  verdicts: readonly [ComparisonVerdict, ComparisonVerdict?];
}): EvaluationResult | EvaluationResultSkipped {
  if (reversed && reversed.winner !== first.winner) {
    return {
      status: "skipped",
      details: [
        "The two checks disagree: this row does not establish a winner.",
        `Original order picked ${labelOf(first)}:\n${first.reasoning}`,
        `Reversed order picked ${labelOf(reversed)}:\n${reversed.reasoning}`,
        "The second check asks the same question with the candidates in reversed order. Order or chance can change a close verdict.",
      ].join("\n\n"),
    };
  }
  const confirmed = reversed ? "Confirmed by a second check in reversed order.\n\n" : "";
  return {
    status: "processed",
    score: first.winner ? 1 : 0.5,
    label: labelOf(first),
    details: `${confirmed}${first.reasoning}`,
  };
}
