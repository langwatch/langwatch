/**
 * The compiled patterns of the rules in use, kept in memory: compiling a rule's patterns takes
 * longer than searching a usual batch with them.
 */
import { LinearPattern } from "@langwatch/data-privacy-contract";

import type { PatternCompiler, PatternMatcher } from "../rules/pii-read-around.rules.ts";

/** About 50 rules at the most patterns each; the one used longest ago goes first. */
const MAX_PATTERNS = 1_000;

export class PiiPatternCacheService {
  static create({
    compile = (input) => LinearPattern.compile(input),
    maxPatterns = MAX_PATTERNS,
  }: { compile?: PatternCompiler; maxPatterns?: number } = {}): PiiPatternCacheService {
    return new PiiPatternCacheService(compile, maxPatterns);
  }

  readonly #compiled = new Map<string, PatternMatcher>();

  private constructor(
    private readonly compileOnce: PatternCompiler,
    private readonly maxPatterns: number,
  ) {}

  readonly compile: PatternCompiler = ({ source, ignoreCase }) => {
    const key = JSON.stringify([source, ignoreCase]);
    const matcher = this.#compiled.get(key) ?? this.compileOnce({ source, ignoreCase });
    this.#compiled.delete(key);
    this.#compiled.set(key, matcher);
    const [oldest] = this.#compiled.keys();
    if (this.#compiled.size > this.maxPatterns && oldest !== undefined) {
      this.#compiled.delete(oldest);
    }
    return matcher;
  };
}
