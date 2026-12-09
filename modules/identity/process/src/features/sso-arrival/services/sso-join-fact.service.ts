import { IDENTITY_PIPELINE_NAME, type SsoJoinedEventData } from "@langwatch/identity-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { IdentityEventing } from "../../../eventing/identity-command-senders.store.ts";
import type { SsoArrivalJoinFacts } from "../rules/sso-arrival-contract.rules.ts";

/**
 * Records a join single sign-on made as identity's `sso_joined` fact on the person's own
 * aggregate (ADR-179); organization's peer subscriber puts the card line (ADR-228).
 */
export class SsoJoinFactService implements SsoArrivalJoinFacts {
  static create(deps: { eventing: IdentityEventing }): SsoJoinFactService {
    return new SsoJoinFactService(deps);
  }

  private constructor(private readonly deps: { eventing: IdentityEventing }) {}

  async recordJoined({
    userId,
    organizationId,
  }: {
    userId: string;
    organizationId: string;
  }): Promise<void> {
    const recorder = await this.deps.eventing.resolvePipelineCommand({
      pipeline: IDENTITY_PIPELINE_NAME,
      command: "recordSsoJoined",
    });
    if (recorder.kind === "unregistered") {
      throw new Error(`${IDENTITY_PIPELINE_NAME} is not registered in this process`);
    }
    const joined: SsoJoinedEventData = {
      tenantId: userId,
      userId,
      organizationId,
      occurredAt: nowInstant().epochMilliseconds,
    };
    await recorder.sender.send(joined);
  }
}

const logger = createLogger("langwatch:identity:sso-join-fact");

/** The longest a sign-in waits for its join fact before it goes on without it. */
const JOIN_FACT_WAIT_MS = 3_000;

/**
 * Records the join's fact, ids only (organization reads the address itself), and never holds the
 * sign-in past the wait: a stalled event store is logged, a failed write is logged, both go on.
 */
export async function recordJoinFactInTime({
  joins,
  userId,
  organizationId,
}: {
  joins: SsoArrivalJoinFacts;
  userId: string;
  organizationId: string;
}): Promise<void> {
  const recorded = joins
    .recordJoined({ userId, organizationId })
    .then(() => true)
    .catch((error: unknown) => {
      logger.error(
        { error, userId, organizationId },
        "a single sign-on join landed but its fact was not recorded (the sign-in still succeeded)",
      );
      return true;
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), JOIN_FACT_WAIT_MS);
  });
  const inTime = await Promise.race([recorded, waited]);
  clearTimeout(timer);
  if (!inTime) {
    logger.error(
      { userId, organizationId },
      "a single sign-on join fact did not answer in time; the sign-in went on without it",
    );
  }
}
