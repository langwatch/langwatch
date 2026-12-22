/**
 * Finds the personal data of texts under `pii.readAround`: the model reads the stretches around the
 * rule's patterns within the day's limit; what it may not or could not read is masked by the local
 * likely-name rule. Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { type PresidioFinding } from "../rules/pii-analysis.rules.ts";
import { likelyNamesIn } from "../rules/pii-likely-names.rules.ts";
import { comparedMasks, type PiiMaskComparison } from "../rules/pii-mask-comparison.rules.ts";
import type { TextRange } from "../rules/pii-name-rule.rules.ts";
import { withNamesAcrossPieces } from "../rules/pii-names-across-pieces.rules.ts";
import {
  type PatternCompiler,
  reachingMatchersOf,
  type ReadAroundPattern,
  windowsAround,
} from "../rules/pii-read-around.rules.ts";
import { placeInText, type StretchText, stretchTextsOf } from "../rules/pii-stretch-text.rules.ts";
import type { PiiDailySpendService } from "./pii-daily-spend.service.ts";

/** Per text, what the model found in it, in UTF-16 offsets of that text; or that it failed. */
export type StretchReading = Readonly<{ costNanoUsd: number }> &
  (
    | Readonly<{ kind: "read"; findings: readonly (readonly PresidioFinding[])[] }>
    | Readonly<{ kind: "failed" }>
  );

/** The model as this service asks it: held answers and distinct texts are the reader's. */
export type StretchReader = Readonly<{
  /** Of these texts, the ones no kept answer holds, which alone cost a call. */
  unheldOf: (input: { projectId: string; texts: readonly string[] }) => Promise<readonly string[]>;
  read: (input: { projectId: string; texts: readonly string[] }) => Promise<StretchReading>;
}>;

/** Who found a batch's names: the model, or the local rule and why. */
export type ReadAroundSource = "model" | "none" | "over_limit" | "unavailable" | "failed";

/** Per text its findings, in order, in UTF-16 offsets. */
export type ReadAroundResult = Readonly<{
  source: ReadAroundSource;
  /** Characters no kept answer held, which the model was sent. */
  sentCharacters: number;
  /** Characters inside the stretches, repeats and kept answers included: what is billed. */
  billedCharacters: number;
  findings: readonly (readonly PresidioFinding[])[];
}>;

type ReadAroundInput = Readonly<{
  organizationId: string;
  projectId: string;
  texts: readonly string[];
  patterns: readonly ReadAroundPattern[];
}>;

/** One text's stretches: where they stand, and as they are sent. */
type TextStretches = Readonly<{
  windows: readonly TextRange[];
  sent: readonly StretchText[];
  unsearched: TextRange | undefined;
}>;

const NO_STRETCHES: TextStretches = { windows: [], sent: [], unsearched: undefined };

const LIKELY_NAME_ENTITY = "PERSON";

type ReadAroundDependencies = Readonly<{
  reader: StretchReader;
  spend: Pick<PiiDailySpendService, "reserve" | "settle">;
  compile: PatternCompiler;
  clock?: () => number;
}>;

export class PiiReadAroundService {
  static create(deps: ReadAroundDependencies): PiiReadAroundService {
    return new PiiReadAroundService(deps);
  }

  private constructor(private readonly deps: ReadAroundDependencies) {}

  /** Never throws and never leaves a text unread: a refused or failed call masks locally. */
  async findPersonalData({
    organizationId,
    projectId,
    texts,
    patterns,
  }: ReadAroundInput): Promise<ReadAroundResult> {
    const matchers = reachingMatchersOf({ patterns, compile: this.deps.compile });
    const around = texts.map((text): TextStretches => {
      const clock = this.deps.clock && { clock: this.deps.clock };
      const found = windowsAround({ text, matchers, ...clock });
      return { ...found, sent: stretchTextsOf({ text, windows: found.windows }) };
    });
    const sent = around.flatMap((stretches) => stretches.sent.map((stretch) => stretch.text));
    const stretches = [...new Set(sent)].filter((stretch) => stretch.length > 0);
    const reading = await this.#readWithinLimit({ organizationId, projectId, stretches });
    return {
      source: reading.source,
      sentCharacters: reading.sentCharacters,
      billedCharacters: reading.answers ? charactersOf(sent) : 0,
      findings: texts.map((text, index) =>
        findingsOf({
          text,
          around: around[index] ?? NO_STRETCHES,
          answers: reading.answers,
        }),
      ),
    };
  }

  /** Compare mode: how the patterns' masks differ from the current ones, and what was sent. */
  async compare({
    current,
    ...input
  }: ReadAroundInput & { current: readonly (readonly TextRange[])[] }): Promise<
    PiiMaskComparison & Readonly<{ source: ReadAroundSource; sentCharacters: number }>
  > {
    const { source, sentCharacters, findings } = await this.findPersonalData(input);
    const counts = { both: 0, onlyCurrent: 0, onlyPatterns: 0 };
    for (const [index, patterns] of findings.entries()) {
      const compared = comparedMasks({ current: current[index] ?? [], patterns });
      counts.both += compared.both;
      counts.onlyCurrent += compared.onlyCurrent;
      counts.onlyPatterns += compared.onlyPatterns;
    }
    return { ...counts, source, sentCharacters };
  }

  async #readWithinLimit({
    organizationId,
    projectId,
    stretches,
  }: {
    organizationId: string;
    projectId: string;
    stretches: readonly string[];
  }): Promise<{
    source: ReadAroundSource;
    sentCharacters: number;
    answers: ReadonlyMap<string, readonly PresidioFinding[]> | undefined;
  }> {
    if (stretches.length === 0) return { source: "none", sentCharacters: 0, answers: new Map() };
    const unheld = await this.#unheldOf({ projectId, stretches });
    const characters = charactersOf(unheld);
    const reservation =
      characters === 0 ? undefined : await this.deps.spend.reserve({ organizationId, characters });
    if (reservation && reservation.kind !== "reserved") {
      return { source: reservation.kind, sentCharacters: 0, answers: undefined };
    }
    const reading = await this.#read({ projectId, stretches });
    // A call that threw reports no cost, so it keeps what it reserved.
    if (reservation && reading.kind !== "threw") {
      await this.deps.spend.settle({ reservation, costNanoUsd: reading.costNanoUsd });
    }
    if (reading.kind !== "read" || reading.findings.length !== stretches.length) {
      return { source: "failed", sentCharacters: characters, answers: undefined };
    }
    const answers = new Map(
      stretches.map((stretch, index) => [stretch, reading.findings[index] ?? []]),
    );
    return { source: "model", sentCharacters: characters, answers };
  }

  /** Held answers that cannot be read count as none: every stretch is then reserved for. */
  async #unheldOf({
    projectId,
    stretches,
  }: {
    projectId: string;
    stretches: readonly string[];
  }): Promise<readonly string[]> {
    try {
      return await this.deps.reader.unheldOf({ projectId, texts: stretches });
    } catch {
      return stretches;
    }
  }

  async #read({
    projectId,
    stretches,
  }: {
    projectId: string;
    stretches: readonly string[];
  }): Promise<StretchReading | Readonly<{ kind: "threw" }>> {
    try {
      return await this.deps.reader.read({ projectId, texts: stretches });
    } catch {
      return { kind: "threw" };
    }
  }
}

function charactersOf(texts: readonly string[]): number {
  return texts.reduce((total, text) => total + text.length, 0);
}

/** One text's findings: the model's, spread to the same names elsewhere, or the likely names. */
function findingsOf({
  text,
  around: { windows, sent, unsearched },
  answers,
}: {
  text: string;
  around: TextStretches;
  answers: ReadonlyMap<string, readonly PresidioFinding[]> | undefined;
}): PresidioFinding[] {
  const unread = [...(answers ? [] : windows), ...(unsearched ? [unsearched] : [])];
  const likely = likelyNamesIn({ text, within: unread }).map((range) => ({
    entity_type: LIKELY_NAME_ENTITY,
    ...range,
    score: 1,
  }));
  if (!answers) return likely;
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
  answers: ReadonlyMap<string, readonly PresidioFinding[]>;
}): PresidioFinding[] {
  if (!stretch) return [];
  return (answers.get(stretch.text) ?? []).flatMap((finding) =>
    placeInText({ stretch, range: finding }).map((range) => ({ ...finding, ...range })),
  );
}
