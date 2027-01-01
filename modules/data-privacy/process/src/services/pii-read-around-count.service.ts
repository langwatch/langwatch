/**
 * Counts what `pii.readAround` would read of live traffic, with no model call and nothing stored
 * but numbers. Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { PiiReadAroundCountRepository } from "../repositories/pii-read-around-count.repository.ts";
import { utcDayOf } from "../rules/pii-daily-spend.rules.ts";
import {
  type ReadAroundCounts,
  type ReadAroundEstimate,
  readAroundEstimateOf,
} from "../rules/pii-read-around-counts.rules.ts";
import {
  type PatternCompiler,
  reachingMatchersOf,
  type ReadAroundPattern,
  windowsAround,
} from "../rules/pii-read-around.rules.ts";
import { stretchTextsOf } from "../rules/pii-stretch-text.rules.ts";
import { PiiFirstUseService } from "./pii-first-use.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-read-around-count");
const DAY_MS = 24 * 60 * 60 * 1000;

type CountLogger = { warn(fields: Record<string, unknown>, message: string): void };

export class PiiReadAroundCountService {
  static create(input: {
    counts: PiiReadAroundCountRepository;
    compile: PatternCompiler;
    log?: CountLogger;
    now?: () => number;
  }): PiiReadAroundCountService {
    return new PiiReadAroundCountService({
      ...input,
      log: input.log ?? logger,
      now: input.now ?? (() => nowInstant().epochMilliseconds),
    });
  }

  readonly #firstUse = PiiFirstUseService.create();

  private constructor(
    private readonly deps: Readonly<{
      counts: PiiReadAroundCountRepository;
      compile: PatternCompiler;
      log: CountLogger;
      now: () => number;
    }>,
  ) {}

  /** Never throws: a batch that cannot be counted is missing from its day. */
  async count({
    projectId,
    texts,
    patterns,
  }: {
    projectId: string;
    texts: readonly string[];
    patterns: readonly ReadAroundPattern[];
  }): Promise<void> {
    try {
      await this.#firstUse.forPatterns({ patterns });
      const counts = this.#countsOf({ texts, patterns });
      await this.deps.counts.add({ projectId, day: utcDayOf(this.deps.now()), counts });
    } catch (error) {
      this.deps.log.warn({ projectId, error }, "PII windows could not be counted");
    }
  }

  /** The last `days` UTC days that have counts, today included, oldest first. */
  async findEstimates({
    projectId,
    days,
  }: {
    projectId: string;
    days: number;
  }): Promise<ReadAroundEstimate[]> {
    const now = this.deps.now();
    const asked = Array.from({ length: days }, (_, ago) =>
      utcDayOf(now - (days - 1 - ago) * DAY_MS),
    );
    const counted = await this.deps.counts.findDays({ projectId, days: asked });
    return counted.map(readAroundEstimateOf);
  }

  #countsOf({
    texts,
    patterns,
  }: {
    texts: readonly string[];
    patterns: readonly ReadAroundPattern[];
  }): ReadAroundCounts {
    const matchers = reachingMatchersOf({ patterns, compile: this.deps.compile });
    const around = texts.map((text) => ({ text, ...windowsAround({ text, matchers }) }));
    const sent = around.flatMap((found) => stretchTextsOf(found).map((stretch) => stretch.text));
    return {
      wholeCharacters: charactersOf(texts),
      windows: sent.length,
      characters: charactersOf(sent),
      distinctCharacters: charactersOf([...new Set(sent)]),
      unsearchedCharacters: charactersOf(
        around.filter((found) => found.unsearched).map((found) => found.text),
      ),
    };
  }
}

function charactersOf(texts: readonly string[]): number {
  return texts.reduce((total, text) => total + text.length, 0);
}
