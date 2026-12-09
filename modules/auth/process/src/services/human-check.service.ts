import { ClientAddress } from "@langwatch/api/policy";
import {
  HumanCheckFailedError,
  HumanCheckUnavailableError,
  PROVIDER_SIGN_IN_CHALLENGE_HEADER,
} from "@langwatch/auth-contract";
import { createLogger } from "@langwatch/observability";

import type { SignUpChallengeChannel } from "../channels/sign-up-challenge.channel.ts";
import { isProviderSignInStart } from "../rules/provider-sign-in-challenge.rules.ts";

const logger = createLogger("langwatch:auth:human-check");

/** What the check reads through; a null challenge is a deployment without both Turnstile keys. */
export interface HumanCheckDeps {
  challenge: Pick<SignUpChallengeChannel, "verify"> | null;
}

/**
 * The Turnstile check email sign-up asks for, asked again before a social or OAuth sign-in hands
 * the browser to its provider, an invitation is accepted and invitations are sent (ADR-211 v5).
 */
export class HumanCheckService {
  private constructor(private readonly deps: HumanCheckDeps) {}

  static create(deps: HumanCheckDeps): HumanCheckService {
    return new HumanCheckService(deps);
  }

  /** Throws a handled refusal unless the token passes; no keys, no check. */
  async assertPassed({
    token,
    remoteIp,
    purpose,
  }: {
    token: string | undefined;
    remoteIp: string | undefined;
    /** Logged with a refusal, so an operator sees which door it was. */
    purpose: string;
  }): Promise<void> {
    const { challenge } = this.deps;
    if (!challenge) return;

    const verdict = await challenge.verify({ token, remoteIp });
    if (verdict === "passed") return;

    logger.warn({ purpose, verdict }, "a request was refused its human check");
    if (verdict === "unavailable") throw new HumanCheckUnavailableError();
    throw new HumanCheckFailedError({ reason: verdict });
  }

  /** The door's check on a provider sign-in start; every other request passes untouched. */
  async assertProviderSignInPassed({ request }: { request: Request }): Promise<void> {
    const pathname = new URL(request.url).pathname;
    if (!isProviderSignInStart({ pathname, method: request.method })) return;

    await this.assertPassed({
      token: request.headers.get(PROVIDER_SIGN_IN_CHALLENGE_HEADER) ?? undefined,
      remoteIp: ClientAddress.resolvedFor(request),
      purpose: `provider sign-in start ${pathname}`,
    });
  }
}
