/**
 * Short keys for long texts. V8 gives every text of one length over 16,383 characters the same
 * hash, so a lookup by such texts compares each with every other.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import { createHash } from "node:crypto";

const LONGEST_KEY = 1000;

/** A text of a fixed length that stands for this one. */
export const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The text itself, or its digest when it is long. */
export const lookupKey = (text: string): string =>
  text.length > LONGEST_KEY ? digestOf(text) : text;
