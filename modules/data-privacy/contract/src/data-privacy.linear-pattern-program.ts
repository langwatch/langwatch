/**
 * A parsed pattern written out as the steps an automaton runs, in either direction.
 * ADR-278 decision 6; spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import {
  type AssertionType,
  LinearPatternError,
  type PatternAtom,
  type PatternNode,
} from "./data-privacy.linear-pattern-syntax.ts";

/** Counted repeats are written out, so this bounds what a pattern of any length can become. */
const MAX_STEPS = 5_000;

/** Parts read while the steps are written: an empty group adds no step, however often it repeats. */
const MAX_PARTS_READ = 100_000;

export type Step =
  | { kind: "read"; atom: number; next: number }
  | { kind: "fork"; first: number; second: number }
  | { kind: "assert"; type: AssertionType; ignoreCase: boolean; next: number }
  | { kind: "found" };

function tooLarge(): LinearPatternError {
  return new LinearPatternError("The pattern is too large: shorten its counted repeats");
}

/** The steps of a pattern read in one direction, with where they start. */
export class Program {
  readonly steps: Step[] = [{ kind: "found" }];
  readonly start: number;
  readonly #atoms: Map<PatternAtom, number>;
  readonly #isBackwards: boolean;
  #partsRead = 0;

  constructor({
    node,
    atoms,
    isBackwards,
  }: {
    node: PatternNode;
    atoms: Map<PatternAtom, number>;
    isBackwards: boolean;
  }) {
    this.#atoms = atoms;
    this.#isBackwards = isBackwards;
    this.start = this.#build(node, 0);
  }

  #add(step: Step): number {
    if (this.steps.length >= MAX_STEPS) throw tooLarge();
    return this.steps.push(step) - 1;
  }

  /** The step `node` starts at when `next` follows it. */
  #build(node: PatternNode, next: number): number {
    this.#partsRead += 1;
    if (this.#partsRead > MAX_PARTS_READ) throw tooLarge();
    switch (node.kind) {
      case "atom":
        return this.#add({ kind: "read", atom: this.#atomIndex(node.atom), next });
      case "assertion":
        return this.#add({
          kind: "assert",
          type: node.type,
          ignoreCase: node.ignoreCase,
          next,
        });
      case "sequence": {
        const items = this.#isBackwards ? node.items : node.items.toReversed();
        return items.reduce((following, item) => this.#build(item, following), next);
      }
      case "either": {
        const starts = node.items.map((item) => this.#build(item, next));
        return starts.reduceRight((second, first) => this.#add({ kind: "fork", first, second }));
      }
      case "repeat":
        return this.#buildRepeat(node, next);
    }
  }

  #buildRepeat(node: Extract<PatternNode, { kind: "repeat" }>, next: number): number {
    const { item, least, most, isLazy } = node;
    const fork = (more: number) =>
      this.#add(
        isLazy
          ? { kind: "fork", first: next, second: more }
          : { kind: "fork", first: more, second: next },
      );
    let start = next;
    if (most === Number.POSITIVE_INFINITY) {
      start = fork(0);
      const more = this.#build(item, start);
      const loop = this.steps[start];
      if (loop?.kind === "fork") loop[isLazy ? "second" : "first"] = more;
    } else {
      for (let count = least; count < most; count += 1) start = fork(this.#build(item, start));
    }
    for (let count = 0; count < least; count += 1) start = this.#build(item, start);
    return start;
  }

  #atomIndex(atom: PatternAtom): number {
    const known = this.#atoms.get(atom);
    if (known !== undefined) return known;
    this.#atoms.set(atom, this.#atoms.size);
    return this.#atoms.size - 1;
  }
}
