/**
 * The first search with a large expression also compiles it, for each kind of text apart. Here that
 * is done one step at a time with a turn of the event loop between, so the first trace a process
 * reads does not hold up its other work. Spec: modules/data-privacy/specs/pii-local-names.feature
 */
import { setImmediate as nextTurn } from "node:timers/promises";

import { findNamedIds } from "@langwatch/redaction/pii";

import { localNamesIn } from "../rules/pii-local-names.rules.ts";
import type { NamedPattern } from "../rules/pii-named-patterns.rules.ts";
import { reachingMatchersOf, type ReadAroundPattern } from "../rules/pii-read-around.rules.ts";

type Step = (text: string) => unknown;

/** With and without letters beyond Latin-1, which are compiled apart, each at two searches. */
const SAMPLES = ["Dear Orla Quill,", "Dear Orla Quill,", "Dear Orłą Quill,", "Dear Orłą Quill,"];

export class PiiFirstUseService {
  static create(): PiiFirstUseService {
    return new PiiFirstUseService();
  }

  readonly #patterns = new Map<NamedPattern, Promise<void>>();
  #localCheck: Promise<void> | undefined;

  private constructor() {}

  /** Before the names and named numbers of a text are looked for in this process. */
  forLocalCheck({ segmenter }: { segmenter: Intl.Segmenter }): Promise<void> {
    this.#localCheck ??= inTurns([
      (text) => findNamedIds({ text }),
      (text) => localNamesIn({ text, segmenter }),
    ]);
    return this.#localCheck;
  }

  /** Before the named patterns of a rule are searched. A rule's own patterns are small. */
  async forPatterns({ patterns }: { patterns: readonly ReadAroundPattern[] }): Promise<void> {
    for (const entry of patterns) {
      if (!("named" in entry)) continue;
      const compiled = this.#patterns.get(entry.named) ?? inTurns(searchesOf(entry));
      this.#patterns.set(entry.named, compiled);
      await compiled;
    }
  }
}

function searchesOf(entry: Extract<ReadAroundPattern, { named: NamedPattern }>): Step[] {
  const compile = () => ({ findNext: () => [] });
  return reachingMatchersOf({ patterns: [entry], compile }).map(
    ({ matcher }) =>
      (text) =>
        matcher.findNext({ text, from: 0, shouldStop: () => false }),
  );
}

async function inTurns(steps: readonly Step[]): Promise<void> {
  for (const step of steps) {
    for (const sample of SAMPLES) {
      step(sample);
      await nextTurn();
    }
  }
}
