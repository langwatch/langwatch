import {
  SIGN_UP_BLOCKED_EVENT_TYPE,
  SSO_AUTO_ADDED_EVENT_TYPE,
  signUpBlockedEventDataSchema,
  ssoAutoAddedEventDataSchema,
} from "@langwatch/auth-contract";
/**
 * signup_card (ADR-228): one aggregate per person, keyed by a random id per inbox, redrawn in
 * its ordered lane; auth's refusals and SSO joins (identity's, auth's) arrive as facts (ADR-179).
 * Spec: specs/internal-notices/sign-up-cards.feature
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
} from "@langwatch/eventing";
import { SSO_JOINED_EVENT_TYPE, ssoJoinedEventDataSchema } from "@langwatch/identity-contract";
import {
  SIGN_UP_CARD_EVENT_RECORDED_EVENT_TYPE,
  type SignUpCardEventRecordedData,
} from "@langwatch/organization-contract";
import { USER_CREATED_EVENT_TYPE, userCreatedEventDataSchema } from "@langwatch/user-contract";

import type { OrganizationModule } from "../app/organization.app.ts";
import type { OrganizationRepositories } from "../repositories/organization.repositories.ts";
import { CARD_RETENTION_DAYS } from "../rules/sign-up-card.rules.ts";
import { RecordSignUpCardEventCommand } from "./sign-up-card.commands.ts";
import {
  SIGN_UP_CARD_AGGREGATE_TYPE,
  SIGN_UP_CARD_PIPELINE_NAME,
  signUpCardEventRecordedEventSchema,
} from "./sign-up-card.events.ts";

/** What the pipeline asks of the cards: an event's sync in the card's lane, and peers' facts. */
type SignUpCardKeeper = Readonly<{
  sync: (input: { event: SignUpCardEventRecordedData }) => Promise<void>;
  recordBlocked: (input: { blockId: string; occurredAt: number }) => Promise<void>;
  recordAccount: (input: { userId: string }) => Promise<void>;
  /** Throws when the line could not be written, so the lane redelivers the fact. */
  recordJoined: (input: { userId: string; organizationId: string }) => Promise<void>;
}>;

function signUpCardCommands({ cards }: { cards: SignUpCardKeeper }) {
  return (
    definePipeline({
      name: SIGN_UP_CARD_PIPELINE_NAME,
      aggregate: defineAggregate({ type: SIGN_UP_CARD_AGGREGATE_TYPE }),
    })
      .withEvents([signUpCardEventRecordedEventSchema])
      .withCommand("recordSignUpCardEvent", RecordSignUpCardEventCommand)
      .withEventSubscriber("signUpCardSync", {
        events: [SIGN_UP_CARD_EVENT_RECORDED_EVENT_TYPE],
        handler: async (event) => {
          if (event.type !== SIGN_UP_CARD_EVENT_RECORDED_EVENT_TYPE) return;
          await cards.sync({ event: event.data });
        },
      })
      .withPeerSubscriber("signUpCardAuthBlocked", {
        eventType: SIGN_UP_BLOCKED_EVENT_TYPE,
        data: signUpBlockedEventDataSchema,
        handle: async (blocked) => {
          await cards.recordBlocked({ blockId: blocked.blockId, occurredAt: blocked.occurredAt });
        },
      })
      // A new account joins the card its address already has, so erasing the account finds it.
      .withPeerSubscriber("signUpCardUserCreated", {
        eventType: USER_CREATED_EVENT_TYPE,
        data: userCreatedEventDataSchema,
        options: { enqueue: { filter: (created) => created.backfilled !== true } },
        handle: async (created) => {
          if (created.backfilled === true) return;
          await cards.recordAccount({ userId: created.userId });
        },
      })
      // A join single sign-on made is a "Joined" line; the line's key collapses a redelivery.
      .withPeerSubscriber("signUpCardSsoJoined", {
        eventType: SSO_JOINED_EVENT_TYPE,
        data: ssoJoinedEventDataSchema,
        handle: ({ userId, organizationId }) => cards.recordJoined({ userId, organizationId }),
      })
      .withPeerSubscriber("signUpCardSsoAutoAdded", {
        eventType: SSO_AUTO_ADDED_EVENT_TYPE,
        data: ssoAutoAddedEventDataSchema,
        handle: ({ userId, organizationId }) => cards.recordJoined({ userId, organizationId }),
      })
  );
}

export type SignUpCardDefinition = ReturnType<ReturnType<typeof signUpCardCommands>["build"]>;

export function buildSignUpCardPipeline({
  cards,
}: {
  cards: SignUpCardKeeper;
}): SignUpCardDefinition {
  // Every card event expires 90 days after it was written, whatever the tenant's (ADR-228).
  return signUpCardCommands({ cards })
    .withRetention({ resolve: async () => ({ traces: CARD_RETENTION_DAYS }) })
    .build();
}

export const signUpCardEventing = defineEventingModule({
  pipeline: SIGN_UP_CARD_PIPELINE_NAME,
  build: ({ app }: EventingSetup<OrganizationRepositories, OrganizationModule>) =>
    app.signUpCardPipeline(),
  connect: ({ app, commands }) => app.connectSignUpCard(commands),
});
