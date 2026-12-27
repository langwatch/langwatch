import type { ExactCheckPython } from "./exact-checks.python.ts";

/**
 * The Python of the context checks (ADR-287): which retrieved contexts are close to an expected
 * one, by the distance the settings name. Only 0.5 or more counts, so each pair stops counting
 * there, and each context at its first match.
 */
const DISTANCE = {
  levenshtein: "Levenshtein",
  hamming: "Hamming",
  jaro: "Jaro",
  jaro_winkler: "JaroWinkler",
} as const;

export type ContextDistance = keyof typeof DISTANCE;

const similarityOf = (distance: ContextDistance): string => `def similarity(context, expected):
    # 1 for the same text. A pair under 0.5 reads as 0, so long texts that differ stop early.
    return 1 - ${DISTANCE[distance]}.normalized_distance(context, expected, score_cutoff=0.5)
`;

const PRECISION = `def precision(contexts, expected_contexts):
    # Average precision: a relevant context counts more the earlier it was retrieved.
    relevant = [
        any(similarity(context, expected) >= 0.5 for expected in expected_contexts)
        for context in contexts
    ]
    at_each = [sum(relevant[: i + 1]) / (i + 1) for i, hit in enumerate(relevant) if hit]
    return sum(at_each) / (sum(relevant) + 1e-10)
`;

const RECALL = `def recall(contexts, expected_contexts):
    # The share of the expected contexts that were retrieved.
    found = [
        any(similarity(context, expected) > 0.5 for context in contexts)
        for expected in expected_contexts
    ]
    return sum(found) / len(found)
`;

const PRECISION_CHECK = `class Code:
    def __call__(self, contexts: list, expected_contexts: list):
        if not contexts and not expected_contexts:
            return {
                "score": 1.0,
                "details": "No contexts retrieved, but also no contexts expected, so that's a perfect precision of 1",
            }
        if not expected_contexts:
            return {
                "score": 0.0,
                "details": "No contexts expected, yet some were retrieved, precision is 0",
            }
        if not contexts:
            return {"score": 0.0, "details": "No contexts retrieved, precision is 0"}

        return {"score": precision(contexts, expected_contexts)}
`;

const RECALL_CHECK = `class Code:
    def __call__(self, contexts: list, expected_contexts: list):
        if not contexts and not expected_contexts:
            return {
                "score": 1.0,
                "details": "No contexts retrieved, but also no contexts expected, so that's a perfect recall of 1",
            }
        if not expected_contexts:
            return {
                "score": 1.0,
                "details": "No contexts expected, meaning nothing was missing, so that's a perfect recall of 1",
            }
        if not contexts:
            return {"score": 0.0, "details": "No contexts retrieved, recall is 0"}

        return {"score": recall(contexts, expected_contexts)}
`;

const F1_CHECK = `class Code:
    def __call__(self, contexts: list, expected_contexts: list):
        if contexts and expected_contexts:
            found = precision(contexts, expected_contexts)
            complete = recall(contexts, expected_contexts)
        else:
            # Nothing expected is nothing missed; nothing expected and nothing retrieved is right.
            found = 0.0 if contexts or expected_contexts else 1.0
            complete = 0.0 if expected_contexts else 1.0

        both = found + complete
        return {
            "score": 2 * (found * complete) / both if both else 0.0,
            "details": f"Precision: {found}, Recall: {complete}",
        }
`;

const programOf =
  (parts: readonly string[]) =>
  (distance: ContextDistance): ExactCheckPython => ({
    imports: `from rapidfuzz.distance import ${DISTANCE[distance]}\n`,
    body: [similarityOf(distance), ...parts].join("\n\n"),
  });

/** Both halves read every pair, so each pair is measured once. */
const f1Of = programOf([PRECISION, RECALL, F1_CHECK]);

export const contextPrecisionCode = programOf([PRECISION, PRECISION_CHECK]);
export const contextRecallCode = programOf([RECALL, RECALL_CHECK]);
export const contextF1Code = (distance: ContextDistance): ExactCheckPython => {
  const { imports, body } = f1Of(distance);
  return {
    imports: `from functools import lru_cache\n\n${imports}`,
    body: `@lru_cache(maxsize=None)\n${body}`,
  };
};
