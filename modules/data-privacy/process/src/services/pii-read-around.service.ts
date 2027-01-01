/**
 * Finds the personal data of texts under `pii.readAround`: the model reads the stretches around the
 * rule's patterns within the day's limit; what it may not or could not read is masked by the local
 * likely-name rule. Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { setImmediate as nextTurn } from "node:timers/promises";

import { type PresidioFinding } from "../rules/pii-analysis.rules.ts";
import { withNamesAcrossTexts } from "../rules/pii-batch-names.rules.ts";
import { likelyNamesIn } from "../rules/pii-likely-names.rules.ts";
import { NAME_SLICE, namesInTurns } from "../rules/pii-local-check.rules.ts";
import type { TextRange } from "../rules/pii-name-rule.rules.ts";
import { withNamesAcrossPieces } from "../rules/pii-names-across-pieces.rules.ts";
import {
  type PatternCompiler,
  reachingMatchersOf,
  type ReadAroundPattern,
  windowsAround,
} from "../rules/pii-read-around.rules.ts";
import { piiRedactionCostNanoUsd } from "../rules/pii-redaction-spend.rules.ts";
import { placeInText, type StretchText, stretchTextsOf } from "../rules/pii-stretch-text.rules.ts";
import type { PiiDailySpendService } from "./pii-daily-spend.service.ts";
import { PiiFirstUseService } from "./pii-first-use.service.ts";
import type {
  PiiWindowAnswersService,
  WindowAnswers,
  WindowAnswerScope,
} from "./pii-window-answers.service.ts";

/**
 * Per text, what the model found in it, in UTF-16 offsets of that text, or null where its answer
 * could not be placed; or that it failed, `unsent` when no call was made, else with the calls that
 * were answered before.
 */
export type StretchReading =
  | Readonly<{
      kind: "read";
      findings: readonly (readonly PresidioFinding[] | null)[];
      callDurationsMs: readonly number[];
    }>
  | Readonly<{ kind: "failed"; unsent?: true; callDurationsMs?: readonly number[] }>;

/** Splits Chinese, which has no spaces, into words. */
const SEGMENTER = new Intl.Segmenter("zh", { granularity: "word" });

/** Told how long a call took that was answered after its batch had failed without it. */
type LateAnswers = Readonly<{ onLateAnswer?: ((durationMs: number) => void) | undefined }>;

type StretchRequest = WindowAnswerScope &
  LateAnswers &
  Readonly<{ organizationId: string; texts: readonly string[] }>;

/** The model as this service asks it: distinct stretches no kept answer holds. */
export type StretchReader = Readonly<{ read: (input: StretchRequest) => Promise<StretchReading> }>;

/**
 * Who found a batch's names: the model, or the local rule and why. A stretch with a kept answer
 * is masked from it either way.
 */
export type ReadAroundSource =
  | "model"
  | "none"
  | "refused"
  | "over_limit"
  | "unavailable"
  | "failed";

/** Per text its findings, in order, in UTF-16 offsets. */
export type ReadAroundResult = Readonly<{
  source: ReadAroundSource;
  /** Characters no kept answer held, which the model was sent. */
  sentCharacters: number;
  callDurationsMs: readonly number[];
  /** Per text its stretches with an answer, repeats and kept answers included. */
  billed: readonly (readonly string[])[];
  /** The stretches without an answer, repeats included, which the local rule masked. */
  unanswered: readonly string[];
  findings: readonly (readonly PresidioFinding[])[];
}>;

/** `texts` are of one trace: a name found in one is masked in them all. */
type ReadAroundInput = WindowAnswerScope &
  LateAnswers &
  Readonly<{
    /** Whose day the calls count for; undefined when the model may not be asked. */
    organizationId: string | undefined;
    texts: readonly string[];
    /** Per text, whether it is a model, provider or tool name, which names nobody elsewhere. */
    isNameExempt?: readonly boolean[] | undefined;
    patterns: readonly ReadAroundPattern[];
  }>;

/** One text's stretches: where they stand, and as they are sent. */
type TextStretches = Readonly<{
  windows: readonly TextRange[];
  sent: readonly StretchText[];
  unsearched: TextRange | undefined;
}>;

const NO_STRETCHES: TextStretches = { windows: [], sent: [], unsearched: undefined };

const NAME_ENTITY = "PERSON";

type ReadAroundDependencies = Readonly<{
  reader: StretchReader;
  answers: Pick<PiiWindowAnswersService, "recall" | "keep">;
  spend: Pick<PiiDailySpendService, "reserve" | "settle">;
  compile: PatternCompiler;
  clock?: () => number;
}>;

export class PiiReadAroundService {
  static create(deps: ReadAroundDependencies): PiiReadAroundService {
    return new PiiReadAroundService(deps);
  }

  readonly #firstUse = PiiFirstUseService.create();

  private constructor(private readonly deps: ReadAroundDependencies) {}

  /** Never throws and never leaves a text unread: a refused or failed call masks locally. */
  async findPersonalData({
    organizationId,
    projectId,
    entities,
    texts,
    isNameExempt = [],
    patterns,
    onLateAnswer,
  }: ReadAroundInput): Promise<ReadAroundResult> {
    await this.#firstUse.forPatterns({ patterns });
    const matchers = reachingMatchersOf({ patterns, compile: this.deps.compile });
    const around = texts.map((text): TextStretches => {
      const clock = this.deps.clock && { clock: this.deps.clock };
      const found = windowsAround({ text, matchers, ...clock });
      return { ...found, sent: stretchTextsOf({ text, windows: found.windows }) };
    });
    const sent = around.flatMap((stretches) => stretches.sent.map((stretch) => stretch.text));
    const stretches = [...new Set(sent)].filter((stretch) => stretch.length > 0);
    const scope = { projectId, entities };
    const { answers, ...reading } = await this.#answersOf({
      organizationId,
      scope,
      stretches,
      onLateAnswer,
    });
    const rest = restsBetweenTexts();
    const found: { text: string; findings: PresidioFinding[] }[] = [];
    for (const [index, text] of texts.entries()) {
      const stretchesOf = around[index] ?? NO_STRETCHES;
      const within = unreadIn({ around: stretchesOf, answers });
      const known = await this.#namesWithin({ text, within, rest });
      const findings = findingsOf({ text, around: stretchesOf, within, known, answers });
      found.push({ text, findings });
    }
    const naming = new Set(
      around.flatMap((stretches, index) =>
        isNameExempt[index] ? [] : stretches.sent.map((stretch) => stretch.text),
      ),
    );
    return {
      ...reading,
      billed: around.map((stretches) =>
        stretches.sent.flatMap(({ text }) => (answers.has(text) ? [text] : [])),
      ),
      unanswered: sent.filter((stretch) => stretch.length > 0 && !answers.has(stretch)),
      findings: withNamesAcrossTexts({ texts: found, names: namesIn({ answers, naming }) }),
    };
  }

  /** Kept answers, then the model's within the day's limit, which are kept in turn. */
  async #answersOf({
    organizationId,
    scope,
    stretches,
    onLateAnswer,
  }: LateAnswers & {
    organizationId: string | undefined;
    scope: WindowAnswerScope;
    stretches: readonly string[];
  }): Promise<
    Omit<ReadAroundResult, "billed" | "unanswered" | "findings"> & { answers: WindowAnswers }
  > {
    const unasked = { sentCharacters: 0, callDurationsMs: [] };
    if (stretches.length === 0) return { source: "none", ...unasked, answers: new Map() };
    const kept = await this.deps.answers.recall({ scope, windows: stretches });
    const unheld = stretches.filter((stretch) => !kept.has(stretch));
    if (organizationId === undefined) return { source: "refused", ...unasked, answers: kept };
    if (unheld.length === 0) return { source: "model", ...unasked, answers: kept };
    const characters = charactersOf(unheld);
    const reservation = await this.deps.spend.reserve({ organizationId, characters });
    if (reservation.kind !== "reserved") {
      return { source: reservation.kind, ...unasked, answers: kept };
    }
    const reading = await this.#read({ organizationId, ...scope, texts: unheld, onLateAnswer });
    const sent = { sentCharacters: characters, callDurationsMs: callsOf(reading) };
    // A failed call says nothing of its cost, so it keeps what it reserved.
    if (reading.kind === "read" || reading.unsent) {
      await this.deps.spend.settle({ reservation, costNanoUsd: costOf(sent.callDurationsMs) });
    }
    if (reading.kind !== "read" || reading.findings.length !== unheld.length) {
      return { source: "failed", ...sent, answers: kept };
    }
    const { findings } = reading;
    const fresh = new Map(
      unheld.flatMap((stretch, index) => {
        const found = findings[index];
        return found ? [[stretch, found] as const] : [];
      }),
    );
    void this.deps.answers.keep({ scope, answers: fresh });
    return { source: "model", ...sent, answers: new Map([...kept, ...fresh]) };
  }

  /** The names the local check finds in the parts no answer covers, as "Mia" in "Dear Mia,". */
  async #namesWithin({
    text,
    within,
    rest,
  }: {
    text: string;
    within: readonly TextRange[];
    rest: Rest;
  }): Promise<TextRange[]> {
    if (within.length === 0) return [];
    await this.#firstUse.forLocalCheck({ segmenter: SEGMENTER });
    await rest(text.length);
    const names: TextRange[] = [];
    for (const part of within) {
      await rest(part.end - part.start);
      const slice = text.slice(part.start, part.end);
      for (const found of await namesInTurns({ text: slice, segmenter: SEGMENTER })) {
        if (found.entity_type !== NAME_ENTITY) continue;
        names.push({ start: part.start + found.start, end: part.start + found.end });
      }
    }
    return names;
  }

  async #read(input: StretchRequest): Promise<StretchReading> {
    try {
      return await this.deps.reader.read(input);
    } catch {
      return { kind: "failed" };
    }
  }
}

/** The people the model found in the `naming` stretches, as they are written there. */
function namesIn({
  answers,
  naming,
}: {
  answers: WindowAnswers;
  naming: ReadonlySet<string>;
}): ReadonlySet<string> {
  const names = new Set<string>();
  for (const [stretch, findings] of answers) {
    if (!naming.has(stretch)) continue;
    for (const { entity_type, start, end } of findings) {
      if (entity_type === NAME_ENTITY) names.add(stretch.slice(start, end));
    }
  }
  return names;
}

function callsOf(reading: StretchReading): readonly number[] {
  return reading.callDurationsMs ?? [];
}

function costOf(callDurationsMs: readonly number[]): number {
  return callDurationsMs.reduce(
    (total, durationMs) => total + piiRedactionCostNanoUsd({ durationMs }),
    0,
  );
}

function charactersOf(texts: readonly string[]): number {
  return texts.reduce((total, text) => total + text.length, 0);
}

type Rest = (characters: number) => Promise<void>;

/** Gives other work a turn each time `NAME_SLICE` characters are about to be read. */
function restsBetweenTexts(): Rest {
  let read = 0;
  return async (characters) => {
    read += characters;
    if (read < NAME_SLICE) return;
    read = 0;
    await nextTurn();
  };
}

/** The stretches of a text no answer covers, and the rest that was not searched. */
function unreadIn({
  around: { windows, sent, unsearched },
  answers,
}: {
  around: TextStretches;
  answers: WindowAnswers;
}): TextRange[] {
  const unread = windows.filter((_, index) => {
    const stretch = sent[index]?.text ?? "";
    return stretch.length > 0 && !answers.has(stretch);
  });
  return [...unread, ...(unsearched ? [unsearched] : [])];
}

/**
 * One text's findings: the model's, spread to the same names elsewhere in it, and the likely
 * names of the stretches no answer covers.
 */
function findingsOf({
  text,
  around: { windows, sent },
  within,
  known,
  answers,
}: {
  text: string;
  around: TextStretches;
  within: readonly TextRange[];
  known: readonly TextRange[];
  answers: WindowAnswers;
}): PresidioFinding[] {
  const likely = likelyNamesIn({ text, within, known }).map((range) => ({
    entity_type: NAME_ENTITY,
    ...range,
    score: 1,
  }));
  const pieces = windows.map((window, index) => ({
    ...window,
    findings: placedFindings({ stretch: sent[index], answers }),
  }));
  return [...withNamesAcrossPieces({ text, pieces }), ...likely].toSorted(
    (a, b) => a.start - b.start || a.end - b.end,
  );
}

/** What the model found in a stretch, in the whole text's offsets. */
function placedFindings({
  stretch,
  answers,
}: {
  stretch: StretchText | undefined;
  answers: WindowAnswers;
}): PresidioFinding[] {
  if (!stretch) return [];
  return (answers.get(stretch.text) ?? []).flatMap((finding) =>
    placeInText({ stretch, range: finding }).map((range) => ({ ...finding, ...range })),
  );
}
