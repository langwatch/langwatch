/**
 * The privacy ops functions (ADR-202): read which texts of each project reach the PII redaction
 * model, and set that scope on one Strict rule through data-privacy (a write, `org:support` only).
 * Spec: modules/staff-access/specs/staff-access-functions-privacy.feature
 */
import { z } from "zod";

import { entry, pageInput, staffAccessPageSchema } from "./staff-access-function-shapes.ts";

// Data privacy's own words, spelled here so the router's type graph stays off its contract.
const contentCategorySchema = z.enum(["input", "output", "system", "tools"]);
const scopeTierSchema = z.enum(["ORGANIZATION", "DEPARTMENT", "TEAM", "PROJECT"]);
const piiLevelSchema = z.enum(["disabled", "essential", "strict", "custom"]);
const projectIdInput = z.string().min(1).max(200);

const piiModelScopeRow = z
  .object({
    projectId: z.string(),
    level: piiLevelSchema,
    /** JSON keys whose values alone reach the model; empty sends every text whole. */
    fields: z.array(z.string()),
    skipCategories: z.array(contentCategorySchema),
    /** The tier whose rule sets the level; null when the platform default applies. */
    setAt: scopeTierSchema.nullable(),
  })
  .strict();

export const STAFF_ACCESS_PRIVACY_FUNCTIONS = {
  "privacy.pii_model_scope": entry({
    title:
      "Each project's PII level, model fields and skipped categories, and which rule sets them",
    scope: "org",
    answers:
      "Which texts of each project the PII redaction model reads under Strict, and whether the " +
      "project, its team or the organization holds the rule, before a scope is set on it.",
    input: z.object({ projectId: projectIdInput.optional(), ...pageInput }).strict(),
    output: staffAccessPageSchema(piiModelScopeRow),
  }),
  "privacy.set_pii_model_scope": entry({
    title: "Set the PII model fields and skipped categories on one Strict rule (changes settings)",
    scope: "org",
    writes: true,
    answers:
      "Cuts what a project's Strict pass sends to the PII redaction model: writes the JSON keys " +
      "whose values alone reach it, and the content categories it never reads, on the project's " +
      "own rule, its team's or its organization's. The rule must already be at the Strict or " +
      "Custom level; its other settings are kept. Empty lists send every text whole again.",
    input: z
      .object({
        projectId: projectIdInput,
        /** The rule written, relative to the project. */
        scopeType: z.enum(["PROJECT", "TEAM", "ORGANIZATION"]),
        fields: z.array(z.string().trim().min(1).max(128)).max(100),
        skipCategories: z.array(contentCategorySchema).max(4),
      })
      .strict(),
    output: piiModelScopeRow,
  }),
};
