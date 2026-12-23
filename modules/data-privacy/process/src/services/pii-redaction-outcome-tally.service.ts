/**
 * Sums how batches routed to the PII redaction model ended, and their sizes, per UTC day,
 * organization, use and outcome, and adds the sums to data-privacy's tables once per flush.
 * Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
import {
  piiRedactionOutcomeQuerySchema,
  type PiiRedactionOutcomeCount,
  type PiiRedactionOutcomeQuery,
  type PiiRedactionUsageCount,
  type PiiRedactionUse,
} from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  PiiRedactionOutcomeRepository,
  PiiRedactionOutcomeTally,
} from "../repositories/pii-redaction-outcome.repository.ts";
import {
  addedUsage,
  type PiiRedactionUsageFigures,
  usageKeyOf,
  utcDayStartOf,
} from "../rules/pii-redaction-outcome.rules.ts";

/** A batch's sizes; any left out count as zero. `batches` is always one. */
export type PiiRedactionTallySizes = Partial<Omit<PiiRedactionUsageFigures, "batches">>;

const NO_FIGURES = {
  batches: 0,
  texts: 0,
  characters: 0,
  calls: 0,
  heldTexts: 0,
  heldCalls: 0,
  oversizedBatches: 0,
  freeCharacters: 0,
  freeCostNanoUsd: 0,
};

const logger = createLogger("langwatch:data-privacy:pii-redaction-outcome-tally");

/** How often a process adds its sums to the table; a process that dies loses at most this much. */
export const PII_REDACTION_OUTCOME_FLUSH_EVERY_MS = 60_000;

/** How long closing waits for the last write before it gives up on it. */
export const PII_REDACTION_OUTCOME_CLOSE_WITHIN_MS = 5_000;

type TallyLogger = { warn(fields: Record<string, unknown>, message: string): void };

export class PiiRedactionOutcomeTallyService {
  readonly #repository: PiiRedactionOutcomeRepository;
  readonly #now: () => number;
  readonly #flushEveryMs: number;
  readonly #log: TallyLogger;
  readonly #closeWithinMs: number;
  /** The one close, kept so closing again waits for it and writes nothing more. */
  #closing: Promise<void> | undefined;
  #pending = new Map<string, PiiRedactionOutcomeTally>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #flushing: Promise<void> | undefined;

  static create(input: {
    repository: PiiRedactionOutcomeRepository;
    now?: () => number;
    flushEveryMs?: number;
    closeWithinMs?: number;
    log?: TallyLogger;
  }): PiiRedactionOutcomeTallyService {
    return new PiiRedactionOutcomeTallyService(input);
  }

  private constructor(input: {
    repository: PiiRedactionOutcomeRepository;
    now?: () => number;
    flushEveryMs?: number;
    closeWithinMs?: number;
    log?: TallyLogger;
  }) {
    this.#repository = input.repository;
    this.#now = input.now ?? (() => nowInstant().epochMilliseconds);
    this.#flushEveryMs = input.flushEveryMs ?? PII_REDACTION_OUTCOME_FLUSH_EVERY_MS;
    this.#log = input.log ?? logger;
    this.#closeWithinMs = input.closeWithinMs ?? PII_REDACTION_OUTCOME_CLOSE_WITHIN_MS;
  }

  /**
   * Counts one batch in memory; the first starts the flush timer, which never holds a process.
   * After close no timer starts again: a late count waits for a read's flush, or is lost.
   */
  record({
    organizationId,
    outcome,
    use = "trace_masking",
    sizes = {},
  }: {
    organizationId: string;
    outcome: string;
    use?: PiiRedactionUse;
    sizes?: PiiRedactionTallySizes;
  }): void {
    this.#add({ ...NO_FIGURES, ...sizes, organizationId, use, outcome, batches: 1 });
  }

  /** What one unpriced answered call cost LangWatch; its batch is counted by `record`. */
  recordFreeCall({
    organizationId,
    use,
    characters,
    costNanoUsd,
  }: {
    organizationId: string;
    use: PiiRedactionUse;
    characters: number;
    costNanoUsd: number;
  }): void {
    this.#add({
      ...NO_FIGURES,
      organizationId,
      use,
      outcome: "ok",
      freeCharacters: characters,
      freeCostNanoUsd: costNanoUsd,
    });
  }

  /** Sums the figures in memory; the first of a process starts the flush timer. */
  #add(figures: Omit<PiiRedactionOutcomeTally, "day">): void {
    const counted = { ...figures, day: utcDayStartOf(this.#now()) };
    const key = usageKeyOf(counted);
    const known = this.#pending.get(key);
    this.#pending.set(key, known ? addedUsage({ row: known, more: counted }) : counted);
    if (this.#timer === undefined && !this.#closing) {
      this.#timer = setInterval(() => void this.flush(), this.#flushEveryMs);
      this.#timer.unref();
    }
  }

  /** Adds every pending sum in one write. Never throws: a failed write keeps its sums. */
  async flush(): Promise<void> {
    // Another flush may start while this one waits, so wait until none is in flight.
    while (this.#flushing) await this.#flushing;
    if (this.#pending.size === 0) return;
    const taken = this.#pending;
    this.#pending = new Map();
    const write: Promise<void> = this.#repository.addTallies([...taken.values()]).then(
      () => this.#settled(write),
      (error: unknown) => {
        this.#settled(write);
        for (const [key, tally] of taken) {
          const known = this.#pending.get(key);
          this.#pending.set(key, known ? addedUsage({ row: known, more: tally }) : tally);
        }
        this.#log.warn(
          { rows: taken.size, errorName: error instanceof Error ? error.name : "unknown" },
          "PII redaction outcome tally not written; kept for the next flush",
        );
      },
    );
    this.#flushing = write;
    await write;
  }

  /**
   * Stops the timer for good and writes what is pending, once more if that write is refused. It
   * waits at most `closeWithinMs`; counts still unwritten then are abandoned with a warning.
   */
  close(): Promise<void> {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((settle) => {
      deadline = setTimeout(() => settle("late"), this.#closeWithinMs);
      deadline.unref();
    });
    const ended = await Promise.race([this.#lastWrite(), late]);
    clearTimeout(deadline);
    if (ended !== "written") {
      this.#log.warn(
        { ended, withinMs: this.#closeWithinMs },
        "PII redaction outcome tally not written before close; abandoned",
      );
    }
  }

  /** The last write; a refused one leaves its sums pending, so it is tried once more. */
  async #lastWrite(): Promise<"written" | "refused"> {
    await this.flush();
    if (this.#pending.size > 0) await this.flush();
    return this.#pending.size === 0 ? "written" : "refused";
  }

  #settled(write: Promise<void>): void {
    if (this.#flushing === write) this.#flushing = undefined;
  }

  /** The tallied rows of the UTC days the range touches, this process's pending sums first. */
  async findOutcomes(input: PiiRedactionOutcomeQuery): Promise<PiiRedactionOutcomeCount[]> {
    const range = piiRedactionOutcomeQuerySchema.parse(input);
    await this.flush();
    return this.#repository.findTallies(range);
  }

  /** The usage rows of the UTC days the range touches, this process's pending sums first. */
  async findUsage(input: PiiRedactionOutcomeQuery): Promise<PiiRedactionUsageCount[]> {
    const range = piiRedactionOutcomeQuerySchema.parse(input);
    await this.flush();
    return this.#repository.findUsage(range);
  }
}
