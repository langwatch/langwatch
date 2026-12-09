/**
 * The OTLP receiver's session, `@langwatch/trace-contract/otlp-ingest`; never the root. The OTLP
 * door's module starts a log throttle on load, which no other importer of the contract should pay.
 */
import type { Named } from "@langwatch/module";
import { otlpIngestCredentialSchema } from "@langwatch/otlp/door";
import { z } from "zod";

/** The receiver's credential, plus the scenario run a run key was minted for (ADR-228). */
const traceOtlpIngestCredentialSchemaDefinition = z.object({
  ...otlpIngestCredentialSchema.shape,
  scenarioRunId: z.string().min(1).optional(),
});
export interface TraceOtlpIngestCredentialSchema extends Named<
  typeof traceOtlpIngestCredentialSchemaDefinition
> {}
export const traceOtlpIngestCredentialSchema: TraceOtlpIngestCredentialSchema =
  traceOtlpIngestCredentialSchemaDefinition;
export type TraceOtlpIngestCredential = Readonly<z.infer<typeof traceOtlpIngestCredentialSchema>>;
