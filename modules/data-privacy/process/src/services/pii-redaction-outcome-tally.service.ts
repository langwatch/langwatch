/**
 * Sums how routed Strict batches ended, per UTC day, organization and outcome, and adds the sums
 * to data-privacy's table once per flush.
 * Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
import {
  piiRedactionOutcomeQuerySchema,
  type PiiRedactionOutcomeCount,
  type PiiRedactionOutcomeQuery,
} from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  PiiRedactionOutcomeRepository,
  PiiRedactionOutcomeTally,
} from "../repositories/pii-redaction-outcome.repository.ts";
import { utcDayStartOf } from "../rules/pii-redaction-outcome.rules.ts";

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
  record({ organizationId, outcome }: { organizationId: string; outcome: string }): void {
    const day = utcDayStartOf(this.#now());
    const key = `${day}\u0000${organizationId}\u0000${outcome}`;
    const batches = (this.#pending.get(key)?.batches ?? 0) + 1;
    this.#pending.set(key, { day, organizationId, outcome, batches });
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
          const batches = (this.#pending.get(key)?.batches ?? 0) + tally.batches;
          this.#pending.set(key, { ...tally, batches });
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
}
