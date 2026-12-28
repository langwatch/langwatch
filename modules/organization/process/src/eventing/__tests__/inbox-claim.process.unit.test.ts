/**
 * @vitest-environment node
 * @unit
 * organization_inbox_claim's process (ADR-221 v11): a refused account's first refusal asks for one
 * deactivation; a repeated or redelivered refusal asks nothing.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import { intentAccessorOf } from "@langwatch/eventing/testing";
import type { OrganizationInboxClaimRefusedEventData } from "@langwatch/organization-contract";
import { describe, expect, it } from "vitest";

import {
  INBOX_CLAIM_DEACTIVATE_INTENT,
  INBOX_CLAIM_PROCESS_INITIAL_STATE,
  inboxClaimRefused,
} from "../inbox-claim.process.ts";

const AT = Date.UTC(2026, 11, 5, 9);
const TRIAL = "user_trial";

const refusal: OrganizationInboxClaimRefusedEventData = {
  tenantId: TRIAL,
  userId: TRIAL,
  holderUserId: "user_sam",
  domain: "mailbox.example",
  occurredAt: AT,
};

function handle(state: Parameters<typeof inboxClaimRefused>[0], at: number) {
  return inboxClaimRefused(state, refusal, {
    at,
    now: at,
    key: TRIAL,
    projectId: TRIAL,
    intent: intentAccessorOf({
      deactivate: (messageKey, payload) => ({
        messageKey,
        intentType: INBOX_CLAIM_DEACTIVATE_INTENT,
        payload,
      }),
    }),
  });
}

describe("inboxClaimRefused", () => {
  describe("when an account's refusal arrives for the first time", () => {
    /** @scenario "A replayed created fact changes nothing" */
    it("asks for one deactivation keyed by the account, and remembers it", () => {
      const first = handle(INBOX_CLAIM_PROCESS_INITIAL_STATE, AT);

      expect(first.state).toEqual({ refusedAt: AT });
      expect(first.intents).toEqual([
        {
          messageKey: `deactivate:${TRIAL}`,
          intentType: INBOX_CLAIM_DEACTIVATE_INTENT,
          payload: { userId: TRIAL },
        },
      ]);
    });
  });

  describe("when the same account's refusal arrives again", () => {
    /** @scenario "A replayed created fact changes nothing" */
    it("asks for nothing: the account's refusal is already settled", () => {
      const first = handle(INBOX_CLAIM_PROCESS_INITIAL_STATE, AT);
      const again = handle(first.state, AT + 60_000);

      expect(again.state).toEqual({ refusedAt: AT });
      expect(again.intents ?? []).toEqual([]);
    });
  });
});
