import { moduleApi, type Named } from "@langwatch/module";
import type { Instant } from "@langwatch/time";
import { z } from "zod";

import type { CreateIngestionKeyInput } from "./api-key-rest.schemas.ts";
import type {
  DocsSessionAvailability,
  DocsSessionKeyMinted,
  DocsSessionRevoked,
  MintDocsSessionKeyInput,
  RevokeDocsSessionKeysInput,
} from "./api-key.docs-session.ts";
import type { ApiKeyFacts, ApiKeyFactsInput } from "./api-key.facts.ts";
import type { ApiKeyListEntry, NamedApiKeyBinding } from "./api-key.list.ts";
import type { CliSessionRevocationCause } from "./api-key.revocation-cause.ts";
import type { MintAgentSandboxKeyInput, MintRunKeyInput } from "./api-key.run-key.ts";
import type {
  MintStaffAccessKeyInput,
  MintStaffProjectKeyInput,
  RevokeStaffAccessKeyInput,
  StaffAccessKeyMinted,
} from "./api-key.staff-access.ts";
import type {
  RevokeForSuspensionInput,
  RevokeLegacyProjectKeysInput,
  SuspensionKeysRevoked,
} from "./api-key.suspension.ts";
import type {
  ApiKeyTokenResolutionInput,
  OrganizationApiKeyResolution,
  OrganizationApiKeyResolutionInput,
  ResolvedApiKeyCredential,
} from "./api-key.tokens.ts";
import type {
  ApiKey,
  ApiKeyAdminKeyInput,
  ApiKeyBinding,
  ApiKeyBindingNames,
  ApiKeyCallerReadInput,
  ApiKeyDetail,
  ApiKeyIdInput,
  ApiKeyListAllInput,
  ApiKeyListEnrichment,
  ApiKeyListInput,
  ApiKeyMembershipInput,
  ApiKeyName,
  ApiKeyOrgIdInput,
  ApiKeyOrgInput,
  ApiKeyProject,
  ApiKeySelectionInput,
  ApiKeyTeam,
  ApiKeyUser,
  ApiKeyVerification,
  ApiKeyVerifyInput,
  CliKeyScopeSummary,
  CliKeySelection,
  CreateApiKeyInput,
  RevokeApiKeyInput,
  UpdateApiKeyInput,
} from "./api-key.ts";
import type {
  BraidSignatureVerdict,
  CreateSigningKeyInput,
  FindSigningKeysInput,
  IssuedSigningKey,
  ProjectSigning,
  RevokeSigningKeyInput,
  RotateSigningKeyInput,
  SigningKey,
  VerifyBraidSignatureInput,
} from "./signing-key.ts";

const apiKeyVisibleProjectsInputSchemaDefinition = z
  .object({
    apiKeyId: z.string().min(1),
    organizationId: z.string().min(1),
  })
  .strict();
export interface ApiKeyVisibleProjectsInputSchema extends Named<
  typeof apiKeyVisibleProjectsInputSchemaDefinition
> {}
export const apiKeyVisibleProjectsInputSchema: ApiKeyVisibleProjectsInputSchema =
  apiKeyVisibleProjectsInputSchemaDefinition;
export type ApiKeyVisibleProjectsInput = z.infer<typeof apiKeyVisibleProjectsInputSchema>;

const apiKeyVisibleProjectsSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }).strict(),
  z.object({ kind: z.literal("some"), ids: z.array(z.string().min(1)) }).strict(),
]);
export interface ApiKeyVisibleProjectsSchema extends Named<
  typeof apiKeyVisibleProjectsSchemaDefinition
> {}
export const apiKeyVisibleProjectsSchema: ApiKeyVisibleProjectsSchema =
  apiKeyVisibleProjectsSchemaDefinition;
export type ApiKeyVisibleProjects = z.infer<typeof apiKeyVisibleProjectsSchema>;

/** The member a management call acts as, and the operator acting as them, if any. */
export type ApiKeyManagementCaller = Readonly<{ id: string; impersonatorId?: string | undefined }>;
/**
 * The credential an organization door resolved: the key itself, and the member
 * it acts as — null for a service key, which acts as nobody.
 */
export type ApiKeyCredentialCheck = Readonly<{
  apiKeyId: string;
  userId: string | null;
  organizationId: string;
}>;
export type CreateApiKeyManagementInput = Readonly<{
  organizationId: string;
  name: string;
  description?: string | undefined;
  expiresAt?: CreateApiKeyInput["expiresAt"];
  permissionMode: string;
  keyType: "personal" | "service";
  assignedToUserId?: string | undefined;
  permissions?: CreateApiKeyInput["permissions"];
  bindings: CreateApiKeyInput["bindings"];
}>;
export type UpdateApiKeyManagementInput = Readonly<{
  organizationId: string;
  apiKeyId: string;
  name?: string | undefined;
  description?: string | null | undefined;
  permissionMode?: UpdateApiKeyInput["permissionMode"];
  permissions?: UpdateApiKeyInput["permissions"];
  bindings?: UpdateApiKeyInput["bindings"];
}>;

/**
 * What revoking one CLI session's login key retired: the key itself, and the
 * ingest keys minted under it.
 */
export type CliSessionKeyRevocation = Readonly<{
  loginKeyRevoked: boolean;
  ingestKeysRevoked: number;
}>;

/** A key for `createHeld`: the create input, named by what holds it, always with an expiry. */
export type CreateHeldApiKeyInput = {
  holdKey: string;
  /** The life a held key must still have to be handed out, as `mintRunKey` reads it. */
  minRemainingMs?: number;
  key: CreateApiKeyInput & { expiresAt: NonNullable<CreateApiKeyInput["expiresAt"]> };
};

/** `ApiKeyApi.revokeSystemManagedKey`: a platform-minted key, named with its organization. */
const revokeSystemManagedKeyInputSchemaDefinition = z
  .object({ apiKeyId: z.string().min(1), organizationId: z.string().min(1) })
  .strict();
export interface RevokeSystemManagedKeyInputSchema extends Named<
  typeof revokeSystemManagedKeyInputSchemaDefinition
> {}
export const revokeSystemManagedKeyInputSchema: RevokeSystemManagedKeyInputSchema =
  revokeSystemManagedKeyInputSchemaDefinition;
export type RevokeSystemManagedKeyInput = z.infer<typeof revokeSystemManagedKeyInputSchema>;

export interface ApiKeyApi {
  create(input: CreateApiKeyInput): Promise<{ token: string; apiKey: ApiKey }>;
  /**
   * `create` for a caller that is retried: the key is written once per `holdKey`, and a retry
   * grants that same key again. Throws a retryable `AuthzGrantNotConfirmedError` (with
   * `retryAfterMs`) until its grants land. `created` marks the call that activated the key.
   */
  createHeld(
    input: CreateHeldApiKeyInput,
  ): Promise<{ token: string; apiKeyId: string; created: boolean }>;
  /** Drops a held key's entry, so the next `createHeld` mints; call it when the key is revoked. */
  releaseHeld(input: { organizationId: string; holdKey: string }): Promise<void>;
  update(input: UpdateApiKeyInput): Promise<ApiKey>;
  /** `update`, answering somebody else's key as not found so the id confirms nothing. */
  updateAsCaller(input: UpdateApiKeyInput): Promise<ApiKey>;
  /** Authentication is an attempted lookup: invalid credentials return null. */
  findVerifiedToken(input: ApiKeyVerifyInput): Promise<ApiKeyVerification | null>;
  /** Resolves either a current API key or the deprecated project credential. */
  findResolvedToken(input: ApiKeyTokenResolutionInput): Promise<ResolvedApiKeyCredential | null>;
  /**
   * A key for one run's calls back into LangWatch, reused per (user, project, permissions) while
   * it has `minRemainingMs` (default 5 minutes) left. With a user, refuses with
   * `ApiKeyPermissionDeniedError` on the first permission they lack, cached key or not.
   */
  mintRunKey(input: MintRunKeyInput): Promise<string>;
  /**
   * The key every code agent run of a project puts in its sandbox: the agent cache alone, for
   * twelve hours, shared for eight. Nobody's in a shared project, the owner's in a personal one.
   */
  mintAgentSandboxKey(input: MintAgentSandboxKeyInput): Promise<string>;
  /**
   * A docs session key (ADR-185): the member in one project, read-only or with all they hold, for
   * the 5 to 60 minutes chosen, never past their browser session or the session ceiling. Refuses
   * an impersonator, an unregistered docs origin and an organization that turned this off.
   */
  mintDocsSessionKey(input: MintDocsSessionKeyInput): Promise<DocsSessionKeyMinted>;
  /** Whether the project's organization lets the docs playground connect (the consent page). */
  getDocsSessionAvailability(input: { projectId: string }): Promise<DocsSessionAvailability>;
  /**
   * Revokes the one docs key named, or every docs key the named browser sessions minted.
   * Idempotent, and silent about any key that is not a live docs session key.
   */
  revokeDocsSessionKeys(input: RevokeDocsSessionKeysInput): Promise<DocsSessionRevoked>;
  /**
   * An approved staff agent's key (ADR-202): ownerless, system-managed, restricted to the staff
   * bags at organization scope, expiring within the hour. Refuses any other permission.
   */
  mintStaffAccessKey(input: MintStaffAccessKeyInput): Promise<StaffAccessKeyMinted>;
  /**
   * A temporary project key an approved staff agent runs an experiment with (ADR-202): ownerless,
   * restricted to the staff project bag in one project of the organization, expiring within the
   * hour. Refuses a project outside the organization.
   */
  mintStaffProjectKey(input: MintStaffProjectKeyInput): Promise<StaffAccessKeyMinted>;
  /** Revokes a staff access key and forgets its cached answer. Idempotent; silent on other keys. */
  revokeStaffAccessKey(input: RevokeStaffAccessKeyInput): Promise<void>;
  /**
   * Revokes a key the platform minted for itself (a Langy session key) and releases its grants.
   * Answers false for a key already revoked, unknown or not system-managed.
   */
  revokeSystemManagedKey(input: RevokeSystemManagedKeyInput): Promise<boolean>;
  /**
   * Suspension (ADR-209): revokes the person's live keys in every organization and every live
   * key of the organizations named, cause `suspended`, forgetting each cached answer. Idempotent.
   */
  revokeForSuspension(input: RevokeForSuspensionInput): Promise<SuspensionKeysRevoked>;
  /**
   * Retires the legacy key of each of these projects and forgets its held answer, so it is
   * refused at once (ADR-209). Answers how many it retired; a rerun answers 0.
   */
  revokeLegacyProjectKeys(input: RevokeLegacyProjectKeysInput): Promise<SuspensionKeysRevoked>;
  /** Resolves organization-only credentials while keeping refusal classes apart. */
  resolveOrganizationToken(
    input: OrganizationApiKeyResolutionInput,
  ): Promise<OrganizationApiKeyResolution>;
  resolveVisibleProjects(input: ApiKeyVisibleProjectsInput): Promise<ApiKeyVisibleProjects>;
  markUsed(input: ApiKeyIdInput): void;
  list(input: ApiKeyListInput): Promise<ApiKey[]>;
  listAll(input: ApiKeyListAllInput): Promise<ApiKey[]>;
  /**
   * Every key of the organization, system, revoked and staff keys included, as ids, kinds, reach
   * and times only (ADR-202 ops functions). Live keys first, capped at `API_KEY_FACTS_LIMIT`.
   */
  findKeyFactsForOrganization(input: ApiKeyFactsInput): Promise<ApiKeyFacts[]>;
  /**
   * The keys a credential may list: a member's own, or every key in the
   * organization for a service key that holds `organization:manage`.
   */
  listForCaller(input: ApiKeyCredentialCheck): Promise<ApiKey[]>;
  revoke(input: RevokeApiKeyInput): Promise<ApiKey>;
  ensureCallerIsOrgMember(input: ApiKeyMembershipInput): Promise<void>;
  assertSelectionWithinCeiling(input: ApiKeySelectionInput): Promise<void>;
  isOrgAdmin(input: ApiKeyMembershipInput): Promise<boolean>;
  /**
   * Whether the credential a request arrived with holds `organization:manage`
   * here. Asked of the KEY and the member it acts as together, so a narrowed
   * key cannot borrow the reach of whoever created it.
   */
  credentialCanManageOrganization(input: ApiKeyCredentialCheck): Promise<boolean>;
  isOrgAdminApiKey(input: ApiKeyAdminKeyInput): Promise<boolean>;
  findById(input: ApiKeyIdInput): Promise<ApiKey | null>;
  getByIdForCaller(input: ApiKeyCallerReadInput): Promise<ApiKeyDetail>;
  findNameByIdInOrg(input: ApiKeyOrgIdInput): Promise<ApiKeyName | null>;
  getUserBindings(input: ApiKeyMembershipInput): Promise<ApiKeyBinding[]>;
  getOrgProjects(input: ApiKeyOrgInput): Promise<ApiKeyProject[]>;
  getOrgTeams(input: ApiKeyOrgInput): Promise<ApiKeyTeam[]>;
  getOrgMembers(input: ApiKeyOrgInput): Promise<ApiKeyUser[]>;
  findIngestionKey(input: {
    organizationId: string;
    projectId: string;
    sourceType: string;
  }): Promise<ApiKey | null>;
  listIngestionKeysForProject(input: {
    organizationId: string;
    projectId: string;
  }): Promise<ApiKey[]>;
  /** The member's own live ingest keys in one organization, newest first. */
  findIngestionKeysForUser(input: { organizationId: string; userId: string }): Promise<ApiKey[]>;
  /** One key by the lookup id embedded in its token, revoked or live. */
  findByLookupId(input: { lookupId: string }): Promise<ApiKey | null>;
  validateCliSelection(input: {
    userId: string;
    organizationId: string;
    selection: CliKeySelection;
  }): Promise<CliKeySelection>;
  findDefaultCliSelection(input: {
    userId: string;
    organizationId: string;
  }): Promise<CliKeySelection | null>;
  mintCliLoginKey(input: {
    userId: string;
    organizationId: string;
    deviceLabel: string;
    selection: CliKeySelection;
    /**
     * When the device session began, and the organization's session policy,
     * so the minted key's expiry tracks the session (see
     * `loginKeyExpiresAt`). Omitted, the key mints with no expiry.
     */
    sessionStartedAtMs?: number;
    maxSessionDurationDays?: number;
    refreshWindowMs?: number;
    /**
     * The person's live grants cap the key on every request instead of at mint, so a
     * whole-organization login key follows their access as it changes (ADR-212).
     */
    followsOwner?: boolean;
  }): Promise<{ token: string; apiKeyId: string; scope: CliKeyScopeSummary }>;
  revokeCliLoginKeysForDevice(input: {
    userId: string;
    organizationId: string;
    deviceLabel: string;
    exceptApiKeyId?: string;
    createdBefore?: Instant;
  }): Promise<void>;
  /**
   * Retires a CLI session's login key and the keys under it: main's `revokeSessionKey`, counted.
   * `cause` defaults to `user` (a person revoking it); auth's refused refresh passes `expired` or
   * `offboarded`.
   */
  revokeCliSessionKey(input: {
    apiKeyId: string;
    userId: string;
    organizationId: string;
    cause?: CliSessionRevocationCause;
  }): Promise<CliSessionKeyRevocation>;
  /**
   * Main's `applySessionCeiling`: one organization's live login keys brought
   * forward to a new max session duration, then the elapsed ones reaped with
   * their ingest keys. Answers how many sessions were reaped.
   */
  applySessionCeiling(input: {
    organizationId: string;
    maxSessionDurationDays: number;
  }): Promise<number>;
  revokeCliLoginKeyForLogout(input: {
    apiKeyId: string;
    userId: string;
    organizationId: string;
  }): Promise<void>;
  /**
   * Moves a live login key's expiry with its session, on a successful
   * refresh, so a session nothing keeps refreshing is still retired by the
   * hourly sweep rather than sliding forward forever.
   */
  extendCliLoginKeyExpiry(input: {
    apiKeyId: string;
    userId: string;
    organizationId: string;
    sessionStartedAtMs: number;
    maxSessionDurationDays: number;
    refreshWindowMs: number;
  }): Promise<void>;
  enrichBindingsWithNames(input: {
    bindings: ApiKeyBinding[];
    organizationId?: string;
  }): Promise<ApiKeyBindingNames>;
  enrichApiKeyList(input: { apiKeys: ApiKey[] }): Promise<ApiKeyListEnrichment>;

  /** The caller's own bindings in one organization, each with its scope named. */
  listCallerBindings(
    input: { organizationId: string },
    by: ApiKeyManagementCaller,
  ): Promise<NamedApiKeyBinding[]>;
  /**
   * What a restricted key bound to every one of these scopes may carry: what the owner (else
   * the caller) holds at each, by the mint's own resolver, so group grants count. Only an
   * organization admin may ask about another owner.
   */
  listGrantablePermissions(
    input: {
      organizationId: string;
      scopes: { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[];
      ownerUserId?: string;
    },
    by: ApiKeyManagementCaller,
  ): Promise<string[]>;
  /**
   * One key id resolved to a display name. Answers null identically for an id
   * that does not exist and one in another organization, so it cannot enumerate.
   */
  findKeyName(
    input: { organizationId: string; apiKeyId: string },
    by: ApiKeyManagementCaller,
  ): Promise<ApiKeyName | null>;
  /** The organization's keys for an admin, the caller's own for everyone else. */
  listKeys(
    input: { organizationId: string },
    by: ApiKeyManagementCaller,
  ): Promise<ApiKeyListEntry[]>;
  /** Mints a key and answers its plaintext token once, here and nowhere else. */
  createKey(
    input: CreateApiKeyManagementInput,
    by: ApiKeyManagementCaller,
  ): Promise<{ token: string; apiKey: ApiKey; assignedToUserId: string | null }>;
  /** A person's own ingestion key on their session's project; refuses a non-person, then shape. */
  createIngestionKey(input: CreateIngestionKeyInput): Promise<{ token: string; apiKey: ApiKey }>;
  updateKey(input: UpdateApiKeyManagementInput, by: ApiKeyManagementCaller): Promise<ApiKey>;
  revokeKey(
    input: { organizationId: string; apiKeyId: string },
    by: ApiKeyManagementCaller,
  ): Promise<void>;
  /**
   * Swaps a key's secret for a new one, keeping its id, settings and grants, and answers the new
   * token once. The old secret is refused at once: there is no grace period.
   */
  rotateKey(
    input: { organizationId: string; apiKeyId: string },
    by: ApiKeyManagementCaller,
  ): Promise<{ token: string; apiKey: ApiKey }>;
  listOrganizationProjects(
    input: { organizationId: string },
    by: ApiKeyManagementCaller,
  ): Promise<ApiKeyProject[]>;
  listOrganizationTeams(
    input: { organizationId: string },
    by: ApiKeyManagementCaller,
  ): Promise<ApiKeyTeam[]>;
  listOrganizationMembers(
    input: { organizationId: string },
    by: ApiKeyManagementCaller,
  ): Promise<ApiKeyUser[]>;
  /** ADR-201 §4: a project's braid signing keys with their last 24 hours; never a secret. */
  findSigningKeys(input: FindSigningKeysInput): Promise<SigningKey[]>;
  /** Whether a project signs its calls, for the braid dialog of whoever braids into it. */
  findProjectSigning(input: FindSigningKeysInput): Promise<ProjectSigning>;
  /** Issues a signing key; the answer is the only place its secret is ever returned. */
  createSigningKey(input: CreateSigningKeyInput): Promise<IssuedSigningKey>;
  /** Issues a replacement; the old key keeps verifying for `SIGNING_KEY_ROTATION_OVERLAP_MS`. */
  rotateSigningKey(input: RotateSigningKeyInput): Promise<IssuedSigningKey>;
  /** Ends a key at once, bounded by the lookup cache (`SIGNING_KEY_LOOKUP_CACHE_MS`). */
  revokeSigningKey(input: RevokeSigningKeyInput): Promise<SigningKey>;
  /** Span admission's check of one `langwatch.signature`; the secret never leaves this module. */
  verifyBraidSignature(input: VerifyBraidSignatureInput): Promise<BraidSignatureVerdict>;
}

export const ApiKeyApi = moduleApi<ApiKeyApi>()("api-key");
