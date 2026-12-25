/**
 * How the PII model's answer for one piece is keyed and kept for reuse (ADR-213 v3): an HMAC key,
 * and a value of entities, offsets and scores only, from which the answer rebuilds exactly.
 * Spec: modules/data-privacy/specs/pii-piece-answer-reuse.feature
 */
import { createHmac } from "node:crypto";

import type { PIIRedactionLevel } from "@langwatch/trace-contract";
import { z } from "zod";

import {
  mergeOverlapping,
  type PresidioFinding,
  presidioEntitiesFor,
  presidioFindingsSchema,
} from "./pii-analysis.rules.ts";
import { rebuiltModelMask } from "./pii-redaction-split.rules.ts";

/** How long a piece's answer is kept: a conversation's turns come minutes apart. */
export const PII_PIECE_ANSWER_TTL_MS = 60 * 60_000;

/** Raised whenever what is kept, or what the model answers for it, changes shape. */
const PII_PIECE_ANSWER_VERSION = 1;

/** What the answer key is derived under, so it never equals the key pepper itself. */
const PIECE_ANSWER_KEY_LABEL = "pii-piece-answer";

/** The answer key: an HMAC of its label under the deployment's key pepper. */
export function piiPieceAnswerKey(keyPepper: string): Uint8Array {
  return createHmac("sha256", keyPepper).update(PIECE_ANSWER_KEY_LABEL).digest();
}

/** Everything the model's answer for a text depends on, besides the text. */
export type PieceAnswerScope = Readonly<{
  projectId: string;
  piiRedactionLevel: PIIRedactionLevel;
  entities?: readonly string[] | undefined;
  minThreshold?: number | undefined;
  /** The listed field's key, for a field's whole value: its answer is reused only there. */
  field?: string | undefined;
}>;

/** The model's answer for one text: findings in its code points, and its own masked text. */
export type PieceAnswerBody = Readonly<{ findings: unknown; anonymized: unknown }>;

/**
 * One text's key in its scope: a keyed hash, so a short text cannot be guessed from it. `model`
 * names the deployment's model, so a new one starts with nothing kept.
 */
export function pieceAnswerKeyOf({
  key,
  model,
  scope,
  text,
}: {
  key: Uint8Array;
  model: string;
  scope: PieceAnswerScope;
  text: string;
}): string {
  const entities = presidioEntitiesFor(scope.piiRedactionLevel, scope.entities).toSorted();
  const settings = [
    PII_PIECE_ANSWER_VERSION,
    model,
    scope.projectId,
    scope.piiRedactionLevel,
    entities,
    scope.minThreshold ?? null,
    ...(scope.field === undefined ? [] : [{ field: scope.field }]),
  ];
  return createHmac("sha256", key)
    .update(JSON.stringify(settings))
    .update("\u0000")
    .update(text)
    .digest("hex");
}

const storedSchema = z.array(
  z.tuple([z.string().min(1), z.number().int(), z.number().int(), z.number()]),
);

/** What is kept of an answer, or `unkept` when it does not rebuild exactly from its findings. */
export type StoredPieceAnswer =
  | Readonly<{ kind: "kept"; value: string }>
  | Readonly<{ kind: "unkept" }>;

/** A kept value read back, or `unreadable` when it does not read or fit the text. */
type ReadPieceAnswer =
  | Readonly<{ kind: "answer"; findings: PresidioFinding[]; anonymized: string }>
  | Readonly<{ kind: "unreadable" }>;

/** What is kept of a line's findings, in its code points, or `unkept` when one falls outside it. */
export function storedLineAnswerOf({
  text,
  findings,
}: {
  text: string;
  findings: readonly PresidioFinding[];
}): StoredPieceAnswer {
  if (rebuiltModelMask({ text, findings }).kind !== "rebuilt") return { kind: "unkept" };
  const value = findings.map((f) => [f.entity_type, f.start, f.end, f.score]);
  return { kind: "kept", value: JSON.stringify(value) };
}

/**
 * What is kept of an answer: each finding's entity, offsets and score, and only when the model's
 * masked text is exactly the text with those findings masked in place.
 */
export function storedPieceAnswerOf({
  text,
  answer,
}: {
  text: string;
  answer: PieceAnswerBody;
}): StoredPieceAnswer {
  const parsed = presidioFindingsSchema.safeParse(answer.findings);
  if (!parsed.success) return { kind: "unkept" };
  const rebuilt = rebuiltModelMask({ text, findings: parsed.data });
  if (rebuilt.kind !== "rebuilt" || rebuilt.masked !== answer.anonymized) return { kind: "unkept" };
  const value = parsed.data.map((f) => [f.entity_type, f.start, f.end, f.score]);
  return { kind: "kept", value: JSON.stringify(value) };
}

/**
 * A kept value united with a fresh one for the same text, overlaps merged as the model's findings
 * are; a held value that does not read counts as none. The Redis repository runs the same union
 * as one script.
 */
export function unitedStoredAnswers({
  held,
  fresh,
}: {
  held: string | undefined;
  fresh: string;
}): string {
  const findings = [...storedFindingsOf(held), ...storedFindingsOf(fresh)];
  const value = mergeOverlapping(findings).map((f) => [f.entity_type, f.start, f.end, f.score]);
  return JSON.stringify(value);
}

/** Whether a fresh value holds no finding: written over a held one, it would only renew it. */
export function isCleanStoredAnswer(stored: string): boolean {
  return storedFindingsOf(stored).length === 0;
}

function storedFindingsOf(stored: string | undefined): PresidioFinding[] {
  if (stored === undefined) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return [];
  }
  const parsed = storedSchema.safeParse(raw);
  if (!parsed.success) return [];
  return parsed.data.map(([entity_type, start, end, score]) => ({
    entity_type,
    start,
    end,
    score,
  }));
}

/** The answer a kept value stands for: its findings and the masked text they rebuild. */
export function pieceAnswerOfStored({
  text,
  stored,
}: {
  text: string;
  stored: string;
}): ReadPieceAnswer {
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return { kind: "unreadable" };
  }
  const parsed = storedSchema.safeParse(raw);
  if (!parsed.success) return { kind: "unreadable" };
  const findings = parsed.data.map(([entity_type, start, end, score]) => ({
    entity_type,
    start,
    end,
    score,
  }));
  const rebuilt = rebuiltModelMask({ text, findings });
  if (rebuilt.kind !== "rebuilt") return { kind: "unreadable" };
  return { kind: "answer", findings, anonymized: rebuilt.masked };
}
