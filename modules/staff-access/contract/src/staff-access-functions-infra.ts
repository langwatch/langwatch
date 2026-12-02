/**
 * The infra ops function (ADR-202, amendment 2026-12-02 infra): what each workload and Lambda
 * function runs. Never a container's environment, arguments or command.
 * Spec: modules/staff-access/specs/staff-access-functions-infra.feature
 */
import { z } from "zod";

import {
  entry,
  isoTime,
  pageInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

/** `not_configured`: the deployment names no namespaces or functions, as a self-hosted install. */
export const staffAccessInfraStateSchema = z.enum([
  "ok",
  "not_configured",
  "forbidden",
  "unavailable",
]);
export type StaffAccessInfraState = z.infer<typeof staffAccessInfraStateSchema>;

export const STAFF_ACCESS_INFRA_FUNCTIONS = {
  "infra.deployments": entry({
    title: "The image, replicas and rollback image of each workload and Lambda function",
    scope: "platform",
    answers:
      "What really runs in production right now, who rolled it out, and what a rollback restores.",
    input: z.object({ ...pageInput }).strict(),
    output: z
      .object({
        cluster: staffAccessInfraStateSchema,
        /** One row per container of each Deployment and StatefulSet in the named namespaces. */
        workloads: staffAccessPageSchema(
          z
            .object({
              workload: z.string(),
              namespace: z.string(),
              kind: z.enum(["Deployment", "StatefulSet"]),
              container: z.string(),
              /** `repository:tag@sha256:...` from a running pod of the current revision. */
              image: z.string(),
              /** The previous ReplicaSet's image; null for a StatefulSet or a first revision. */
              rollbackImage: z.string().nullable(),
              readyReplicas: z.number().int(),
              desiredReplicas: z.number().int(),
              revision: z.string().nullable(),
              lastRolloutAt: isoTime.nullable(),
              owner: z.enum(["helm", "terraform", "unknown"]),
              helmRelease: z.string().nullable(),
            })
            .strict(),
        ),
        /** `forbidden` or `unavailable` when no function could be read for that reason. */
        lambda: staffAccessInfraStateSchema,
        /** Every configured function on one page: the allowlist is config, at most 50 ARNs. */
        lambdaFunctions: staffAccessPageSchema(
          z
            .object({
              functionArn: z.string(),
              functionName: z.string(),
              imageUri: z.string().nullable(),
              lastModifiedAt: isoTime.nullable(),
              /** `ok`, or why this one function could not be read. */
              state: z.enum(["ok", "not_found", "forbidden", "unavailable"]),
            })
            .strict(),
        ),
      })
      .strict(),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
