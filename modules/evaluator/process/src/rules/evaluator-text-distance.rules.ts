/**
 * How close two texts are, 1 for the same text, by the measures the context checks offer: the
 * values of the `rapidfuzz` library, on whole characters, in the order it adds them (ADR-287).
 */
import type { ContextDistance } from "@langwatch/evaluator-contract/exact-checks";

type Characters = readonly string[];
type Similarity = (a: Characters, b: Characters) => number;

/** Bits of a row of edits judged at once. */
const WORD = 32;

/** Which positions of a text hold each character, 32 to a number; the last row is empty. */
type Positions = Readonly<{
  /** Where the numbers of each character start in `bits`. */
  starts: ReadonlyMap<string, number>;
  bits: Int32Array;
}>;

function positionsOf(text: Characters): Positions {
  const words = Math.ceil(text.length / WORD);
  const starts = new Map<string, number>();
  for (const character of text) {
    if (!starts.has(character)) starts.set(character, starts.size * words);
  }
  const bits = new Int32Array((starts.size + 1) * words);
  text.forEach((character, at) => {
    bits[starts.get(character)! + Math.floor(at / WORD)]! |= 1 << (at % WORD);
  });
  return { starts, bits };
}

/**
 * The edits that turn one text into the other: Myers' algorithm, 32 rows of the table a step. The
 * positions are the shorter text's, as they take its length times its different characters.
 */
function editsBetween({ shorter: a, longer: b }: Record<"shorter" | "longer", Characters>): number {
  if (a.length === 0) return b.length;
  const { starts, bits } = positionsOf(a);
  const words = Math.ceil(a.length / WORD);
  const up = new Int32Array(words).fill(-1);
  const down = new Int32Array(words);
  const last = 1 << ((a.length - 1) % WORD);
  let edits = a.length;
  for (const character of b) {
    const start = starts.get(character) ?? bits.length - words;
    let carryUp = 1;
    let carryDown = 0;
    for (let word = 0; word < words; word++) {
      const rises = up[word]!;
      const falls = down[word]!;
      const found = bits[start + word]!;
      const same = found | carryDown;
      const diagonal = ((((same & rises) + rises) | 0) ^ rises) | same;
      let more = falls | ~(diagonal | rises);
      let fewer = rises & diagonal;
      if (word === words - 1) edits += (more & last ? 1 : 0) - (fewer & last ? 1 : 0);
      const [nextUp, nextDown] = [more >>> 31, fewer >>> 31];
      more = (more << 1) | carryUp;
      fewer = (fewer << 1) | carryDown;
      const vertical = found | falls;
      up[word] = fewer | ~(vertical | more);
      down[word] = more & vertical;
      carryUp = nextUp;
      carryDown = nextDown;
    }
  }
  return edits;
}

const shareOf = ({ apart, a, b }: { apart: number; a: Characters; b: Characters }): number => {
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 1 : 1 - apart / longest;
};

const levenshtein: Similarity = (a, b) => {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shareOf({ apart: editsBetween({ shorter, longer }), a, b });
};

const hamming: Similarity = (a, b) => {
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  const apart = longer.filter((character, at) => character !== shorter[at]).length;
  return shareOf({ apart, a, b });
};

/** The characters of one text found in the other near the same place, in the order of each. */
function charactersInCommon(a: Characters, b: Characters): [Characters, Characters] {
  const reach = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const taken = new Uint8Array(b.length);
  const inA: string[] = [];
  a.forEach((character, at) => {
    const end = Math.min(b.length, at + reach + 1);
    for (let other = Math.max(0, at - reach); other < end; other++) {
      if (taken[other] || b[other] !== character) continue;
      taken[other] = 1;
      inA.push(character);
      return;
    }
  });
  return [inA, b.filter((_, at) => taken[at])];
}

const jaro: Similarity = (a, b) => {
  if (a.length === 0 && b.length === 0) return 1;
  const [inA, inB] = charactersInCommon(a, b);
  const common = inA.length;
  if (common === 0) return 0;
  const swapped = Math.floor(inA.filter((character, at) => character !== inB[at]).length / 2);
  return (common / a.length + common / b.length + (common - swapped) / common) / 3;
};

/** Jaro, nearer to 1 for texts already close that share their first four characters. */
const jaroWinkler: Similarity = (a, b) => {
  const close = jaro(a, b);
  if (close <= 0.7) return close;
  const first = a.slice(0, 4).findIndex((character, at) => character !== b[at]);
  const shared = first === -1 ? Math.min(4, a.length) : first;
  return close + shared * 0.1 * (1 - close);
};

/** Every row of edits for the longer text, and the positions of the shorter one's characters. */
function levenshteinSteps(a: number, b: number): number {
  const [shorter, longer] = a <= b ? [a, b] : [b, a];
  return (Math.ceil(shorter / WORD) + 1) * (longer * 1.5 + shorter);
}

/** A measure, and what it costs to use on two texts of these lengths. */
export const TEXT_DISTANCES: Readonly<
  Record<
    ContextDistance,
    Readonly<{ similarity: Similarity; steps: (a: number, b: number) => number }>
  >
> = {
  levenshtein: { similarity: levenshtein, steps: levenshteinSteps },
  hamming: { similarity: hamming, steps: (a, b) => Math.max(a, b) },
  jaro: { similarity: jaro, steps: (a, b) => a * b + a + b },
  jaro_winkler: { similarity: jaroWinkler, steps: (a, b) => a * b + a + b },
};
