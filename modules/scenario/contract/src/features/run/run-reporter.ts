/**
 * Who reported a run's conversation, as the door authenticated them: never read from a payload.
 * @see modules/scenario/specs/scenario-grading-reader.feature
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * A person (an access token or an in-app session), an API key's own row, or a legacy project key,
 * which has no principal. The first two are `PrincipalRef`'s shape, described here so the contract
 * does not depend on the authorization package.
 */
const runReporterSchemaDefinition = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), id: z.string().min(1) }),
  z.object({ type: z.literal("apiKey"), id: z.string().min(1) }),
  z.object({ type: z.literal("legacyProjectKey") }),
]);
export interface RunReporterSchema extends Named<typeof runReporterSchemaDefinition> {}
export const runReporterSchema: RunReporterSchema = runReporterSchemaDefinition;
export type RunReporter = z.infer<typeof runReporterSchema>;
