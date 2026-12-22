// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Nurturing's 15-minute email verified sync (see the process file). Without a Customer.io channel
 * nothing could be sent, so the pipeline holds no process.
 * Spec: enterprise/modules/nurturing/specs/email-verified-sync.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
} from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";

import type { NurturingModule } from "../app/nurturing.app.ts";
import type { NurturingRepositories } from "../repositories/nurturing.repositories.ts";
import {
  EMAIL_VERIFIED_SYNC_INTERVAL_MS,
  EMAIL_VERIFIED_SYNC_PROCESS_NAME,
  type EmailVerifiedSyncRunDeps,
  emailVerifiedSyncSchema,
  emailVerifiedSyncStateSchema,
  emailVerifiedSyncWake,
  runEmailVerifiedSync,
} from "./nurturing-email-verified-sync.process.ts";

export const NURTURING_EMAIL_VERIFIED_SYNC_PIPELINE_NAME = "nurturing_email_verified_sync" as const;

/** A run sends at most a few hundred people, one request each; one lease covers it. */
const SYNC_LEASE_MS = 10 * 60 * 1000;

function nurturingEmailVerifiedSyncHost(deps: Omit<EmailVerifiedSyncRunDeps, "now"> | undefined) {
  const host = definePipeline({
    name: NURTURING_EMAIL_VERIFIED_SYNC_PIPELINE_NAME,
    // `global`, like the other maintenance pipelines: no events, and it spans every tenant.
    aggregate: defineAggregate({ type: "global" }),
  }).withEvents([]);
  if (!deps) return host;
  return host.withProcessManager(EMAIL_VERIFIED_SYNC_PROCESS_NAME, (pm) =>
    pm
      .state(emailVerifiedSyncStateSchema, { lastWakeAt: null })
      .schedule({ everyMs: EMAIL_VERIFIED_SYNC_INTERVAL_MS })
      .onWake(emailVerifiedSyncWake)
      .intent(
        "sync",
        emailVerifiedSyncSchema,
        runEmailVerifiedSync({ ...deps, now: () => nowInstant().epochMilliseconds }),
      )
      .outbox({ leaseDurationMs: SYNC_LEASE_MS, concurrency: 1, batchSize: 1 }),
  );
}

/** The pipeline as a TYPE, derived from the builder above. */
export type NurturingEmailVerifiedSyncPipeline = ReturnType<
  ReturnType<typeof nurturingEmailVerifiedSyncHost>["build"]
>;

export function buildNurturingEmailVerifiedSyncPipeline(
  deps: Omit<EmailVerifiedSyncRunDeps, "now"> | undefined,
): NurturingEmailVerifiedSyncPipeline {
  return nurturingEmailVerifiedSyncHost(deps).build();
}

export const nurturingEmailVerifiedSyncEventing = defineEventingModule({
  pipeline: NURTURING_EMAIL_VERIFIED_SYNC_PIPELINE_NAME,
  build: ({ app, processStore }: EventingSetup<NurturingRepositories, NurturingModule>) =>
    buildNurturingEmailVerifiedSyncPipeline(
      app.syncsEmailVerified()
        ? {
            syncEmailVerified: (input) => app.syncEmailVerified(input),
            deleteDispatchedBefore: (params) => processStore.deleteDispatchedBefore(params),
          }
        : undefined,
    ),
});
