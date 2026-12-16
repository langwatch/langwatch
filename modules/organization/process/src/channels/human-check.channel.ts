import type { OrganizationHumanCheck } from "@langwatch/organization-contract";

/** Which invitation act a check guards, named in auth's refusal log. */
export type HumanCheckPurpose = "invite_acceptance" | "invite_sending";

/**
 * Auth's Turnstile check, asked before an invitation is accepted or sent from the browser
 * (ADR-211 v5). Throws auth's `auth_human_check_failed` or `auth_human_check_unavailable`.
 */
export abstract class HumanCheckChannel {
  abstract assertPassed(
    input: OrganizationHumanCheck & Readonly<{ purpose: HumanCheckPurpose }>,
  ): Promise<void>;
}
