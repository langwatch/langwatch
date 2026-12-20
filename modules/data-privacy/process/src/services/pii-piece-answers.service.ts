/**
 * The PII model's answers for pieces it already checked, kept an hour in the app's Redis (ADR-213
 * v3). A miss, a slow or failed read and a failed write all mean a model call, never a failure.
 * Spec: modules/data-privacy/specs/pii-piece-answer-reuse.feature
 */
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  KeptPieceAnswer,
  PiiPieceAnswerRepository,
} from "../repositories/pii-piece-answer.repository.ts";
import type { PresidioFinding } from "../rules/pii-analysis.rules.ts";
import { type LineAnswer, unitedLineAnswers } from "../rules/pii-line-answers.rules.ts";
import {
  PII_PIECE_ANSWER_TTL_MS,
  type PieceAnswerBody,
  type StoredPieceAnswer,
  storedLineAnswerOf,
  type PieceAnswerScope,
  pieceAnswerKeyOf,
  pieceAnswerOfStored,
  storedPieceAnswerOf,
} from "../rules/pii-piece-answers.rules.ts";
import type { SplitOutcome } from "../rules/pii-redaction-split-outcome.rules.ts";
import {
  type PieceAnswer,
  pieceTextOf,
  type SplitCall,
} from "../rules/pii-redaction-split.rules.ts";
import type { PiiAnalysisMetricsOtelService } from "./pii-analysis-metrics-otel.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-piece-answers");

/** The longest a check waits for Redis before it calls the model for every piece. */
export const PII_PIECE_ANSWER_READ_WAIT_MS = 250;

/** At most one warning a minute per process, however many reads fail. */
const WARNING_EVERY_MS = 60_000;

/** A piece's earlier answer: its findings in its code points and the model's masked text. */
export type RecalledPieceAnswer = Readonly<{ findings: PresidioFinding[]; anonymized: string }>;

type PieceAnswersLogger = { warn(fields: Record<string, unknown>, message: string): void };

type PieceAnswersDependencies = {
  repository: PiiPieceAnswerRepository;
  /** The answer key, derived from the key pepper; without one nothing is kept or read. */
  key: Uint8Array | undefined;
  /** Names the deployment's model, so a new one starts with nothing kept. */
  model: string;
  metrics: Pick<PiiAnalysisMetricsOtelService, "pieceAnswers">;
  log?: PieceAnswersLogger;
  now?: () => number;
  readWaitMs?: number;
};

export class PiiPieceAnswersService {
  static create(input: PieceAnswersDependencies): PiiPieceAnswersService {
    return new PiiPieceAnswersService(input);
  }

  private readonly repository: PiiPieceAnswerRepository;
  private readonly key: Uint8Array | undefined;
  private readonly model: string;
  private readonly metrics: Pick<PiiAnalysisMetricsOtelService, "pieceAnswers">;
  private readonly log: PieceAnswersLogger;
  private readonly now: () => number;
  private readonly readWaitMs: number;
  #warnedAt = Number.NEGATIVE_INFINITY;

  private constructor(input: PieceAnswersDependencies) {
    this.repository = input.repository;
    this.key = input.key;
    this.model = input.model;
    this.metrics = input.metrics;
    this.log = input.log ?? logger;
    this.now = input.now ?? (() => nowInstant().epochMilliseconds);
    this.readWaitMs = input.readWaitMs ?? PII_PIECE_ANSWER_READ_WAIT_MS;
  }

  /** Each text's earlier answer in `scope`, in order; undefined where there is none to reuse. */
  async recall(input: {
    scope: PieceAnswerScope;
    texts: readonly string[];
  }): Promise<(RecalledPieceAnswer | undefined)[]> {
    const recalled = await this.recallKept(input);
    return recalled === "unavailable" ? input.texts.map(() => undefined) : recalled;
  }

  /** Whether answers are kept at all: without the key pepper nothing is read or written. */
  get keeps(): boolean {
    return this.key !== undefined;
  }

  /**
   * As `recall`, but `unavailable` when nothing can be kept or the answers could not be read.
   * `counted: false` reads without counting hits and misses, for a read that serves a write.
   */
  async recallKept({
    scope,
    texts,
    counted = true,
  }: {
    scope: PieceAnswerScope;
    texts: readonly string[];
    counted?: boolean;
  }): Promise<(RecalledPieceAnswer | undefined)[] | "unavailable"> {
    const key = this.key;
    if (!key) return "unavailable";
    if (texts.length === 0) return [];
    const keys = texts.map((text) => pieceAnswerKeyOf({ key, model: this.model, scope, text }));
    const found = await this.#read([...new Set(keys)]);
    if (!found) {
      if (counted) this.metrics.pieceAnswers("unavailable", texts.length);
      return "unavailable";
    }
    const values = new Map(found.map((entry) => [entry.key, entry.value]));
    const answers = texts.map((text, index): RecalledPieceAnswer | undefined => {
      const stored = values.get(keys[index] ?? "");
      if (stored === undefined) return undefined;
      const read = pieceAnswerOfStored({ text, stored });
      return read.kind === "answer"
        ? { findings: read.findings, anonymized: read.anonymized }
        : undefined;
    });
    if (!counted) return answers;
    const hits = answers.filter((answer) => answer !== undefined).length;
    this.metrics.pieceAnswers("hit", hits);
    this.metrics.pieceAnswers("miss", texts.length - hits);
    return answers;
  }

  /** Keeps the answers the model just gave for `texts`; one that does not rebuild is not kept. */
  async remember({
    scope,
    answered,
  }: {
    scope: PieceAnswerScope;
    answered: readonly Readonly<{ text: string; answer: PieceAnswerBody }>[];
  }): Promise<void> {
    await this.#keep({
      scope,
      stored: answered.map(({ text, answer }) => ({
        text,
        stored: storedPieceAnswerOf({ text, answer }),
      })),
      ttlMs: PII_PIECE_ANSWER_TTL_MS,
    });
  }

  /**
   * Keeps each line's findings, in its own code points, for `ttlMs` (ADR-207 decision 16), with
   * those already kept for it read just before: a clean answer never replaces a kept name. When
   * the kept answers cannot be read, nothing is written.
   */
  async rememberLines({
    scope,
    lines,
    ttlMs,
  }: {
    scope: PieceAnswerScope;
    lines: readonly LineAnswer[];
    ttlMs: number;
  }): Promise<void> {
    const fresh = unitedLineAnswers(lines);
    const earlier = await this.recallKept({
      scope,
      texts: fresh.map(({ text }) => text),
      counted: false,
    });
    if (earlier === "unavailable") return;
    const kept = fresh.flatMap(({ text, field }, index) => {
      const answer = earlier[index];
      return answer ? [{ text, field, findings: answer.findings }] : [];
    });
    const unique = unitedLineAnswers([...kept, ...fresh]);
    await this.#keep({
      scope,
      stored: unique.map(({ text, findings }) => ({
        text,
        stored: storedLineAnswerOf({ text, findings }),
        onlyIfAbsent: findings.length === 0,
      })),
      ttlMs,
    });
  }

  async #keep({
    scope,
    stored,
    ttlMs,
  }: {
    scope: PieceAnswerScope;
    stored: readonly Readonly<{
      text: string;
      stored: StoredPieceAnswer;
      onlyIfAbsent?: boolean;
    }>[];
    ttlMs: number;
  }): Promise<void> {
    const key = this.key;
    if (!key || stored.length === 0) return;
    const entries: KeptPieceAnswer[] = [];
    for (const { text, stored: value, onlyIfAbsent } of stored) {
      if (value.kind === "unkept") continue;
      const entryKey = pieceAnswerKeyOf({ key, model: this.model, scope, text });
      entries.push({ key: entryKey, value: value.value, onlyIfAbsent });
    }
    this.metrics.pieceAnswers("unkept", stored.length - entries.length);
    if (entries.length === 0) return;
    try {
      const written = await this.repository.setValues({ entries, ttlMs });
      this.metrics.pieceAnswers("kept", written);
      this.metrics.pieceAnswers("unavailable", entries.length - written);
    } catch (error) {
      this.metrics.pieceAnswers("unavailable", entries.length);
      this.#warn({ error, message: "PII piece answers could not be kept" });
    }
  }

  /**
   * A split run less its calls whose every piece has an earlier answer: those are not sent, and
   * the others' answers are kept once all are in.
   */
  async runAfterEarlierAnswers({
    scope,
    texts,
    calls,
    isReadable,
    runCalls,
  }: {
    scope: PieceAnswerScope;
    texts: readonly string[];
    calls: readonly SplitCall[];
    isReadable: (answer: PieceAnswer) => boolean;
    runCalls: (calls: readonly SplitCall[]) => Promise<SplitOutcome>;
  }): Promise<SplitOutcome> {
    const pieces = calls.flatMap((call) => call.pieces);
    const textOf = (piece: SplitCall["pieces"][number]) => pieceTextOf({ texts, piece });
    const recalled = await this.recall({ scope, texts: pieces.map(textOf) });
    const earlier = new Map<SplitCall["pieces"][number], PieceAnswer>(
      pieces.flatMap((piece, index) => {
        const answer = recalled[index];
        const held: PieceAnswer | undefined = answer && { piece, ...answer };
        return held && isReadable(held) ? [[piece, held] as const] : [];
      }),
    );
    const sent = calls.filter((call) => !call.pieces.every((piece) => earlier.has(piece)));
    const heldAnswers = calls
      .filter((call) => !sent.includes(call))
      .flatMap((call) => call.pieces.flatMap((piece) => earlier.get(piece) ?? []));
    const outcome: SplitOutcome =
      sent.length === 0
        ? { kind: "answered", answers: [], callDurationsMs: [], retried: false }
        : await runCalls(sent);
    if (outcome.kind === "failed") return outcome;
    const answered = outcome.answers.map((answer) => ({ text: textOf(answer.piece), answer }));
    void this.remember({ scope, answered });
    const held = calls.length - sent.length || undefined;
    return { ...outcome, answers: [...heldAnswers, ...outcome.answers], held };
  }

  /** The entries for `keys`, or undefined when Redis failed or took longer than the wait. */
  async #read(keys: readonly string[]): Promise<KeptPieceAnswer[] | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), this.readWaitMs);
    });
    try {
      const found = await Promise.race([this.repository.findValues({ keys }), late]);
      if (found !== "late") return found;
      this.#warn({ message: "PII piece answers were not read in time" });
      return undefined;
    } catch (error) {
      this.#warn({ error, message: "PII piece answers could not be read" });
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  #warn({ error, message }: { error?: unknown; message: string }): void {
    const now = this.now();
    if (now - this.#warnedAt < WARNING_EVERY_MS) return;
    this.#warnedAt = now;
    const errorName = error instanceof Error ? error.name : undefined;
    this.log.warn(errorName ? { errorName } : {}, message);
  }
}
