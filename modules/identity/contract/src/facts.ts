import { ledgerActorSchema } from "@langwatch/authorization";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  type IdentifierLifecycleState,
  type IdentifierProvider,
  identifierArrivalStateSchema,
  identifierProviderSchema,
  verificationMethodSchema,
} from "./vocabulary.ts";

/** Identity pipeline framework identity: one aggregate per user, where userId serves as both
 * aggregateId and tenantId for single-tenant erasure and support lookups. See ADR-101.
 */
export const IDENTITY_PIPELINE_NAME = "identity" as const;
export const USER_IDENTITY_AGGREGATE_TYPE = "user_identity" as const;

/**
 * Identity facts (ADR-101, D01): event payloads with IDs, enums, hashes.
 * Secrets excluded; value/hash nullable for erasure (R11).
 */

export const IDENTIFIER_ATTACHED_EVENT_TYPE = "lw.identity.identifier_attached" as const;
export const IDENTIFIER_VERIFIED_EVENT_TYPE = "lw.identity.identifier_verified" as const;
export const IDENTIFIER_DEAD_ENDED_EVENT_TYPE = "lw.identity.identifier_dead_ended" as const;
export const PRIMARY_CHANGED_EVENT_TYPE = "lw.identity.primary_changed" as const;
export const IDENTIFIER_DETACHED_EVENT_TYPE = "lw.identity.identifier_detached" as const;
export const USER_ERASED_EVENT_TYPE = "lw.identity.user_erased" as const;
export const LINK_PROPOSED_EVENT_TYPE = "lw.identity.link_proposed" as const;
export const LINK_CONFIRMED_EVENT_TYPE = "lw.identity.link_confirmed" as const;
export const LINK_REJECTED_EVENT_TYPE = "lw.identity.link_rejected" as const;

export const IDENTITY_EVENT_TYPES = [
  IDENTIFIER_ATTACHED_EVENT_TYPE,
  IDENTIFIER_VERIFIED_EVENT_TYPE,
  IDENTIFIER_DEAD_ENDED_EVENT_TYPE,
  PRIMARY_CHANGED_EVENT_TYPE,
  IDENTIFIER_DETACHED_EVENT_TYPE,
  USER_ERASED_EVENT_TYPE,
  LINK_PROPOSED_EVENT_TYPE,
  LINK_CONFIRMED_EVENT_TYPE,
  LINK_REJECTED_EVENT_TYPE,
] as const;
export type IdentityEventType = (typeof IDENTITY_EVENT_TYPES)[number];

export const IDENTITY_EVENT_VERSION_LATEST = "2026-08-20" as const;

/**
 * Single sign-on admitted the person to an organization (ADR-228, ADR-179): ids only, so the
 * address stays out of the log; organization puts the "Joined" line on their sign-up card. Not a
 * history fact: the fold and the panel skip it. The tenant is the person, as on every fact here.
 */
export const SSO_JOINED_EVENT_TYPE = "lw.identity.sso_joined" as const;
export const SSO_JOINED_EVENT_VERSION = "2026-12-09" as const;
export const RECORD_SSO_JOINED_COMMAND_TYPE = "lw.identity.record_sso_joined" as const;

const ssoJoinedEventDataSchemaDefinition = z.object({
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  organizationId: z.string().min(1),
  occurredAt: z.number().int().nonnegative(),
});
export interface SsoJoinedEventDataSchema extends Named<
  typeof ssoJoinedEventDataSchemaDefinition
> {}
export const ssoJoinedEventDataSchema: SsoJoinedEventDataSchema =
  ssoJoinedEventDataSchemaDefinition;
export type SsoJoinedEventData = z.infer<typeof ssoJoinedEventDataSchema>;

const identifierAttachedPayloadSchemaDefinition = z.object({
  /** Deterministic (identity-server's `deriveIdentifierId`) — backfill and
   *  live emission of the same fact converge on the same projection row. */
  identifierId: z.string().min(1),
  userId: z.string().min(1),
  /** The better-auth protocol row this identifier mirrors, when one
   *  exists (an email alias attached for routing has none). */
  accountId: z.string().min(1).nullable(),
  provider: identifierProviderSchema,
  /** better-auth's OWN provider id, verbatim. `provider` is folded vocabulary
   *  (auth0/enterprise IdPs collapse into `oidc`) so it cannot answer a
   *  callback needing the exact id. Null when no protocol row backs this. */
  providerId: z.string().min(1).nullable(),
  /**
   * Subject issuer (IdP). Paired with accountId to uniquely identify user within that issuer.
   * Null if no protocol row backs the identifier.
   */
  issuer: z.string().min(1).nullable(),
  /** The provider's own subject for this user - `sub` for OIDC, the
   *  mailbox for `email`. It is what an IdP callback arrives holding, so
   *  the projection has to carry it to answer "who is this?" without the
   *  legacy Account row (ADR-116). Part of the identifier's derived id
   *  since D01, but only stated on the fact from ADR-116 on. */
  providerAccountId: z.string().nullable(),
  /** Normalized identifier value (the email for `email` and OAuth
   *  providers, the provider subject otherwise). Wiped by erasure. */
  value: z.string().nullable(),
  /** HMAC-SHA256(userHashKey, normalized value); unlinkable noise once
   *  erasure shreds the key. Null when the user's hash key was not yet
   *  minted. Wiped by erasure. */
  identifierHash: z.string().nullable(),
  /** Org-level fact; survives erasure. */
  domain: z.string().nullable(),
  /** FK-shaped → sso_connections from D04 on. */
  connectionId: z.string().nullable(),
  state: identifierArrivalStateSchema,
  actor: ledgerActorSchema,
});
export interface IdentifierAttachedPayloadSchema extends Named<
  typeof identifierAttachedPayloadSchemaDefinition
> {}
export const identifierAttachedPayloadSchema: IdentifierAttachedPayloadSchema =
  identifierAttachedPayloadSchemaDefinition;

const identifierVerifiedPayloadSchemaDefinition = z.object({
  identifierId: z.string().min(1),
  /** The consumed Verification record — the ceremony's proof trail
   *  (magic-link only; OAuth/SAML ceremonies verify by arriving). */
  verificationId: z.string().min(1).nullable(),
  method: verificationMethodSchema,
  actor: ledgerActorSchema,
});
export interface IdentifierVerifiedPayloadSchema extends Named<
  typeof identifierVerifiedPayloadSchemaDefinition
> {}
export const identifierVerifiedPayloadSchema: IdentifierVerifiedPayloadSchema =
  identifierVerifiedPayloadSchemaDefinition;

const identifierDeadEndedPayloadSchemaDefinition = z.object({
  identifierId: z.string().min(1),
  reason: z.enum(["verification_failed", "uniqueness_race_lost"]),
  actor: ledgerActorSchema,
});
export interface IdentifierDeadEndedPayloadSchema extends Named<
  typeof identifierDeadEndedPayloadSchemaDefinition
> {}
export const identifierDeadEndedPayloadSchema: IdentifierDeadEndedPayloadSchema =
  identifierDeadEndedPayloadSchemaDefinition;

const primaryChangedPayloadSchemaDefinition = z.object({
  /** The identifier taking PRIMARY. */
  identifierId: z.string().min(1),
  /** The identifier it demotes back to VERIFIED; null on first primary. */
  previousIdentifierId: z.string().min(1).nullable(),
  actor: ledgerActorSchema,
});
export interface PrimaryChangedPayloadSchema extends Named<
  typeof primaryChangedPayloadSchemaDefinition
> {}
export const primaryChangedPayloadSchema: PrimaryChangedPayloadSchema =
  primaryChangedPayloadSchemaDefinition;

const identifierDetachedPayloadSchemaDefinition = z.object({
  identifierId: z.string().min(1),
  actor: ledgerActorSchema,
});
export interface IdentifierDetachedPayloadSchema extends Named<
  typeof identifierDetachedPayloadSchemaDefinition
> {}
export const identifierDetachedPayloadSchema: IdentifierDetachedPayloadSchema =
  identifierDetachedPayloadSchemaDefinition;

const userErasedPayloadSchemaDefinition = z.object({
  userId: z.string().min(1),
  erasedIdentifierIds: z.array(z.string().min(1)),
  actor: ledgerActorSchema,
});
export interface UserErasedPayloadSchema extends Named<typeof userErasedPayloadSchemaDefinition> {}
export const userErasedPayloadSchema: UserErasedPayloadSchema = userErasedPayloadSchemaDefinition;

/**
 * Why a callback's link was not made automatically (ADR-117 §3). Each value is
 * a refusal a human has to resolve, and the org-admin surface renders it.
 */
export const linkProposalReasonSchema = z.enum([
  /** The matched row holds the address with no verification evidence at all —
   *  the "unverified orphan cannot be hijacked" invariant, kept. */
  "unverified_orphan",
  /** More than one user holds the asserted address. */
  "ambiguous_candidates",
  /** The matched user holds identifiers on domains the organization cannot
   *  vouch for, so the connection may not claim the whole row. */
  "unvouched_identifiers",
]);
export type LinkProposalReason = z.infer<typeof linkProposalReasonSchema>;

/**
 * A callback matched somebody, but not unambiguously enough to link without a
 * human (ADR-117 §3). A fact, not a row, so it shares history, erasure and
 * replay with everything else we know about an identity.
 */
const linkProposedPayloadSchemaDefinition = z.object({
  proposalId: z.string().min(1),
  /** The user the callback would have been linked to. */
  userId: z.string().min(1),
  /** The connection whose callback proposed it; null until D04 gives the
   *  legacy env provider a connection of its own. */
  connectionId: z.string().nullable(),
  provider: identifierProviderSchema,
  /** The IdP's own subject — an opaque identifier, never a secret. */
  providerAccountId: z.string().min(1),
  /** Normalized asserted value; wiped by erasure, like every other value. */
  value: z.string().nullable(),
  /** Org-level fact; survives erasure. */
  domain: z.string().nullable(),
  reason: linkProposalReasonSchema,
  actor: ledgerActorSchema,
});
export interface LinkProposedPayloadSchema extends Named<
  typeof linkProposedPayloadSchemaDefinition
> {}
export const linkProposedPayloadSchema: LinkProposedPayloadSchema =
  linkProposedPayloadSchemaDefinition;

/** A human decided a proposal (ADR-117 §3). Names only the proposal; the address
 *  stays on the proposal fact, which erasure wipes. */
const linkConfirmedPayloadSchemaDefinition = z.object({
  proposalId: z.string().min(1),
  userId: z.string().min(1),
  actor: ledgerActorSchema,
});
export interface LinkConfirmedPayloadSchema extends Named<
  typeof linkConfirmedPayloadSchemaDefinition
> {}
export const linkConfirmedPayloadSchema: LinkConfirmedPayloadSchema =
  linkConfirmedPayloadSchemaDefinition;

const linkRejectedPayloadSchemaDefinition = z.object({
  proposalId: z.string().min(1),
  userId: z.string().min(1),
  actor: ledgerActorSchema,
});
export interface LinkRejectedPayloadSchema extends Named<
  typeof linkRejectedPayloadSchemaDefinition
> {}
export const linkRejectedPayloadSchema: LinkRejectedPayloadSchema =
  linkRejectedPayloadSchemaDefinition;

/**
 * A fact as a command decides it: the type and the payload. The framework
 * envelope and `occurredAt` are stamped by whoever appends, from the command
 * that produced it.
 */
const identifierFactInputSchemaDefinition = z.discriminatedUnion("type", [
  z.object({
    type: z.literal(IDENTIFIER_ATTACHED_EVENT_TYPE),
    data: identifierAttachedPayloadSchema,
  }),
  z.object({
    type: z.literal(IDENTIFIER_VERIFIED_EVENT_TYPE),
    data: identifierVerifiedPayloadSchema,
  }),
  z.object({
    type: z.literal(IDENTIFIER_DEAD_ENDED_EVENT_TYPE),
    data: identifierDeadEndedPayloadSchema,
  }),
  z.object({
    type: z.literal(PRIMARY_CHANGED_EVENT_TYPE),
    data: primaryChangedPayloadSchema,
  }),
  z.object({
    type: z.literal(IDENTIFIER_DETACHED_EVENT_TYPE),
    data: identifierDetachedPayloadSchema,
  }),
  z.object({
    type: z.literal(USER_ERASED_EVENT_TYPE),
    data: userErasedPayloadSchema,
  }),
  z.object({
    type: z.literal(LINK_PROPOSED_EVENT_TYPE),
    data: linkProposedPayloadSchema,
  }),
  z.object({
    type: z.literal(LINK_CONFIRMED_EVENT_TYPE),
    data: linkConfirmedPayloadSchema,
  }),
  z.object({
    type: z.literal(LINK_REJECTED_EVENT_TYPE),
    data: linkRejectedPayloadSchema,
  }),
]);
export interface IdentifierFactInputSchema extends Named<
  typeof identifierFactInputSchemaDefinition
> {}
export const identifierFactInputSchema: IdentifierFactInputSchema =
  identifierFactInputSchemaDefinition;
export type IdentityFactInput = z.infer<typeof identifierFactInputSchema>;

/** A fact with its business time — what the reducer folds. Every framework
 *  identity event is structurally one of these. */
export type IdentityFact = IdentityFactInput & { occurredAt: number };

export type IdentityFactOf<T extends IdentityEventType> = Extract<IdentityFact, { type: T }>;

/** The same narrowing on a fact a command has decided but nobody has stamped
 *  yet — what a guard returns when it states exactly one kind of fact. */
export type IdentityFactInputOf<T extends IdentityEventType> = Extract<
  IdentityFactInput,
  { type: T }
>;

/** One identifier as the projection knows it — one row of `Identifier`. */
export interface IdentifierFact {
  identifierId: string;
  userId: string;
  provider: IdentifierProvider;
  /** Normalized value; null once erased. */
  value: string | null;
  /** Org-level fact; survives erasure. */
  domain: string | null;
  /** `hmac:`-prefixed; null once erased or when no key existed at attach. */
  identifierHash: string | null;
  accountId: string | null;
  /** better-auth's own provider id (ADR-116), verbatim and unfolded - what
   *  the projected `Account` row is keyed by. Null when no protocol row
   *  backs the identifier. */
  providerId: string | null;
  /** Who asserted the subject — the account key's other half (see the
   *  attached payload). Null exactly when `providerId` is. */
  issuer: string | null;
  /** The provider's own subject (ADR-116) - the IdP callback's lookup key. */
  providerAccountId: string | null;
  connectionId: string | null;
  state: IdentifierLifecycleState;
  verifiedAtMs: number | null;
  attachedAtMs: number;
  detachedAtMs: number | null;
}

/** A user's identifier heads: the reducer's state, the projection's rows. */
export interface IdentityHeads {
  userId: string;
  identifiers: Record<string, IdentifierFact>;
}

export function emptyIdentityHeads({ userId }: { userId: string }): IdentityHeads {
  return { userId, identifiers: {} };
}

// ---- commands ------------------------------------------------------------

/**
 * Command inputs (ADR-101, D01): idempotent via caller-minted commandId.
 * IDs deterministic (backfill) or random (ceremony). PII transient.
 */

export const ATTACH_IDENTIFIER_COMMAND_TYPE = "lw.identity.attach_identifier" as const;
export const VERIFY_IDENTIFIER_COMMAND_TYPE = "lw.identity.verify_identifier" as const;
export const MARK_PRIMARY_COMMAND_TYPE = "lw.identity.mark_primary" as const;
export const DETACH_IDENTIFIER_COMMAND_TYPE = "lw.identity.detach_identifier" as const;
export const ERASE_USER_COMMAND_TYPE = "lw.identity.erase_user" as const;
export const PROPOSE_LINK_COMMAND_TYPE = "lw.identity.propose_link" as const;
export const CONFIRM_LINK_COMMAND_TYPE = "lw.identity.confirm_link" as const;
export const REJECT_LINK_COMMAND_TYPE = "lw.identity.reject_link" as const;

export const IDENTITY_COMMAND_TYPES = [
  ATTACH_IDENTIFIER_COMMAND_TYPE,
  VERIFY_IDENTIFIER_COMMAND_TYPE,
  MARK_PRIMARY_COMMAND_TYPE,
  DETACH_IDENTIFIER_COMMAND_TYPE,
  ERASE_USER_COMMAND_TYPE,
  PROPOSE_LINK_COMMAND_TYPE,
  CONFIRM_LINK_COMMAND_TYPE,
  REJECT_LINK_COMMAND_TYPE,
] as const;
export type IdentityCommandType = (typeof IDENTITY_COMMAND_TYPES)[number];

const commandIdentitySchema = z.object({
  /** The user IS the tenant of their own identity history (ADR-029 §4);
   *  the framework builds the command envelope's tenantId from this field. */
  tenantId: z.string().min(1),
  userId: z.string().min(1),
  commandId: z.string().min(1),
});

/**
 * User-tenanted commands: tenantId must equal userId (one history per user).
 * Fact's tenantId from envelope, aggregateId from userId; mismatches refused at wire boundary.
 */
export function userTenantedCommandSchema<Shape extends z.ZodRawShape>(
  shape: Shape,
): z.ZodType<
  z.output<z.ZodObject<z.core.util.Writeable<typeof commandIdentitySchema.shape & Shape>>>
> {
  return z.object({ ...commandIdentitySchema.shape, ...shape }).refine(
    (data) => {
      // zod 4 widens the spread object's output under a generic shape to a union that
      // no longer names the base's own keys, so the fields this reads are named
      // here rather than inferred. They come from `commandIdentitySchema`, never
      // from `shape`, so they are always present whatever a caller extends with.
      const { tenantId, userId } = data as z.infer<typeof commandIdentitySchema>;
      return tenantId === userId;
    },
    {
      message: "tenantId must equal userId: one identity history per user",
      path: ["tenantId"],
    },
  );
}

const attachIdentifierCommandDataSchemaDefinition = userTenantedCommandSchema({
  /** The better-auth protocol row, when one exists. */
  accountId: z.string().min(1).nullable(),
  provider: identifierProviderSchema,
  /** better-auth's own provider id, verbatim — see the fact payload. */
  providerId: z.string().min(1).nullable(),
  /** The account key's other half, as better-auth decided it — see the
   *  fact payload. Null exactly when `providerId` is. */
  issuer: z.string().min(1).nullable(),
  /** The provider's own account id (OAuth `providerAccountId`) — part of
   *  the identifier's deterministic identity when present, and from
   *  ADR-116 stated on the fact so the projection can answer an IdP
   *  callback without the legacy Account row. */
  providerAccountId: z.string().min(1).nullable(),
  /** RAW value as the ceremony delivered it — normalized by the guard,
   *  never stored in a fact un-normalized. */
  value: z.string().min(1),
  /** Business time of the fact; a backfilled identifier carries the legacy
   *  row's createdAt. Becomes the fact's `occurredAt` and the timestamp
   *  bits of the deterministic identifier id. */
  occurredAtMs: z.number().int().nonnegative(),
  ceremony: z.object({
    flow: z.string().min(1),
    requestId: z.string().min(1).optional(),
  }),
  actor: ledgerActorSchema,
});
export interface AttachIdentifierCommandDataSchema extends Named<
  typeof attachIdentifierCommandDataSchemaDefinition
> {}
export const attachIdentifierCommandDataSchema: AttachIdentifierCommandDataSchema =
  attachIdentifierCommandDataSchemaDefinition;
export type AttachIdentifierCommandData = z.infer<typeof attachIdentifierCommandDataSchema>;

const verifyIdentifierCommandDataSchemaDefinition = userTenantedCommandSchema({
  identifierId: z.string().min(1),
  /** The consumed Verification record (magic-link ceremonies). */
  verificationId: z.string().min(1).nullable(),
  method: verificationMethodSchema,
  occurredAtMs: z.number().int().nonnegative(),
  actor: ledgerActorSchema,
});
export interface VerifyIdentifierCommandDataSchema extends Named<
  typeof verifyIdentifierCommandDataSchemaDefinition
> {}
export const verifyIdentifierCommandDataSchema: VerifyIdentifierCommandDataSchema =
  verifyIdentifierCommandDataSchemaDefinition;
export type VerifyIdentifierCommandData = z.infer<typeof verifyIdentifierCommandDataSchema>;

const markPrimaryCommandDataSchemaDefinition = userTenantedCommandSchema({
  identifierId: z.string().min(1),
  occurredAtMs: z.number().int().nonnegative(),
  actor: ledgerActorSchema,
});
export interface MarkPrimaryCommandDataSchema extends Named<
  typeof markPrimaryCommandDataSchemaDefinition
> {}
export const markPrimaryCommandDataSchema: MarkPrimaryCommandDataSchema =
  markPrimaryCommandDataSchemaDefinition;
export type MarkPrimaryCommandData = z.infer<typeof markPrimaryCommandDataSchema>;

const detachIdentifierCommandDataSchemaDefinition = userTenantedCommandSchema({
  identifierId: z.string().min(1),
  occurredAtMs: z.number().int().nonnegative(),
  actor: ledgerActorSchema,
});
export interface DetachIdentifierCommandDataSchema extends Named<
  typeof detachIdentifierCommandDataSchemaDefinition
> {}
export const detachIdentifierCommandDataSchema: DetachIdentifierCommandDataSchema =
  detachIdentifierCommandDataSchemaDefinition;
export type DetachIdentifierCommandData = z.infer<typeof detachIdentifierCommandDataSchema>;

const eraseUserCommandDataSchemaDefinition = userTenantedCommandSchema({
  occurredAtMs: z.number().int().nonnegative(),
  actor: ledgerActorSchema,
});
export interface EraseUserCommandDataSchema extends Named<
  typeof eraseUserCommandDataSchemaDefinition
> {}
export const eraseUserCommandDataSchema: EraseUserCommandDataSchema =
  eraseUserCommandDataSchemaDefinition;
export type EraseUserCommandData = z.infer<typeof eraseUserCommandDataSchema>;

const proposeLinkCommandDataSchemaDefinition = userTenantedCommandSchema({
  proposalId: z.string().min(1),
  connectionId: z.string().min(1).nullable(),
  provider: identifierProviderSchema,
  providerAccountId: z.string().min(1),
  /** RAW value as the callback asserted it — normalized by the guard. */
  value: z.string().min(1),
  reason: linkProposalReasonSchema,
  occurredAtMs: z.number().int().nonnegative(),
  actor: ledgerActorSchema,
});
export interface ProposeLinkCommandDataSchema extends Named<
  typeof proposeLinkCommandDataSchemaDefinition
> {}
export const proposeLinkCommandDataSchema: ProposeLinkCommandDataSchema =
  proposeLinkCommandDataSchemaDefinition;
export type ProposeLinkCommandData = z.infer<typeof proposeLinkCommandDataSchema>;

/** Deciding a proposal names only the proposal and who decided; the assertion is already a fact. */
const linkDecisionShape = {
  proposalId: z.string().min(1),
  occurredAtMs: z.number().int().nonnegative(),
  actor: ledgerActorSchema,
};

const confirmLinkCommandDataSchemaDefinition = userTenantedCommandSchema(linkDecisionShape);
export interface ConfirmLinkCommandDataSchema extends Named<
  typeof confirmLinkCommandDataSchemaDefinition
> {}
export const confirmLinkCommandDataSchema: ConfirmLinkCommandDataSchema =
  confirmLinkCommandDataSchemaDefinition;
export type ConfirmLinkCommandData = z.infer<typeof confirmLinkCommandDataSchema>;

const rejectLinkCommandDataSchemaDefinition = userTenantedCommandSchema(linkDecisionShape);
export interface RejectLinkCommandDataSchema extends Named<
  typeof rejectLinkCommandDataSchemaDefinition
> {}
export const rejectLinkCommandDataSchema: RejectLinkCommandDataSchema =
  rejectLinkCommandDataSchemaDefinition;
export type RejectLinkCommandData = z.infer<typeof rejectLinkCommandDataSchema>;

/** One identity command, typed on its verb — what the ledger stages. */
export type IdentityCommand =
  | { type: typeof ATTACH_IDENTIFIER_COMMAND_TYPE; data: AttachIdentifierCommandData }
  | { type: typeof VERIFY_IDENTIFIER_COMMAND_TYPE; data: VerifyIdentifierCommandData }
  | { type: typeof MARK_PRIMARY_COMMAND_TYPE; data: MarkPrimaryCommandData }
  | { type: typeof DETACH_IDENTIFIER_COMMAND_TYPE; data: DetachIdentifierCommandData }
  | { type: typeof ERASE_USER_COMMAND_TYPE; data: EraseUserCommandData }
  | { type: typeof PROPOSE_LINK_COMMAND_TYPE; data: ProposeLinkCommandData }
  | { type: typeof CONFIRM_LINK_COMMAND_TYPE; data: ConfirmLinkCommandData }
  | { type: typeof REJECT_LINK_COMMAND_TYPE; data: RejectLinkCommandData };
