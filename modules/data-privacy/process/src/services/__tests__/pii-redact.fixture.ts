/**
 * A stand-in for the PII redaction model's Presidio route, built as the saas service builds its
 * answer: the entry Python-stripped, a JSON entry's escapes unfolded, offsets in code points, and
 * the masked text folded back. It finds a fixed list of names and any email.
 */
import type { PiiDetectionOutcome, PiiDetectionRequest } from "@langwatch/evaluation-contract";
import type { BatchEvaluationResult } from "@langwatch/evaluator-contract";

import { isPythonSpace } from "../../rules/python-whitespace.rules.ts";

const NAMES = ["Alice", "Bob", "Carol", "Dave"];
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/g;
const UNFOLD: Record<string, string> = { "\\n": "\n", "\\t": "\t", "\\r": "\r" };
const FOLD: Record<string, string> = { "\n": "\\n", "\t": "\\t", "\r": "\\r" };

type Finding = { entity_type: string; start: number; end: number; score: number };

function contentOf(text: string): { content: string; isJson: boolean } {
  const points = Array.from(text);
  let first = 0;
  let last = points.length;
  while (first < last && isPythonSpace(points[first])) first++;
  while (last > first && isPythonSpace(points[last - 1])) last--;
  const stripped = points.slice(first, last).join("");
  try {
    JSON.parse(stripped);
    return { content: stripped.replace(/\\[ntr]/g, (m) => UNFOLD[m] ?? m), isJson: true };
  } catch {
    return { content: stripped, isJson: false };
  }
}

function codePointAt(content: string, unit: number): number {
  return Array.from(content.slice(0, unit)).length;
}

export function modelFindingsOf(text: string, entities: readonly string[]) {
  const asked = new Set(entities.map((e) => e.toUpperCase()));
  const { content, isJson } = contentOf(text);
  const found: Finding[] = [];
  if (asked.has("PERSON")) {
    for (const name of NAMES) {
      for (const match of content.matchAll(new RegExp(`\\b${name}\\b`, "g"))) {
        const start = codePointAt(content, match.index);
        found.push({ entity_type: "PERSON", start, end: start + name.length, score: 0.9 });
      }
    }
  }
  if (asked.has("EMAIL_ADDRESS")) {
    for (const match of content.matchAll(EMAIL)) {
      const start = codePointAt(content, match.index);
      const end = codePointAt(content, match.index + match[0].length);
      found.push({ entity_type: "EMAIL_ADDRESS", start, end, score: 1 });
    }
  }
  found.sort((a, b) => a.start - b.start || a.end - b.end);
  const chars = Array.from(content);
  let anonymized = "";
  let cursor = 0;
  for (const f of found) {
    anonymized += chars.slice(cursor, f.start).join("") + `<${f.entity_type}>`;
    cursor = f.end;
  }
  anonymized += chars.slice(cursor).join("");
  if (isJson) anonymized = anonymized.replace(/[\n\t\r]/g, (c) => FOLD[c] ?? c);
  return { results: found, anonymized, empty: chars.length === 0 };
}

/** The route's answer to one batch. */
export function modelAnswerTo(input: PiiDetectionRequest): PiiDetectionOutcome {
  const results: BatchEvaluationResult = input.texts.map((text) => {
    const { results: found, anonymized, empty } = modelFindingsOf(text, input.entities);
    if (empty) return { status: "skipped" as const, details: "Input and output are both empty" };
    return {
      status: "processed" as const,
      score: found.length,
      passed: found.length === 0,
      raw_response: { results: found, anonymized },
    };
  });
  return { kind: "detected", results };
}
