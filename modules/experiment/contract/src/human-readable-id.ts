/**
 * Generates memorable adjective-adjective-noun identifiers (Docker/Heroku
 * style) — 3 words for uniqueness without confusing numeric suffixes.
 */

const ADJECTIVES = [
  "swift",
  "bright",
  "calm",
  "eager",
  "bold",
  "keen",
  "warm",
  "cool",
  "wise",
  "fair",
  "glad",
  "kind",
  "neat",
  "pure",
  "safe",
  "true",
  "vast",
  "wild",
  "zesty",
  "agile",
  "brave",
  "crisp",
  "dense",
  "epic",
  "fresh",
  "grand",
  "happy",
  "ideal",
  "jolly",
  "lively",
  "merry",
  "noble",
  "proud",
  "quick",
  "rapid",
  "sharp",
  "smart",
  "solid",
  "sunny",
  "vivid",
  "gentle",
  "silent",
  "cosmic",
  "golden",
  "silver",
  "ancient",
  "modern",
  "mighty",
  "humble",
];

const NOUNS = [
  "fox",
  "owl",
  "bee",
  "elk",
  "hawk",
  "lynx",
  "wolf",
  "bear",
  "deer",
  "dove",
  "eagle",
  "finch",
  "heron",
  "koala",
  "lemur",
  "moose",
  "otter",
  "panda",
  "raven",
  "robin",
  "seal",
  "swan",
  "tiger",
  "whale",
  "zebra",
  "atlas",
  "bloom",
  "cloud",
  "delta",
  "ember",
  "flame",
  "grove",
  "haven",
  "iris",
  "jade",
  "leaf",
  "moon",
  "nova",
  "ocean",
  "peak",
  "river",
  "spark",
  "storm",
  "tide",
  "wave",
  "comet",
  "prism",
  "coral",
];

/**
 * Generate a human-readable ID with 3 words like "swift-bright-fox" or "calm-eager-owl"
 * Uses adjective-adjective-noun pattern for ~125,000 combinations.
 */
export const generateHumanReadableId = (options?: {
  /** Separator between words (default: "-") */
  separator?: string;
}): string => {
  const { separator = "-" } = options ?? {};

  // Pick two different adjectives
  const adj1Index = Math.floor(Math.random() * ADJECTIVES.length);
  let adj2Index = Math.floor(Math.random() * ADJECTIVES.length);
  // Ensure we don't pick the same adjective twice
  if (adj2Index === adj1Index) {
    adj2Index = (adj2Index + 1) % ADJECTIVES.length;
  }

  const adjective1 = ADJECTIVES[adj1Index]!;
  const adjective2 = ADJECTIVES[adj2Index]!;
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)]!;

  return `${adjective1}${separator}${adjective2}${separator}${noun}`;
};

const ADJECTIVE_SET = new Set<string>(ADJECTIVES);
const NOUN_SET = new Set<string>(NOUNS);

/** Whether every word of the id is one {@link generateHumanReadableId} writes. */
export function isHumanReadableId(id: string): boolean {
  const [first = "", second = "", noun = "", ...rest] = id.split("-");
  return (
    rest.length === 0 && ADJECTIVE_SET.has(first) && ADJECTIVE_SET.has(second) && NOUN_SET.has(noun)
  );
}
