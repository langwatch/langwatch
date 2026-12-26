import type { ExactCheckPython } from "./exact-checks.python.ts";

/**
 * The Python of the context checks (ADR-287): how close each retrieved context is to an expected
 * one, by the distance the settings name. Each function gives the number rapidfuzz gives.
 */
const LEVENSHTEIN = `def similarity(left, right):
    # 1 minus the edits between the texts over the longer one's length (Levenshtein). Each number
    # holds a column of the edit table, one bit per character, so long texts stay fast.
    if not left or not right:
        return 1.0 if left == right else 0.0
    places = {}
    for index, char in enumerate(left):
        places[char] = places.get(char, 0) | 1 << index
    every = (1 << len(left)) - 1
    last = 1 << (len(left) - 1)
    rises, falls, distance = every, 0, len(left)
    for char in right:
        same = places.get(char, 0) | falls
        level = (((same & rises) + rises) ^ rises) | same
        up = falls | (every & ~(level | rises))
        down = rises & level
        if up & last:
            distance += 1
        elif down & last:
            distance -= 1
        up = ((up << 1) | 1) & every
        down = (down << 1) & every
        rises = down | (every & ~(level | up))
        falls = up & level
    return 1 - distance / max(len(left), len(right))
`;

const HAMMING = `def similarity(left, right):
    # 1 minus the places where the texts differ over the longer one's length (Hamming).
    longest = max(len(left), len(right))
    if longest == 0:
        return 1.0
    different = sum(a != b for a, b in zip(left, right)) + abs(len(left) - len(right))
    return 1 - different / longest
`;

const jaroNamed = (name: string): string => `def ${name}(left, right):
    # The characters the texts share near the same place, less those out of order (Jaro). Each
    # number holds one bit per character of the longer text, so long texts stay fast.
    if not left or not right:
        return 1.0 if left == right else 0.0
    if len(left) > len(right):
        left, right = right, left
    reach = max(len(right) // 2 - 1, 0)
    places = {}
    for index, char in enumerate(right):
        places[char] = places.get(char, 0) | 1 << index
    free = (1 << len(right)) - 1
    shared, taken = [], []
    for index, char in enumerate(left):
        near = (1 << (index + reach + 1)) - (1 << max(index - reach, 0))
        match = places.get(char, 0) & free & near
        if match:
            first = match & -match
            free ^= first
            shared.append(char)
            taken.append(first.bit_length() - 1)
    if not shared:
        return 0.0
    moved = sum(a != right[place] for a, place in zip(shared, sorted(taken))) // 2
    count = len(shared)
    return (count / len(left) + count / len(right) + (count - moved) / count) / 3
`;

const JARO_WINKLER = `${jaroNamed("jaro")}

def similarity(left, right):
    # Jaro, closer to 1 for texts that start the same (Jaro-Winkler).
    score = jaro(left, right)
    if score > 0.7:
        start = 0
        while start < min(4, len(left), len(right)) and left[start] == right[start]:
            start += 1
        score += start * 0.1 * (1 - score)
    return score
`;

export type ContextDistance = "levenshtein" | "hamming" | "jaro" | "jaro_winkler";

const SIMILARITY: Readonly<Record<ContextDistance, string>> = {
  levenshtein: LEVENSHTEIN,
  hamming: HAMMING,
  jaro: jaroNamed("similarity"),
  jaro_winkler: JARO_WINKLER,
};

const PRECISION = `def precision(closeness):
    # Average precision: a relevant context counts more the earlier it was retrieved.
    relevant = [max(row) >= 0.5 for row in closeness]
    at_each = [sum(relevant[: i + 1]) / (i + 1) for i, hit in enumerate(relevant) if hit]
    return sum(at_each) / (sum(relevant) + 1e-10)
`;

const RECALL = `def recall(closeness):
    # The share of the expected contexts that were retrieved.
    found = [max(column) > 0.5 for column in zip(*closeness)]
    return sum(found) / len(found)
`;

const CLOSENESS = `def closeness_of(contexts, expected_contexts):
    # One row for each retrieved context, one number for each expected one.
    return [
        [similarity(context, expected) for expected in expected_contexts]
        for context in contexts
    ]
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

        closeness = closeness_of(contexts, expected_contexts)
        return {"score": precision(closeness)}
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

        closeness = closeness_of(contexts, expected_contexts)
        return {"score": recall(closeness)}
`;

const F1_CHECK = `class Code:
    def __call__(self, contexts: list, expected_contexts: list):
        if contexts and expected_contexts:
            closeness = closeness_of(contexts, expected_contexts)
            found, complete = precision(closeness), recall(closeness)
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
    imports: "",
    body: [SIMILARITY[distance], CLOSENESS, ...parts].join("\n\n"),
  });

export const contextPrecisionCode = programOf([PRECISION, PRECISION_CHECK]);
export const contextRecallCode = programOf([RECALL, RECALL_CHECK]);
export const contextF1Code = programOf([PRECISION, RECALL, F1_CHECK]);
