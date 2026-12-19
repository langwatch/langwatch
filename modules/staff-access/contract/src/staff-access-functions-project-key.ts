/**
 * The temporary project key write function (ADR-202, amendment 2026-12-19).
 * Spec: modules/staff-access/specs/staff-access-functions-project-key.feature
 */
import { z } from "zod";

import { entry, isoTime, type StaffAccessFunctionEntry } from "./staff-access-function-shapes.ts";

export const STAFF_ACCESS_PROJECT_KEY_FUNCTIONS = {
  "project.temporary_api_key": entry({
    title: "Mint a project API key that expires with this session (creates a credential)",
    scope: "org",
    writes: true,
    answers:
      "Gives the agent a key bound to one project of the organization, to run an SDK experiment: " +
      "it reads prompts and datasets, starts experiments, logs their results and runs evaluators. " +
      "It expires when the session does, within the hour. The session must be approved to spend. " +
      "The token is answered once and never stored in the trail.",
    input: z.object({ projectId: z.string().min(1).max(200) }).strict(),
    output: z
      .object({
        /** The token, shown once; use it as LANGWATCH_API_KEY with LANGWATCH_PROJECT_ID. */
        apiKey: z.string(),
        apiKeyId: z.string(),
        projectId: z.string(),
        expiresAt: isoTime,
        permissions: z.array(z.string()),
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
