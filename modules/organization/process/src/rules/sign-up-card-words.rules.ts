/** A sign-up card's verdicts and the words its lines and chips use for them (ADR-228). */
import type { signUpCardDoorSchema, SignUpCardRefusal } from "@langwatch/organization-contract";
import { z } from "zod";

export const verdictSchema = z.enum([
  "allowed",
  "held",
  "held_red",
  "refused",
  "would_be_refused",
  "accepted",
  "switched_off",
]);
export type CardVerdict = z.infer<typeof verdictSchema>;

export const REFUSAL_WORDS: Readonly<Record<SignUpCardRefusal, string>> = {
  disposable_email: "Trash email",
  banned_domain: "Banned domain",
  invite_only: "Invite only",
  domain_not_allowed: "Domain not allowed",
  caller_rate_limited: "Too many from one network",
  all_callers_rate_limited: "Hourly ceiling reached",
  address_rate_limited: "Too many links to one address",
  challenge_failed: "Failed the human check",
};

export const DOOR_WORDS: Readonly<Record<z.infer<typeof signUpCardDoorSchema>, string>> = {
  email: "Email",
  google: "Google",
  github: "GitHub",
  sso: "SSO",
  social: "Social",
  passkey: "Passkey",
  existing: "Old account",
};

export const VERDICT_WORDS: Readonly<Record<CardVerdict, string>> = {
  allowed: "Allowed",
  held: "Held",
  held_red: "Held",
  refused: "Refused",
  would_be_refused: "Would be refused",
  accepted: "Accepted",
  switched_off: "Switched off",
};
