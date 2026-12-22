# @langwatch/api-key-process

The server half of [api-key](../README.md). API keys: creating and updating them, resolving a presented token to its caller, and minting the short-lived keys runs and agent sandboxes use.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("api-key").withRepositories(apiKeyRepositories).withChannels(apiKeyChannels).withApi(ApiKeyModule).withTransports(apiKeyRest, apiKeyProjectsRest, apiKeyOrganizationsRest, apiKeyDocsSessionRest, apiKeyTrpcTransport, signingKeyTrpcTransport).provideMiddlewareContext(…).withEventing(apiKeyEventing).withEventing(docsPlaygroundRevocationEventing)`, `src/api-key.module.ts:28`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`ApiKeyApi`)

Peers call these through the token, declared at `../contract/src/api-key.api.ts:157`; nothing else in this package is public.

#### `create`

```typescript
create(input: CreateApiKeyInput): Promise<{ token: string; apiKey: ApiKey }>;
```

#### `createHeld`

`create` for a caller that is retried: the key is written once per `holdKey`, and a retry grants that same key again. Throws a retryable `AuthzGrantNotConfirmedError` (with `retryAfterMs`) until its grants land. `created` marks the call that activated the key.

```typescript
createHeld(input: CreateHeldApiKeyInput): Promise<{ token: string; apiKeyId: string; created: boolean }>;
```

#### `releaseHeld`

Drops a held key's entry, so the next `createHeld` mints; call it when the key is revoked.

```typescript
releaseHeld(input: { organizationId: string; holdKey: string }): Promise<void>;
```

#### `update`

```typescript
update(input: UpdateApiKeyInput): Promise<ApiKey>;
```

#### `updateAsCaller`

`update`, answering somebody else's key as not found so the id confirms nothing.

```typescript
updateAsCaller(input: UpdateApiKeyInput): Promise<ApiKey>;
```

#### `findVerifiedToken`

Authentication is an attempted lookup: invalid credentials return null.

```typescript
findVerifiedToken(input: ApiKeyVerifyInput): Promise<ApiKeyVerification | null>;
```

#### `findResolvedToken`

Resolves either a current API key or the deprecated project credential.

```typescript
findResolvedToken(input: ApiKeyTokenResolutionInput): Promise<ResolvedApiKeyCredential | null>;
```

#### `mintRunKey`

A key for one run's calls back into LangWatch, reused per (user, project, permissions) while it has `minRemainingMs` (default 5 minutes) left. With a user, refuses with `ApiKeyPermissionDeniedError` on the first permission they lack, cached key or not.

```typescript
mintRunKey(input: MintRunKeyInput): Promise<string>;
```

#### `mintAgentSandboxKey`

The key every code agent run of a project puts in its sandbox: the agent cache alone, for twelve hours, shared for eight. Nobody's in a shared project, the owner's in a personal one.

```typescript
mintAgentSandboxKey(input: MintAgentSandboxKeyInput): Promise<string>;
```

#### `mintDocsSessionKey`

A docs session key (ADR-185): the member in one project, read-only or with all they hold, for the 5 to 60 minutes chosen, never past their browser session or the session ceiling. Refuses an impersonator, an unregistered docs origin and an organization that turned this off.

```typescript
mintDocsSessionKey(input: MintDocsSessionKeyInput): Promise<DocsSessionKeyMinted>;
```

#### `getDocsSessionAvailability`

Whether the project's organization lets the docs playground connect (the consent page).

```typescript
getDocsSessionAvailability(input: { projectId: string }): Promise<DocsSessionAvailability>;
```

#### `revokeDocsSessionKeys`

Revokes the one docs key named, or every docs key the named browser sessions minted. Idempotent, and silent about any key that is not a live docs session key.

```typescript
revokeDocsSessionKeys(input: RevokeDocsSessionKeysInput): Promise<DocsSessionRevoked>;
```

#### `mintStaffAccessKey`

An approved staff agent's key (ADR-202): ownerless, system-managed, restricted to the staff bags at organization scope, expiring within the hour. Refuses any other permission.

```typescript
mintStaffAccessKey(input: MintStaffAccessKeyInput): Promise<StaffAccessKeyMinted>;
```

#### `mintStaffProjectKey`

A temporary project key an approved staff agent runs an experiment with (ADR-202): ownerless, restricted to the staff project bag in one project of the organization, expiring within the hour. Refuses a project outside the organization.

```typescript
mintStaffProjectKey(input: MintStaffProjectKeyInput): Promise<StaffAccessKeyMinted>;
```

#### `revokeStaffAccessKey`

Revokes a staff access key and forgets its cached answer. Idempotent; silent on other keys.

```typescript
revokeStaffAccessKey(input: RevokeStaffAccessKeyInput): Promise<void>;
```

#### `revokeSystemManagedKey`

Revokes a key the platform minted for itself (a Langy session key) and releases its grants. Answers false for a key already revoked, unknown or not system-managed.

```typescript
revokeSystemManagedKey(input: RevokeSystemManagedKeyInput): Promise<boolean>;
```

#### `revokeForSuspension`

Suspension (ADR-209): revokes the person's live keys in every organization and every live key of the organizations named, cause `suspended`, forgetting each cached answer. Idempotent.

```typescript
revokeForSuspension(input: RevokeForSuspensionInput): Promise<SuspensionKeysRevoked>;
```

#### `revokeLegacyProjectKeys`

Retires the legacy key of each of these projects and forgets its held answer, so it is refused at once (ADR-209). Answers how many it retired; a rerun answers 0.

```typescript
revokeLegacyProjectKeys(input: RevokeLegacyProjectKeysInput): Promise<SuspensionKeysRevoked>;
```

#### `resolveOrganizationToken`

Resolves organization-only credentials while keeping refusal classes apart.

```typescript
resolveOrganizationToken(input: OrganizationApiKeyResolutionInput): Promise<OrganizationApiKeyResolution>;
```

#### `resolveVisibleProjects`

```typescript
resolveVisibleProjects(input: ApiKeyVisibleProjectsInput): Promise<ApiKeyVisibleProjects>;
```

#### `markUsed`

```typescript
markUsed(input: ApiKeyIdInput): void;
```

#### `list`

```typescript
list(input: ApiKeyListInput): Promise<ApiKey[]>;
```

#### `listAll`

```typescript
listAll(input: ApiKeyListAllInput): Promise<ApiKey[]>;
```

#### `findKeyFactsForOrganization`

Every key of the organization, system, revoked and staff keys included, as ids, kinds, reach and times only (ADR-202 ops functions). Live keys first, capped at `API_KEY_FACTS_LIMIT`.

```typescript
findKeyFactsForOrganization(input: ApiKeyFactsInput): Promise<ApiKeyFacts[]>;
```

#### `listForCaller`

The keys a credential may list: a member's own, or every key in the organization for a service key that holds `organization:manage`.

```typescript
listForCaller(input: ApiKeyCredentialCheck): Promise<ApiKey[]>;
```

#### `revoke`

```typescript
revoke(input: RevokeApiKeyInput): Promise<ApiKey>;
```

#### `ensureCallerIsOrgMember`

```typescript
ensureCallerIsOrgMember(input: ApiKeyMembershipInput): Promise<void>;
```

#### `assertSelectionWithinCeiling`

```typescript
assertSelectionWithinCeiling(input: ApiKeySelectionInput): Promise<void>;
```

#### `isOrgAdmin`

```typescript
isOrgAdmin(input: ApiKeyMembershipInput): Promise<boolean>;
```

#### `credentialCanManageOrganization`

Whether the credential a request arrived with holds `organization:manage` here. Asked of the KEY and the member it acts as together, so a narrowed key cannot borrow the reach of whoever created it.

```typescript
credentialCanManageOrganization(input: ApiKeyCredentialCheck): Promise<boolean>;
```

#### `isOrgAdminApiKey`

```typescript
isOrgAdminApiKey(input: ApiKeyAdminKeyInput): Promise<boolean>;
```

#### `findById`

```typescript
findById(input: ApiKeyIdInput): Promise<ApiKey | null>;
```

#### `getByIdForCaller`

```typescript
getByIdForCaller(input: ApiKeyCallerReadInput): Promise<ApiKeyDetail>;
```

#### `findNameByIdInOrg`

```typescript
findNameByIdInOrg(input: ApiKeyOrgIdInput): Promise<ApiKeyName | null>;
```

#### `getUserBindings`

```typescript
getUserBindings(input: ApiKeyMembershipInput): Promise<ApiKeyBinding[]>;
```

#### `getOrgProjects`

```typescript
getOrgProjects(input: ApiKeyOrgInput): Promise<ApiKeyProject[]>;
```

#### `getOrgTeams`

```typescript
getOrgTeams(input: ApiKeyOrgInput): Promise<ApiKeyTeam[]>;
```

#### `getOrgMembers`

```typescript
getOrgMembers(input: ApiKeyOrgInput): Promise<ApiKeyUser[]>;
```

#### `findIngestionKey`

```typescript
findIngestionKey(input: { organizationId: string; projectId: string; sourceType: string; }): Promise<ApiKey | null>;
```

#### `listIngestionKeysForProject`

```typescript
listIngestionKeysForProject(input: { organizationId: string; projectId: string; }): Promise<ApiKey[]>;
```

#### `findIngestionKeysForUser`

The member's own live ingest keys in one organization, newest first.

```typescript
findIngestionKeysForUser(input: { organizationId: string; userId: string }): Promise<ApiKey[]>;
```

#### `findByLookupId`

One key by the lookup id embedded in its token, revoked or live.

```typescript
findByLookupId(input: { lookupId: string }): Promise<ApiKey | null>;
```

#### `validateCliSelection`

```typescript
validateCliSelection(input: { userId: string; organizationId: string; selection: CliKeySelection; }): Promise<CliKeySelection>;
```

#### `findDefaultCliSelection`

```typescript
findDefaultCliSelection(input: { userId: string; organizationId: string; }): Promise<CliKeySelection | null>;
```

#### `mintCliLoginKey`

```typescript
mintCliLoginKey(input: { userId: string; organizationId: string; deviceLabel: string; selection: CliKeySelection; /** * When the device session began, and the organization's session policy, * so the minted key's expiry tracks the session (see * `loginKeyExpiresAt`). Omitted, the key mints with no expiry. */ sessionStartedAtMs?: number; maxSessionDurationDays?: number; refreshWindowMs?: number; /** * The person's live grants cap the key on every request instead of at mint, so a * whole-organization login key follows their access as it changes (ADR-212). */ followsOwner?: boolean; }): Promise<{ token: string; apiKeyId: string; scope: CliKeyScopeSummary }>;
```

#### `revokeCliLoginKeysForDevice`

```typescript
revokeCliLoginKeysForDevice(input: { userId: string; organizationId: string; deviceLabel: string; exceptApiKeyId?: string; createdBefore?: Instant; }): Promise<void>;
```

#### `revokeCliSessionKey`

Retires a CLI session's login key and the keys under it: main's `revokeSessionKey`, counted. `cause` defaults to `user` (a person revoking it); auth's refused refresh passes `expired` or `offboarded`.

```typescript
revokeCliSessionKey(input: { apiKeyId: string; userId: string; organizationId: string; cause?: CliSessionRevocationCause; }): Promise<CliSessionKeyRevocation>;
```

#### `applySessionCeiling`

Main's `applySessionCeiling`: one organization's live login keys brought forward to a new max session duration, then the elapsed ones reaped with their ingest keys. Answers how many sessions were reaped.

```typescript
applySessionCeiling(input: { organizationId: string; maxSessionDurationDays: number; }): Promise<number>;
```

#### `revokeCliLoginKeyForLogout`

```typescript
revokeCliLoginKeyForLogout(input: { apiKeyId: string; userId: string; organizationId: string; }): Promise<void>;
```

#### `extendCliLoginKeyExpiry`

Moves a live login key's expiry with its session, on a successful refresh, so a session nothing keeps refreshing is still retired by the hourly sweep rather than sliding forward forever.

```typescript
extendCliLoginKeyExpiry(input: { apiKeyId: string; userId: string; organizationId: string; sessionStartedAtMs: number; maxSessionDurationDays: number; refreshWindowMs: number; }): Promise<void>;
```

#### `enrichBindingsWithNames`

```typescript
enrichBindingsWithNames(input: { bindings: ApiKeyBinding[]; organizationId?: string; }): Promise<ApiKeyBindingNames>;
```

#### `enrichApiKeyList`

```typescript
enrichApiKeyList(input: { apiKeys: ApiKey[] }): Promise<ApiKeyListEnrichment>;
```

#### `listCallerBindings`

The caller's own bindings in one organization, each with its scope named.

```typescript
listCallerBindings(input: { organizationId: string }, by: ApiKeyManagementCaller): Promise<NamedApiKeyBinding[]>;
```

#### `listGrantablePermissions`

What a restricted key bound to every one of these scopes may carry: what the owner (else the caller) holds at each, by the mint's own resolver, so group grants count. Only an organization admin may ask about another owner.

```typescript
listGrantablePermissions(input: { organizationId: string; scopes: { scopeType: "ORGANIZATION" | "TEAM" | "PROJECT"; scopeId: string }[]; ownerUserId?: string; }, by: ApiKeyManagementCaller): Promise<string[]>;
```

#### `findKeyName`

One key id resolved to a display name. Answers null identically for an id that does not exist and one in another organization, so it cannot enumerate.

```typescript
findKeyName(input: { organizationId: string; apiKeyId: string }, by: ApiKeyManagementCaller): Promise<ApiKeyName | null>;
```

#### `listKeys`

The organization's keys for an admin, the caller's own for everyone else.

```typescript
listKeys(input: { organizationId: string }, by: ApiKeyManagementCaller): Promise<ApiKeyListEntry[]>;
```

#### `createKey`

Mints a key and answers its plaintext token once, here and nowhere else.

```typescript
createKey(input: CreateApiKeyManagementInput, by: ApiKeyManagementCaller): Promise<{ token: string; apiKey: ApiKey; assignedToUserId: string | null }>;
```

#### `createIngestionKey`

A person's own ingestion key on their session's project; refuses a non-person, then shape.

```typescript
createIngestionKey(input: CreateIngestionKeyInput): Promise<{ token: string; apiKey: ApiKey }>;
```

#### `updateKey`

```typescript
updateKey(input: UpdateApiKeyManagementInput, by: ApiKeyManagementCaller): Promise<ApiKey>;
```

#### `revokeKey`

```typescript
revokeKey(input: { organizationId: string; apiKeyId: string }, by: ApiKeyManagementCaller): Promise<void>;
```

#### `rotateKey`

Swaps a key's secret for a new one, keeping its id, settings and grants, and answers the new token once. The old secret is refused at once: there is no grace period.

```typescript
rotateKey(input: { organizationId: string; apiKeyId: string }, by: ApiKeyManagementCaller): Promise<{ token: string; apiKey: ApiKey }>;
```

#### `listOrganizationProjects`

```typescript
listOrganizationProjects(input: { organizationId: string }, by: ApiKeyManagementCaller): Promise<ApiKeyProject[]>;
```

#### `listOrganizationTeams`

```typescript
listOrganizationTeams(input: { organizationId: string }, by: ApiKeyManagementCaller): Promise<ApiKeyTeam[]>;
```

#### `listOrganizationMembers`

```typescript
listOrganizationMembers(input: { organizationId: string }, by: ApiKeyManagementCaller): Promise<ApiKeyUser[]>;
```

#### `findSigningKeys`

ADR-201 §4: a project's braid signing keys with their last 24 hours; never a secret.

```typescript
findSigningKeys(input: FindSigningKeysInput): Promise<SigningKey[]>;
```

#### `findProjectSigning`

Whether a project signs its calls, for the braid dialog of whoever braids into it.

```typescript
findProjectSigning(input: FindSigningKeysInput): Promise<ProjectSigning>;
```

#### `createSigningKey`

Issues a signing key; the answer is the only place its secret is ever returned.

```typescript
createSigningKey(input: CreateSigningKeyInput): Promise<IssuedSigningKey>;
```

#### `rotateSigningKey`

Issues a replacement; the old key keeps verifying for `SIGNING_KEY_ROTATION_OVERLAP_MS`.

```typescript
rotateSigningKey(input: RotateSigningKeyInput): Promise<IssuedSigningKey>;
```

#### `revokeSigningKey`

Ends a key at once, bounded by the lookup cache (`SIGNING_KEY_LOOKUP_CACHE_MS`).

```typescript
revokeSigningKey(input: RevokeSigningKeyInput): Promise<SigningKey>;
```

#### `verifyBraidSignature`

Span admission's check of one `langwatch.signature`; the secret never leaves this module.

```typescript
verifyBraidSignature(input: VerifyBraidSignatureInput): Promise<BraidSignatureVerdict>;
```

## REST transport

### `apiKeyDocsSessionRest`

|             |                                                  |
| ----------- | ------------------------------------------------ |
| Declared at | `src/transport/api-key-docs-session.rest.ts:23`  |
| Base URL    | `/api/docs-session`, twin `/api/v1/docs-session` |
| Addressing  | dated                                            |
| Credential  | project                                          |
| Versions    | `2026-08-07`                                     |

#### `DELETE /` · `revokeDocsSession`

Disconnect a docs session

Authenticated: The presenting key is the only thing this route touches, so holding it is the whole authority. Credential `project`. Declared at `src/transport/api-key-docs-session.rest.ts:27`.

Answers at `/api/docs-session`, `/api/v1/docs-session`; also, undocumented, `/api/docs-session/2026-08-07`, `/api/v1/docs-session/2026-08-07`, `/api/docs-session/latest`, `/api/v1/docs-session/latest`.

```typescript
// Response: docsSessionRevokedSchema, ../contract/src/api-key.docs-session.ts:186
interface Response {
  revoked: true;
}
```

### `apiKeyOrganizationsRest`

|             |                                                    |
| ----------- | -------------------------------------------------- |
| Declared at | `src/transport/api-key-organizations.rest.ts:29`   |
| Base URL    | `/api/organizations`, twin `/api/v1/organizations` |
| Addressing  | dated                                              |
| Credential  | instance_admin                                     |
| Versions    | `2026-08-07`                                       |

#### `POST /` · `provisionOrganization`

Provision a new organization with its first team and a bootstrap admin service key, self-hosted instance administrators only.

Authenticated: Holding the instance administrator bearer key is the only authority this door checks; there is no tenant to ask a permission of. Declared at `src/transport/api-key-organizations.rest.ts:34`.

Answers at `/api/organizations`, `/api/v1/organizations`; also, undocumented, `/api/organizations/2026-08-07`, `/api/v1/organizations/2026-08-07`, `/api/organizations/latest`, `/api/v1/organizations/latest`.

```typescript
// Body: organizationsProvisioningRestCreateSchema, ../contract/src/api-key-rest.schemas.ts:180
interface Body {
  name: string;
  slug?: string;
  adminApiKeyName?: string;
}
type Response = z.infer<typeof organizationsProvisioningRestCreatedSchema>; // ../contract/src/api-key-rest.schemas.ts:199
```

### `apiKeyProjectsRest`

|             |                                             |
| ----------- | ------------------------------------------- |
| Declared at | `src/transport/api-key-projects.rest.ts:86` |
| Base URL    | none: each route's path is its address      |
| Addressing  | literal                                     |
| Credential  | organization                                |

#### `GET /api/projects` · `listProjects`

List projects

Authenticated: the listing answers exactly the projects the presented credential already reaches, resolved per key, so authentication is the whole gate and a narrower key is filtered rather than refused. Declared at `src/transport/api-key-projects.rest.ts:92`.

Answers at `/api/projects`, `/api/v1/projects`.

```typescript
// Query: projectRestPaginationQuerySchema, ../contract/src/api-key-rest.schemas.ts:137
interface Query {
  page?: number;
  limit?: number;
}
type Response = z.infer<typeof projectRestPageSchema>; // ../contract/src/api-key.rest.ts:103
```

#### `POST /api/projects` · `createProject`

Create a project

Permission `project:create`. Declared at `src/transport/api-key-projects.rest.ts:119`.

Answers at `/api/projects`, `/api/v1/projects`.

```typescript
// Body: projectRestCreateSchema, ../contract/src/api-key-rest.schemas.ts:162
interface Body {
  name: string;
  teamId?: string;
  newTeamName?: string;
  language: string;
  framework: string;
}
// Response: projectRestCreatedSchema, ../contract/src/api-key.rest.ts:117
interface Response {
  id: string;
  name: string;
  slug: string;
  language: string;
  framework: string;
  teamId: string;
  createdAt: unknown;
  updatedAt: unknown;
  serviceApiKey: string;
  serviceApiKeyId: string;
}
```

### `apiKeyRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/api-key.rest.ts:270`      |
| Base URL    | `/api/api-keys`, twin `/api/v1/api-keys` |
| Addressing  | dated                                    |
| Credential  | organization                             |
| Versions    | `2026-08-07`                             |

#### `GET /` · `listApiKeys`

List API keys

Permission `organization:view`. Declared at `src/transport/api-key.rest.ts:279`.

Answers at `/api/api-keys`, `/api/v1/api-keys`; also, undocumented, `/api/api-keys/2026-08-07`, `/api/v1/api-keys/2026-08-07`, `/api/api-keys/latest`, `/api/v1/api-keys/latest`.

```typescript
type Response = z.infer<typeof apiKeyRestListSchema>; // ../contract/src/api-key.rest.ts:46
```

#### `POST /` · `createApiKey`

Create an API key

Permission `organization:manage`. Declared at `src/transport/api-key.rest.ts:315`.

Answers at `/api/api-keys`, `/api/v1/api-keys`; also, undocumented, `/api/api-keys/2026-08-07`, `/api/v1/api-keys/2026-08-07`, `/api/api-keys/latest`, `/api/v1/api-keys/latest`.

```typescript
type Body = z.infer<typeof apiKeyRestCreateSchema>; // ../contract/src/api-key-rest.schemas.ts:92
// Response: apiKeyRestMintedSchema, ../contract/src/api-key.rest.ts:71
interface Response {
  token: string;
  apiKey: {
    id: string;
    name: string;
    createdAt: unknown;
  };
}
```

#### `GET /:id` · `getApiKey`

Get an API key

Permission `organization:view`. Declared at `src/transport/api-key.rest.ts:385`.

Answers at `/api/api-keys/:id`, `/api/v1/api-keys/:id`; also, undocumented, `/api/api-keys/2026-08-07/:id`, `/api/v1/api-keys/2026-08-07/:id`, `/api/api-keys/latest/:id`, `/api/v1/api-keys/latest/:id`.

```typescript
// Params: apiKeyRestParamsSchema, ../contract/src/api-key-rest.schemas.ts:43
interface Params {
  id: string;
}
type Response = z.infer<typeof apiKeyRestDetailSchema>; // ../contract/src/api-key.rest.ts:58
```

#### `PATCH /:id` · `updateApiKey`

Update an API key

Permission `organization:manage`. Declared at `src/transport/api-key.rest.ts:420`.

Answers at `/api/api-keys/:id`, `/api/v1/api-keys/:id`; also, undocumented, `/api/api-keys/2026-08-07/:id`, `/api/v1/api-keys/2026-08-07/:id`, `/api/api-keys/latest/:id`, `/api/v1/api-keys/latest/:id`.

```typescript
type Params = z.infer<typeof apiKeyRestParamsSchema>; // ../contract/src/api-key-rest.schemas.ts:43
// Body: apiKeyRestUpdateSchema, ../contract/src/api-key-rest.schemas.ts:126
interface Body {
  name?: string;
  description?: string | null;
  permissionMode?: "all" | "readonly" | "restricted";
  permissions?: string[];
  bindings?: {
    role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
}
type Response = z.infer<typeof apiKeyRestDetailSchema>; // ../contract/src/api-key.rest.ts:58
```

#### `DELETE /:id` · `revokeApiKey`

Revoke an API key

Permission `organization:manage`. Declared at `src/transport/api-key.rest.ts:478`.

Answers at `/api/api-keys/:id`, `/api/v1/api-keys/:id`; also, undocumented, `/api/api-keys/2026-08-07/:id`, `/api/v1/api-keys/2026-08-07/:id`, `/api/api-keys/latest/:id`, `/api/v1/api-keys/latest/:id`.

```typescript
type Params = z.infer<typeof apiKeyRestParamsSchema>; // ../contract/src/api-key-rest.schemas.ts:43
// Response: apiKeyRestRevokedSchema, ../contract/src/api-key.rest.ts:76
interface Response {
  success: boolean;
}
```

#### `POST /ingestion` · `createIngestionApiKey`

Create an ingestion API key

Permission `traces:create`. Credential `project`. Declared at `src/transport/api-key.rest.ts:516`.

Answers at `/api/api-keys/ingestion`, `/api/v1/api-keys/ingestion`; also, undocumented, `/api/api-keys/2026-08-07/ingestion`, `/api/v1/api-keys/2026-08-07/ingestion`, `/api/api-keys/latest/ingestion`, `/api/v1/api-keys/latest/ingestion`.

```typescript
type Body = z.infer<typeof apiKeyRestCreateSchema>; // ../contract/src/api-key-rest.schemas.ts:92
type Response = z.infer<typeof apiKeyRestMintedSchema>; // ../contract/src/api-key.rest.ts:71
```

#### `POST /full-access` · `createFullAccessApiKey`

Create a full-access API key

Permission `project:manage`. Credential `project`. Declared at `src/transport/api-key.rest.ts:561`.

Answers at `/api/api-keys/full-access`, `/api/v1/api-keys/full-access`; also, undocumented, `/api/api-keys/2026-08-07/full-access`, `/api/v1/api-keys/2026-08-07/full-access`, `/api/api-keys/latest/full-access`, `/api/v1/api-keys/latest/full-access`.

```typescript
type Body = z.infer<typeof apiKeyRestCreateSchema>; // ../contract/src/api-key-rest.schemas.ts:92
type Response = z.infer<typeof apiKeyRestMintedSchema>; // ../contract/src/api-key.rest.ts:71
```

## tRPC transport

### `apiKey`

Contract `../contract/src/api-key.trpc.ts:42`, router `src/transport/api-key.trpc.ts:32`.

| Procedure                        | Kind     | Gate                                                                                                                                                | Input                                          | Output                          |
| -------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------- |
| `apiKey.myBindings`              | query    | No permission: personal API keys are the caller's own; the application proves organization membership and ownership itself                          | `apiKeyTrpcOrganizationScopeSchema`            | inline                          |
| `apiKey.grantablePermissions`    | query    | No permission: personal API keys are the caller's own; the application proves organization membership and ownership itself                          | `apiKeyTrpcGrantableInputSchema`               | inline                          |
| `apiKey.nameById`                | query    | No permission: personal API keys are the caller's own; the application proves organization membership and ownership itself                          | `apiKeyTrpcNameByIdInputSchema`                | inline                          |
| `apiKey.list`                    | query    | No permission: personal API keys are the caller's own; the application proves organization membership and ownership itself                          | `apiKeyTrpcOrganizationScopeSchema`            | inline                          |
| `apiKey.create`                  | mutation | No permission: personal API keys are the caller's own; the application proves organization membership and ownership itself                          | `apiKeyTrpcCreateInputSchema`                  | `apiKeyMintedSchema`            |
| `apiKey.update`                  | mutation | No permission: personal API keys are the caller's own; the application proves organization membership and ownership itself                          | `apiKeyTrpcUpdateInputSchema`                  | `apiKeyUpdatedSchema`           |
| `apiKey.revoke`                  | mutation | No permission: personal API keys are the caller's own; the application proves organization membership and ownership itself                          | `apiKeyTrpcRevokeInputSchema`                  | `apiKeyRevokedSchema`           |
| `apiKey.rotate`                  | mutation | No permission: personal API keys are the caller's own; the application proves organization membership and ownership itself                          | `apiKeyTrpcRotateInputSchema`                  | `apiKeyMintedSchema`            |
| `apiKey.orgProjects`             | query    | No permission: any member assigning a key needs the organization's projects, teams and members; the application refuses a non-member before reading | `apiKeyTrpcOrganizationScopeSchema`            | inline                          |
| `apiKey.orgTeams`                | query    | No permission: any member assigning a key needs the organization's projects, teams and members; the application refuses a non-member before reading | `apiKeyTrpcOrganizationScopeSchema`            | inline                          |
| `apiKey.orgMembers`              | query    | No permission: any member assigning a key needs the organization's projects, teams and members; the application refuses a non-member before reading | `apiKeyTrpcOrganizationScopeSchema`            | inline                          |
| `apiKey.mintDocsSessionKey`      | mutation | Permission `project:view`                                                                                                                           | `apiKeyTrpcMintDocsSessionKeyInputSchema`      | `docsSessionKeyMintedSchema`    |
| `apiKey.docsSessionAvailability` | query    | Permission `project:view`                                                                                                                           | `apiKeyTrpcDocsSessionAvailabilityInputSchema` | `docsSessionAvailabilitySchema` |

```typescript
// apiKey.myBindings
// Input: apiKeyTrpcOrganizationScopeSchema, ../contract/src/api-key-trpc.schemas.ts:34
interface Input {
  organizationId: string;
}
// Output: inline, ../contract/src/api-key.trpc.ts:45
type Output = {
  scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
  scopeId: string;
  role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
  customRoleId: string | null;
  id: string;
  scopeName: string | null;
  customRoleName: string | null;
}[];

// apiKey.grantablePermissions
// Input: apiKeyTrpcGrantableInputSchema, ../contract/src/api-key-trpc.schemas.ts:50
interface Input {
  organizationId: string;
  scopes: {
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
  ownerUserId?: string;
}
// Output: inline, ../contract/src/api-key.trpc.ts:50
type Output = string[];

// apiKey.nameById
// Input: apiKeyTrpcNameByIdInputSchema, ../contract/src/api-key-trpc.schemas.ts:60
interface Input {
  organizationId: string;
  apiKeyId: string;
}
// Output: inline, ../contract/src/api-key.trpc.ts:54
type Output = {
  name: string;
  revoked: boolean;
} | null;

// apiKey.list
type Input = z.infer<typeof apiKeyTrpcOrganizationScopeSchema>; // ../contract/src/api-key-trpc.schemas.ts:34
// Output: apiKeyListEntrySchema.array() (inline, ../contract/src/api-key.trpc.ts:58)

// apiKey.create
type Input = z.infer<typeof apiKeyTrpcCreateInputSchema>; // ../contract/src/api-key-trpc.schemas.ts:79
// Output: apiKeyMintedSchema, ../contract/src/api-key.responses.ts:43
interface Output {
  token: string;
  apiKey: {
    id: string;
    name: string;
    createdAt: unknown;
  };
}

// apiKey.update
type Input = z.infer<typeof apiKeyTrpcUpdateInputSchema>; // ../contract/src/api-key-trpc.schemas.ts:97
// Output: apiKeyUpdatedSchema, ../contract/src/api-key.responses.ts:54
interface Output {
  id: string;
  name: string;
  permissionMode: string;
}

// apiKey.revoke
// Input: apiKeyTrpcRevokeInputSchema, ../contract/src/api-key-trpc.schemas.ts:107
interface Input {
  organizationId: string;
  apiKeyId: string;
}
// Output: apiKeyRevokedSchema, ../contract/src/api-key.responses.ts:59
interface Output {
  success: boolean;
}

// apiKey.rotate
// Input: apiKeyTrpcRotateInputSchema, ../contract/src/api-key-trpc.schemas.ts:117
interface Input {
  organizationId: string;
  apiKeyId: string;
}
type Output = z.infer<typeof apiKeyMintedSchema>; // ../contract/src/api-key.responses.ts:43

// apiKey.orgProjects
type Input = z.infer<typeof apiKeyTrpcOrganizationScopeSchema>; // ../contract/src/api-key-trpc.schemas.ts:34
// Output: inline, ../contract/src/api-key.trpc.ts:79
type Output = {
  id: string;
  name: string;
  teamId: string;
}[];

// apiKey.orgTeams
type Input = z.infer<typeof apiKeyTrpcOrganizationScopeSchema>; // ../contract/src/api-key-trpc.schemas.ts:34
// Output: inline, ../contract/src/api-key.trpc.ts:83
type Output = {
  id: string;
  name: string;
}[];

// apiKey.orgMembers
type Input = z.infer<typeof apiKeyTrpcOrganizationScopeSchema>; // ../contract/src/api-key-trpc.schemas.ts:34
// Output: inline, ../contract/src/api-key.trpc.ts:87
type Output = {
  id: string;
  name: string | null;
  email: string | null;
}[];

// apiKey.mintDocsSessionKey
// Input: apiKeyTrpcMintDocsSessionKeyInputSchema, ../contract/src/api-key.docs-session.ts:55
interface Input {
  projectId: string;
  docsOrigin: string;
  access: "full" | "read";
  lifetimeMinutes: 5 | 15 | 30 | 60;
}
// Output: docsSessionKeyMintedSchema, ../contract/src/api-key.docs-session.ts:89
interface Output {
  token: string;
  expiresAt: string;
  expiresIn: number;
  project: {
    id: string;
    name: string;
  };
}

// apiKey.docsSessionAvailability
// Input: apiKeyTrpcDocsSessionAvailabilityInputSchema, ../contract/src/api-key.docs-session.ts:65
interface Input {
  projectId: string;
}
// Output: docsSessionAvailabilitySchema, ../contract/src/api-key.docs-session.ts:72
interface Output {
  enabled: boolean;
}
```

### `signingKeys`

Contract `../contract/src/signing-key.trpc.ts:16`, router `src/transport/signing-key.trpc.ts:13`.

| Procedure                    | Kind     | Gate                                                                    | Input                          | Output                   |
| ---------------------------- | -------- | ----------------------------------------------------------------------- | ------------------------------ | ------------------------ |
| `signingKeys.list`           | query    | Permission `braids:manage`                                              | `signingKeyProjectInputSchema` | inline                   |
| `signingKeys.projectSigning` | query    | Permission `traces:view`                                                | `signingKeyProjectInputSchema` | `projectSigningSchema`   |
| `signingKeys.create`         | mutation | Permission `braids:manage`; Entitlement `enterprise` (feature `BRAIDS`) | `createSigningKeyInputSchema`  | `issuedSigningKeySchema` |
| `signingKeys.rotate`         | mutation | Permission `braids:manage`; Entitlement `enterprise` (feature `BRAIDS`) | `signingKeyActionInputSchema`  | `issuedSigningKeySchema` |
| `signingKeys.revoke`         | mutation | Permission `braids:manage`                                              | `signingKeyActionInputSchema`  | `signingKeySchema`       |

```typescript
// signingKeys.list
// Input: signingKeyProjectInputSchema, ../contract/src/signing-key.ts:61
interface Input {
  projectId: string;
}
// Output: signingKeySchema.array() (inline, ../contract/src/signing-key.trpc.ts:19)

// signingKeys.projectSigning
type Input = z.infer<typeof signingKeyProjectInputSchema>; // ../contract/src/signing-key.ts:61
// Output: projectSigningSchema, ../contract/src/signing-key.ts:43
type Output = {
  keyName: string;
  lastUsedAt: unknown | null;
} | null;

// signingKeys.create
// Input: createSigningKeyInputSchema, ../contract/src/signing-key.ts:71
interface Input {
  projectId: string;
  name: string;
}
type Output = z.infer<typeof issuedSigningKeySchema>; // ../contract/src/signing-key.ts:53

// signingKeys.rotate
// Input: signingKeyActionInputSchema, ../contract/src/signing-key.ts:81
interface Input {
  projectId: string;
  keyId: string;
}
type Output = z.infer<typeof issuedSigningKeySchema>; // ../contract/src/signing-key.ts:53

// signingKeys.revoke
type Input = z.infer<typeof signingKeyActionInputSchema>; // ../contract/src/signing-key.ts:81
type Output = z.infer<typeof signingKeySchema>; // ../contract/src/signing-key.ts:35
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `agent_sandbox_maintenance` (aggregate `global`)

Declared at `src/eventing/api-key.pipeline.ts:90`.

| Kind            | Name                  | Handles                                                                                    | Declared at                            |
| --------------- | --------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------- |
| process manager | `agentSandboxKeyReap` | every 1 h (`AGENT_SANDBOX_KEY_REAP_INTERVAL_MS = 60 * 60 * 1000`); intents `reap` (outbox) | `src/eventing/api-key.pipeline.ts:99`  |
| process manager | `cliLoginKeyReap`     | every 1 h (`CLI_LOGIN_KEY_REAP_INTERVAL_MS = 60 * 60 * 1000`); intents `reap` (outbox)     | `src/eventing/api-key.pipeline.ts:109` |

### Pipeline `api_key_docs_playground_revocation` (aggregate `global`)

Declared at `src/eventing/docs-playground-revocation.pipeline.ts:37`.

| Kind            | Name                                   | Handles                                                                                               | Declared at                                              |
| --------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| peer subscriber | `apiKeyDocsPlaygroundSessionsDisabled` | `lw.organization.docs_playground_sessions_disabled` from [organization](../../organization/README.md) | `src/eventing/docs-playground-revocation.pipeline.ts:44` |

## Configuration

| Kind   | Leaf                 | Environment variable          | Declared at                            |
| ------ | -------------------- | ----------------------------- | -------------------------------------- |
| secret | `pepper`             | `API_KEY_PEPPER`              | `src/app/api-key.app.ts:218`           |
| secret | `pepperFallback`     | `CREDENTIALS_SECRET`          | `src/app/api-key.app.ts:219`           |
| secret | `pepperLastFallback` | `NEXTAUTH_SECRET`             | `src/app/api-key.app.ts:220`           |
| secret | `pepperPrevious`     | `CREDENTIALS_SECRET_PREVIOUS` | `src/app/api-key.app.ts:222`           |
| config | `docsOrigins`        | `LANGWATCH_DOCS_ORIGINS`      | `../contract/src/api-key.config.ts:23` |
| config | `isSaas`             | `IS_SAAS`                     | `../contract/src/api-key.config.ts:25` |
| config | `publicBaseUrl`      | `BASE_HOST`                   | `../contract/src/api-key.config.ts:27` |

<!-- readme:generated:end -->
