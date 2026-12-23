/**
 * `pii.readAround`: the PII redaction model reads only the text around what these patterns match.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { LinearPatternError } from "./data-privacy.linear-pattern-syntax.ts";
import { LinearPattern } from "./data-privacy.linear-pattern.ts";

/** Ready-made patterns a rule switches on by name; each brings its own reach. */
export const PII_NAMED_PATTERNS = [
  "sign_off",
  "mail_header",
  "greeting",
  "contact_person",
  "initials",
  "full_name",
] as const;
export type PiiNamedPattern = (typeof PII_NAMED_PATTERNS)[number];

/**
 * What a rule's patterns do: `redact` replaces the analysis of whole texts; `count` leaves it as it
 * is, calls no model of its own and counts what `redact` would read.
 */
export const PII_READ_AROUND_MODES = ["redact", "count"] as const;

export const PII_READ_AROUND_LIMITS = {
  patterns: 20,
  patternCharacters: 1_000,
  labelCharacters: 40,
  /** Characters read on one side of a match, also when the reach is given in lines. */
  characters: 1_000,
  lines: 20,
} as const;

/** Why a pattern may not be saved, as a sentence for the person who wrote it; none when it may. */
export function piiPatternProblemsOf(source: string): string[] {
  try {
    LinearPattern.compile({ source, ignoreCase: false });
    return [];
  } catch (error) {
    if (error instanceof LinearPatternError) return [error.message];
    throw error;
  }
}

const namedPatternSchemaDefinition = z.object({ named: z.enum(PII_NAMED_PATTERNS) }).strict();

const customPatternSchemaDefinition = z
  .object({
    /** What the settings page calls it. */
    label: z.string().trim().min(1).max(PII_READ_AROUND_LIMITS.labelCharacters).optional(),
    pattern: z
      .string()
      .min(1)
      .max(PII_READ_AROUND_LIMITS.patternCharacters)
      .superRefine((source, ctx) => {
        for (const message of piiPatternProblemsOf(source)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message });
        }
      }),
    /** Matches upper and lower case alike, as `(?i)` before the pattern does. */
    ignoreCase: z.boolean().optional(),
    unit: z.enum(["characters", "lines"]),
    /** A run of spaces and line breaks counts as one character. */
    before: z.number().int().min(0).max(PII_READ_AROUND_LIMITS.characters),
    after: z.number().int().min(0).max(PII_READ_AROUND_LIMITS.characters),
  })
  .strict()
  .superRefine(({ unit, before, after }, ctx) => {
    if (unit === "characters") return;
    for (const [path, lines] of Object.entries({ before, after })) {
      if (lines <= PII_READ_AROUND_LIMITS.lines) continue;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `At most ${PII_READ_AROUND_LIMITS.lines} lines can be read on one side`,
        path: [path],
      });
    }
  });

const piiReadAroundSchemaDefinition = z
  .object({
    mode: z.enum(PII_READ_AROUND_MODES),
    patterns: z
      .array(z.union([namedPatternSchemaDefinition, customPatternSchemaDefinition]))
      .min(1)
      .max(PII_READ_AROUND_LIMITS.patterns),
  })
  .strict();
export interface PiiReadAroundSchema extends Named<typeof piiReadAroundSchemaDefinition> {}
export const piiReadAroundSchema: PiiReadAroundSchema = piiReadAroundSchemaDefinition;
export type PiiReadAround = z.infer<typeof piiReadAroundSchema>;

/** One entry of the setting: a named pattern, or a regular expression with its reach. */
export type PiiReadAroundPattern = PiiReadAround["patterns"][number];

/** The most UTC days a staff session reads estimates of. */
export const PII_READ_AROUND_ESTIMATE_DAYS_MAX = 30;

/** What `redact` would have read of one project on one UTC day, and cost; numbers only. */
export type PiiReadAroundEstimate = Readonly<{
  /** The UTC day, as `2026-12-22`. */
  day: string;
  /** Characters of the whole texts, read without the setting. */
  wholeCharacters: number;
  windows: number;
  /** Characters around the matches, repeats included: what the customer is billed. */
  characters: number;
  /** Of those, the ones a batch holds once: the most the model is called on. */
  distinctCharacters: number;
  /** Characters of texts the search had no time for, masked without the model. */
  unsearchedCharacters: number;
  ourCostLowNanoUsd: number;
  ourCostHighNanoUsd: number;
  customerPriceNanoUsd: number;
}>;
