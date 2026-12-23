/**
 * organization_inbox_claim (ADR-221 v11): user's created fact settles the new account's inbox
 * after its row committed, so two accounts created at once still leave the oldest alone on it.
 * Spec: specs/auth/sign-up-one-account-per-inbox.feature
 */
import { type LedgerActor, SYSTEM_ACTORS } from "@langwatch/authorization";
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
} from "@langwatch/eventing";
import { USER_CREATED_EVENT_TYPE, userCreatedEventDataSchema } from "@langwatch/user-contract";

import type { OrganizationModule } from "../app/organization.app.ts";
import type { OrganizationRepositories } from "../repositories/organization.repositories.ts";
import type { InboxClaimService } from "../services/inbox-claim.service.ts";
import { RefuseInboxClaimCommand } from "./inbox-claim.commands.ts";
import {
  INBOX_CLAIM_AGGREGATE_TYPE,
  INBOX_CLAIM_PIPELINE_NAME,
  inboxClaimRefusedEventSchema,
} from "./inbox-claim.events.ts";
import {
  INBOX_CLAIM_DEACTIVATE_INTENT,
  INBOX_CLAIM_DEACTIVATE_MAX_ATTEMPTS,
  INBOX_CLAIM_PROCESS_INITIAL_STATE,
  INBOX_CLAIM_PROCESS_NAME,
  inboxClaimDeactivateIntentSchema,
  inboxClaimProcessStateSchema,
  inboxClaimRefused,
} from "./inbox-claim.process.ts";

type InboxClaims = Pick<InboxClaimService, "settle" | "deactivateRefused">;

/** The seed step's facts name accounts older than the rule; a directory push is exempt (owner). */
function settles({ backfilled, actor }: { backfilled?: boolean; actor?: LedgerActor }): boolean {
  if (backfilled === true) return false;
  return !(actor?.type === "system" && actor.id === SYSTEM_ACTORS.scim);
}

function inboxClaimCommands({ claims }: { claims: InboxClaims }) {
  return definePipeline({
    name: INBOX_CLAIM_PIPELINE_NAME,
    aggregate: defineAggregate({ type: INBOX_CLAIM_AGGREGATE_TYPE }),
  })
    .withEvents([inboxClaimRefusedEventSchema])
    .withCommand("refuseInboxClaim", RefuseInboxClaimCommand)
    .withPeerSubscriber("inboxClaimUserCreated", {
      eventType: USER_CREATED_EVENT_TYPE,
      data: userCreatedEventDataSchema,
      options: { enqueue: { filter: settles } },
      handle: async (created) => {
        if (!settles(created)) return;
        await claims.settle({ userId: created.userId });
      },
    })
    .withProcessManager(INBOX_CLAIM_PROCESS_NAME, (pm) =>
      pm
        .state(inboxClaimProcessStateSchema, INBOX_CLAIM_PROCESS_INITIAL_STATE)
        .intent(INBOX_CLAIM_DEACTIVATE_INTENT, inboxClaimDeactivateIntentSchema, ({ userId }) =>
          claims.deactivateRefused({ userId }),
        )
        .on(inboxClaimRefusedEventSchema, inboxClaimRefused)
        .outbox({ maxAttempts: INBOX_CLAIM_DEACTIVATE_MAX_ATTEMPTS }),
    );
}

export type InboxClaimDefinition = ReturnType<ReturnType<typeof inboxClaimCommands>["build"]>;

export function buildInboxClaimPipeline({ claims }: { claims: InboxClaims }): InboxClaimDefinition {
  return inboxClaimCommands({ claims }).build();
}

export const inboxClaimEventing = defineEventingModule({
  pipeline: INBOX_CLAIM_PIPELINE_NAME,
  build: ({ app }: EventingSetup<OrganizationRepositories, OrganizationModule>) =>
    app.inboxClaimPipeline(),
  connect: ({ app, commands }) => app.connectInboxClaim(commands),
});
