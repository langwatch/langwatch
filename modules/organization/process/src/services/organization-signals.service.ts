import type { Logger } from "@langwatch/observability";

import { hashedKey } from "../rules/sign-up-card.rules.ts";
import type { SignUpCardService } from "./sign-up-card.service.ts";

/**
 * The trail a sign-up, an invitation and a chosen integration leave outside
 * this feature. Every one of them is fire-and-forget by construction: an
 * organization that could not be announced is still an organization.
 */
export interface OrganizationSignals {
  trackServerEvent(
    input: Readonly<{
      userId: string;
      event: string;
      properties?: Readonly<Record<string, unknown>>;
    }>,
  ): void;
  // announceNewOrganization, announceJoin, sendHubspotSignupForm and reportError below are
  // properties of function type rather than method shorthand: tests hold a
  // mock built to this interface and assert on these members via
  // `expect(...).toHaveBeenCalledWith`, which is unsafe against a
  // method-shorthand member under `unbound-method`.
  announceNewOrganization: (
    input: Readonly<{
      userId: string;
      userName?: string | null;
      userEmail: string | null;
      organizationId: string;
      organizationName: string;
      phoneNumber?: string | undefined;
      signUpData?: Record<string, unknown> | undefined;
    }>,
  ) => Promise<void>;
  announceJoin: (
    input: Readonly<{
      userId: string;
      userName?: string | null;
      userEmail: string | null;
      organizationId: string;
      organizationName: string;
    }>,
  ) => Promise<void>;
  sendHubspotSignupForm: (
    input: Readonly<{
      userName?: string | null;
      userEmail: string | null;
      organizationName: string;
      phoneNumber?: string | undefined;
      signUpData?: Record<string, unknown> | undefined;
    }>,
  ) => Promise<void>;
  /** Never fatal: every caller of this is already on a non-fatal branch. */
  reportError: (
    error: unknown,
    context?: Readonly<{
      tags?: Readonly<Record<string, string>>;
      extra?: Readonly<Record<string, unknown>>;
    }>,
  ) => void;
}

/**
 * A new organisation and a join are lines on the person's #new-signups card (ADR-228); no
 * product-analytics sink or marketing gateway is composed, so those say so at debug.
 */
export class OrganizationSignalsService {
  private constructor() {}

  static create({
    logger,
    cards,
  }: {
    logger: Pick<Logger, "debug" | "error">;
    cards: Pick<SignUpCardService, "record">;
  }): OrganizationSignals {
    const unsent = (what: string) =>
      logger.debug(
        { signal: what },
        `no product-analytics sink is composed: ${what} is not recorded`,
      );

    return {
      trackServerEvent: (input) => unsent(`the organization event "${input.event}"`),
      announceNewOrganization: async (input) => {
        if (!input.userEmail) return;
        const folded = input.organizationName.trim().toLowerCase();
        await cards.record({
          email: input.userEmail,
          details: { organisationName: input.organizationName },
          event: {
            eventKey: `organisation:${hashedKey(folded)}`,
            kind: "organisation",
            userId: input.userId,
            organizationId: input.organizationId,
          },
        });
      },
      announceJoin: async (input) => {
        if (!input.userEmail) return;
        await cards.record({
          email: input.userEmail,
          details: { organisationName: input.organizationName },
          event: {
            eventKey: `joined:${input.organizationId}:${input.userId}`,
            kind: "joined",
            userId: input.userId,
            organizationId: input.organizationId,
          },
        });
      },
      sendHubspotSignupForm: async () => unsent("a sign-up form"),
      reportError: (error, context) => {
        logger.error({ error, tags: context?.tags }, "an organization surface failed");
      },
    };
  }
}
