import { IDENTITY_PIPELINE_NAME, type SsoJoinedEventData } from "@langwatch/identity-contract";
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
