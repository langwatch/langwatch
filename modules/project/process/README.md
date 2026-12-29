# @langwatch/project-process

The server half of [project](../README.md). Projects: finding them, their summaries and paths, and the departments they are assigned to.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("project").withRepositories(projectRepositories).withApi(ProjectModule).withTransports(projectRest, projectTrpcTransport).provideMiddlewareContext(…).withEventing(projectLifecycleEventing).withMigrations(…)`, `src/project.module.ts:13`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`ProjectApi`)

Peers call these through the token, declared at `../contract/src/project.api.ts:105`; nothing else in this package is public.

#### `listPaths`

```typescript
listPaths(input: { projectIds: string[] }): Promise<ProjectPath[]>;
```

#### `findProjectsWithDepartments`

Every non-governance project with its department, less `hiddenKinds` (main `department.service.ts:126-133`; callers pass `projectKindsHiddenFrom(role)`).

```typescript
findProjectsWithDepartments(input: { organizationId: string; hiddenKinds: readonly string[]; }): Promise<{ id: string; name: string; departmentId: string | null }[]>;
```

#### `assignProjectDepartment`

Points one project at a department, or clears it; false when no such project (main `department.service.ts:334-352`).

```typescript
assignProjectDepartment(input: { organizationId: string; projectId: string; departmentId: string | null; }): Promise<boolean>;
```

#### `findOrganizationId`

```typescript
findOrganizationId(projectId: string): Promise<string | undefined>;
```

#### `findOrganizationIds`

Each of `projectIds` that exists, archived included, with its organisation.

```typescript
findOrganizationIds(input: { projectIds: readonly string[] }): Promise<ProjectOrganizationRef[]>;
```

#### `mayRunScheduledWork`

Whether scheduled work may run for the project now, asked as it fires: false while nobody in its organisation stands (ADR-209, ADR-210) and for an unknown project. Throws when unreadable.

```typescript
mayRunScheduledWork(input: { projectId: string }): Promise<boolean>;
```

#### `isPresenceEnabled`

```typescript
isPresenceEnabled(input: { projectId: string }): Promise<boolean>;
```

#### `findSummaryById`

```typescript
findSummaryById(projectId: string): Promise<{ name: string; slug: string } | null>;
```

#### `searchByQuery`

```typescript
searchByQuery(input: { query: string; organizationId?: string; limit?: number; }): Promise<SearchProjectsResult[]>;
```

#### `findById`

```typescript
findById(id: string): Promise<Project | null>;
```

#### `getOrganizationId`

```typescript
getOrganizationId(projectId: string): Promise<string>;
```

#### `isTeamMember`

Whether the user belongs to the team that owns this project; false when no such project.

```typescript
isTeamMember(input: { projectId: string; userId: string }): Promise<boolean>;
```

#### `getWithTeam`

```typescript
getWithTeam(id: string): Promise<ProjectWithTeam>;
```

#### `findWithTeam`

```typescript
findWithTeam(id: string): Promise<ProjectWithTeam | null>;
```

#### `listByOrganization`

```typescript
listByOrganization(input: { organizationId: string; page: number; limit: number; projectIds?: string[]; /** The organization's hidden governance project is left out unless this is true. */ includeGovernance?: boolean; /** Kinds left out as well, e.g. `projectKindsHiddenFrom(role)` for a non-admin caller. */ hiddenKinds?: ProjectKind[]; /** Leaves out personal workspaces of anyone but this user; absent lists them all. */ personalWorkspacesOf?: string; }): Promise<PaginatedProjects>;
```

#### `listByTeam`

```typescript
listByTeam(input: { organizationId: string; teamId: string; /** The organization's hidden governance project is left out unless this is true. */ includeGovernance?: boolean; }): Promise<Project[]>;
```

#### `listNamesByIds`

```typescript
listNamesByIds(input: ProjectNamesByIdsInput): Promise<ProjectIdentity[]>;
```

#### `listIdsByOrganization`

```typescript
listIdsByOrganization(input: ProjectIdsByOrganizationInput): Promise<string[]>;
```

#### `findLiveNonGovernanceIdsByOrganization`

Unarchived, non-governance project ids, unpaged: main's `findAllByOrganization` filter.

```typescript
findLiveNonGovernanceIdsByOrganization(input: LiveProjectIdsByOrganizationInput): Promise<string[]>;
```

#### `findLiveBySlug`

Main's CLI project-key read (auth-cli.ts:2092): a live project by slug, in one org.

```typescript
findLiveBySlug(input: Readonly<{ slug: string; organizationId: string }>): Promise<Project[]>;
```

#### `findLiveByRef`

Main's `findProjectInOrg` (auth-cli.ts:2533): a live project by id, else slug, in one org.

```typescript
findLiveByRef(input: Readonly<{ projectRef: string; organizationId: string }>): Promise<Project[]>;
```

#### `create`

```typescript
create(input: Readonly<{ organizationId: string; teamId?: string | undefined; newTeamName?: string | undefined; name: string; language: string; framework: string; /** ADR-177: `"aggregate"` reads its members through grants; organisation admins only. */ kind?: "application" | "aggregate" | undefined; /** Only read for an aggregate; defaults to `AGGREGATE_DEFAULT_RULE`. */ aggregateRule?: AggregateRule | undefined; }>, by: Readonly<{ id: string }>): Promise<Project>;
```

#### `createInOrganization`

Provisions a project for a management credential, which may be a service key acting as nobody: the actor is nullable here, unlike `create`'s.

```typescript
createInOrganization(input: Readonly<{ organizationId: string; userId: string | null; teamId?: string | undefined; newTeamName?: string | undefined; name: string; language: string; framework: string; }>): Promise<Project>;
```

#### `updateSettings`

Stored-object credentials (`s3Endpoint`, `s3AccessKeyId`, `s3SecretAccessKey`) arrive as plaintext and are sealed on write; reads answer them as stored.

```typescript
updateSettings(input: Readonly<UpdateProjectInput & { projectId: string }>, by: Readonly<{ id: string }>): Promise<Project>;
```

#### `setTraceSharing`

Switches trace sharing; switching it off records the fact share revokes links from.

```typescript
setTraceSharing(input: SetTraceSharingInput): Promise<void>;
```

#### `archive`

```typescript
archive(input: Readonly<{ projectId: string }>): Promise<{ alreadyArchived: boolean }>;
```

#### `findIdByLegacyApiKey`

The live project a legacy `apiKey` column names, or nothing.

```typescript
findIdByLegacyApiKey(input: Readonly<{ token: string }>): Promise<string | null>;
```

#### `revokeLegacyApiKeysForSuspension`

Rotates each live legacy key of these projects to a value no door resolves, and answers the keys it retired (ADR-209). Already revoked and governance projects are skipped; idempotent.

```typescript
revokeLegacyApiKeysForSuspension(input: RevokeLegacyApiKeysForSuspensionInput): Promise<LegacyApiKeysRetired>;
```

#### `markLegacyApiKeyUsed`

Stamps when the project's legacy `apiKey` last authenticated a request.

```typescript
markLegacyApiKeyUsed(input: Readonly<{ projectId: string }>): Promise<void>;
```

#### `markLegacyApiKeyRefused`

Stamps the first refusal of a personal project's own old key; later ones change nothing.

```typescript
markLegacyApiKeyRefused(input: Readonly<{ projectId: string }>): Promise<void>;
```

#### `findTraceSharingConfig`

Whether the organisation and the project both still allow trace sharing. Nothing when the project is not there to read the two switches from.

```typescript
findTraceSharingConfig(input: Readonly<{ projectId: string }>): Promise<TraceSharingConfig | null>;
```

#### `findPersonalWorkspaceOwner`

Whose personal workspace a scope is: the team's own owner, or the owner of the team a personal project hangs from. Nothing when the scope is shared.

```typescript
findPersonalWorkspaceOwner(input: Readonly<{ organizationId: string; scopeId: string }>): Promise<{ ownerUserId: string | null } | null>;
```

#### `touchCodingAgentPullRequestSeen`

```typescript
touchCodingAgentPullRequestSeen(input: { projectId: string; at: Instant }): Promise<void>;
```

#### `touchCodingAgentSessionSeen`

Stamps a project as having just seen coding-agent session activity.

```typescript
touchCodingAgentSessionSeen(input: { projectId: string; at: Instant }): Promise<void>;
```

#### `findInternal`

The organisation's internal project of this kind, or nothing when it has none.

```typescript
findInternal(input: InternalProjectQuery): Promise<InternalProject | null>;
```

#### `ensureInternal`

The organisation's internal project of this kind, created on first ask.

```typescript
ensureInternal(input: InternalProjectQuery): Promise<InternalProject>;
```

#### `findInternalIds`

Every live internal project of this kind, across organisations: its id only.

```typescript
findInternalIds(input: { kind: InternalProjectKind }): Promise<string[]>;
```

#### `findIdentity`

Reads only who the project is — five indexed columns, no team row, because this runs once per authenticated request. Absent when missing.

```typescript
findIdentity(id: string): Promise<ProjectIdentity | null>;
```

#### `listActiveByScopes`

Lists active projects reached by the supplied organisation/team/project scopes.

```typescript
listActiveByScopes(input: ActiveProjectsByScopesInput): Promise<ActiveProjectsByScopes>;
```

#### `updateMetadata`

```typescript
updateMetadata(input: UpdateProjectMetadataInput): Promise<void>;
```

#### `resolveOrgAdmin`

The organisation and its first admin, as an ingested trace resolves them.

```typescript
resolveOrgAdmin(projectId: string): Promise<OrgAdminResolution>;
```

#### `resolveTraceDestination`

Where a Gateway call's traces land, given the key's own project.

```typescript
resolveTraceDestination(input: TraceDestinationInput): Promise<TraceDestinationDecision>;
```

#### `findTraceDestination`

Follows a stored Gateway trace-destination pointer, including archived projects.

```typescript
findTraceDestination(projectId: string): Promise<TraceDestinationProject | null>;
```

#### `listTraceDestinations`

Batch counterpart for Gateway listings; unknown ids are omitted.

```typescript
listTraceDestinations(projectIds: string[]): Promise<TraceDestinationProject[]>;
```

#### `countUsage`

The usage report's figures (ADR-156, section 10).

```typescript
countUsage(input: { organizationIds: readonly string[]; since?: number; }): Promise<ProjectUsageCount>;
```

#### `countWithTraces`

Live application projects that have received a trace; internal projects excluded.

```typescript
countWithTraces(input: { organizationId: string }): Promise<number>;
```

#### `findSharedProjectSlugs`

Live shared-team projects, oldest first; with a member, only theirs (main `resolveHome`).

```typescript
findSharedProjectSlugs(input: { organizationId: string; memberUserId?: string; limit: number; }): Promise<string[]>;
```

#### `listAllIds`

Project ids on this install ordered by id, archived included, a page at a time for fleet-wide scans. No limit reads them all; `next` is null on the last page.

```typescript
listAllIds(input?: ProjectIdPageInput): Promise<ProjectIdPage>;
```

#### `listAllWithOrganization`

Every project with its organisation, paged like `listAllIds`, for the storage migration inventory (main `migrateObjectStorage.ts` `listProjectsPage`).

```typescript
listAllWithOrganization(input?: ProjectIdPageInput): Promise<ProjectOrganizationPage>;
```

#### `listAllWithPrivateS3`

Every project with whether it names its own S3 bucket, paged like `listAllIds`, for the object-storage migration inventory: a global provider move leaves those projects out.

```typescript
listAllWithPrivateS3(input?: ProjectIdPageInput): Promise<ProjectPrivateS3Page>;
```

#### `listLwqlKeys`

Every project with its LangWatchQL key, paged like `listAllIds`, for the key-map backfill.

```typescript
listLwqlKeys(input?: ProjectIdPageInput): Promise<ProjectLwqlKeyPage>;
```

#### `findLwqlKeysByOrganization`

An organisation's live (unarchived) projects with their LangWatchQL key, governance project included, ordered by id and read by keyset (`afterId`), never by offset. A short page is the last.

```typescript
findLwqlKeysByOrganization(input: ProjectLwqlKeysByOrganizationInput): Promise<ProjectLwqlKey[]>;
```

#### `findAggregate`

ADR-177: the aggregate with this id, or nothing when no aggregate project has it.

```typescript
findAggregate(input: { aggregateProjectId: string }): Promise<StoredAggregateProject[]>;
```

#### `findLiveAggregateIds`

ADR-177: the organisation's live aggregates, ordered by id.

```typescript
findLiveAggregateIds(input: { organizationId: string }): Promise<string[]>;
```

#### `findAllLiveAggregates`

ADR-177: every live aggregate in every organisation, ordered by id, for the sweep.

```typescript
findAllLiveAggregates(): Promise<LiveAggregate[]>;
```

#### `findPersonalProjectIds`

ADR-177: live personal projects an aggregate may read, ordered by id; with `ownerUserIds`, only theirs (governance resolves a department to its members).

```typescript
findPersonalProjectIds(input: { organizationId: string; ownerUserIds?: readonly string[]; }): Promise<string[]>;
```

#### `findReadableProjectIds`

ADR-177: of `projectIds`, the live ones of this organisation an aggregate may read.

```typescript
findReadableProjectIds(input: { organizationId: string; projectIds: readonly string[]; }): Promise<string[]>;
```

#### `findCandidateMembers`

ADR-177: every project an explicit rule may name, with its owner, ordered by name.

```typescript
findCandidateMembers(input: { organizationId: string }): Promise<AggregateMemberCandidate[]>;
```

## REST transport

### `projectRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/project.rest.ts:112`      |
| Base URL    | `/api/projects`, twin `/api/v1/projects` |
| Addressing  | dated                                    |
| Credential  | organization                             |
| Versions    | `2026-08-07`                             |

#### `GET /:id` · `getProject`

Get a project

Permission `project:view`. Declared at `src/transport/project.rest.ts:118`.

Answers at `/api/projects/:id`, `/api/v1/projects/:id`; also, undocumented, `/api/projects/2026-08-07/:id`, `/api/v1/projects/2026-08-07/:id`, `/api/projects/latest/:id`, `/api/v1/projects/latest/:id`.

```typescript
// Params: projectRestParamsSchema, ../contract/src/project.ts:419
interface Params {
  id: string;
}
// Response: projectRestDetailSchema, ../contract/src/project.responses.ts:129
interface Response {
  id: string;
  name: string;
  slug: string;
  language: string;
  framework: string;
  teamId: string;
  createdAt: unknown;
  updatedAt: unknown;
  piiRedactionLevel: "STRICT" | "ESSENTIAL" | "DISABLED";
}
```

#### `PATCH /:id` · `updateProject`

Update a project

Permission `project:update`. Declared at `src/transport/project.rest.ts:142`.

Answers at `/api/projects/:id`, `/api/v1/projects/:id`; also, undocumented, `/api/projects/2026-08-07/:id`, `/api/v1/projects/2026-08-07/:id`, `/api/projects/latest/:id`, `/api/v1/projects/latest/:id`.

```typescript
type Params = z.infer<typeof projectRestParamsSchema>; // ../contract/src/project.ts:419
// Body: projectRestUpdateSchema, ../contract/src/project.ts:415
interface Body {
  name?: string;
  language?: string;
  framework?: string;
  teamId?: string;
  piiRedactionLevel?: "STRICT" | "ESSENTIAL" | "DISABLED";
}
type Response = z.infer<typeof projectRestDetailSchema>; // ../contract/src/project.responses.ts:129
```

#### `DELETE /:id` · `archiveProject`

Archive a project

Permission `project:delete`. Declared at `src/transport/project.rest.ts:171`.

Answers at `/api/projects/:id`, `/api/v1/projects/:id`; also, undocumented, `/api/projects/2026-08-07/:id`, `/api/v1/projects/2026-08-07/:id`, `/api/projects/latest/:id`, `/api/v1/projects/latest/:id`.

```typescript
type Params = z.infer<typeof projectRestParamsSchema>; // ../contract/src/project.ts:419
// Response: projectRestArchivedSchema, ../contract/src/project.responses.ts:144
interface Response {
  id: string;
  name: string;
  archivedAt: unknown;
}
```

#### `GET /:id/api-key` · `getProjectApiKey`

Get the project API key

Authenticated: the base key is never handed to an API token, so there is no permission that would grant this and the refusal is the answer for every authenticated caller. Declared at `src/transport/project.rest.ts:197`.

Answers at `/api/projects/:id/api-key`, `/api/v1/projects/:id/api-key`; also, undocumented, `/api/projects/2026-08-07/:id/api-key`, `/api/v1/projects/2026-08-07/:id/api-key`, `/api/projects/latest/:id/api-key`, `/api/v1/projects/latest/:id/api-key`.

```typescript
type Params = z.infer<typeof projectRestParamsSchema>; // ../contract/src/project.ts:419
// Response: projectApiKeyRotationSchema, ../contract/src/project.responses.ts:56
interface Response {
  apiKey: string;
}
```

#### `POST /:id/regenerate-api-key` · `regenerateProjectApiKey`

Regenerate the project API key

Authenticated: the base key is never handed to an API token, so there is no permission that would grant this and the refusal is the answer for every authenticated caller. Declared at `src/transport/project.rest.ts:216`.

Answers at `/api/projects/:id/regenerate-api-key`, `/api/v1/projects/:id/regenerate-api-key`; also, undocumented, `/api/projects/2026-08-07/:id/regenerate-api-key`, `/api/v1/projects/2026-08-07/:id/regenerate-api-key`, `/api/projects/latest/:id/regenerate-api-key`, `/api/v1/projects/latest/:id/regenerate-api-key`.

```typescript
type Params = z.infer<typeof projectRestParamsSchema>; // ../contract/src/project.ts:419
// Body: projectRestRegenerateApiKeyInputSchema, ../contract/src/project.ts:427
type Body = Record<string, unknown>;
type Response = z.infer<typeof projectApiKeyRotationSchema>; // ../contract/src/project.responses.ts:56
```

## tRPC transport

### `project`

Contract `../contract/src/project.trpc.ts:34`, router `src/transport/project.trpc.ts:111`.

| Procedure                           | Kind     | Gate                                                                                                                                                                                                                                                                | Input                                         | Output                                   |
| ----------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------- |
| `project.create`                    | mutation | Service-authorized: project:create, organization:manage; creating INTO a team asks that team for project:create; creating a team alongside asks the organization for organization:manage, and which of the two was asked for is only known once the input is parsed | `projectCreateInputSchema`                    | `projectProvisionedSchema`               |
| `project.getHasFirstMessage`        | query    | Permission `project:view`                                                                                                                                                                                                                                           | `projectScopeSchema`                          | `projectFirstMessageSchema`              |
| `project.getLegacyKeyStatus`        | query    | Permission `project:manage`                                                                                                                                                                                                                                         | `projectScopeSchema`                          | `projectLegacyKeyStatusSchema`           |
| `project.legacyKeys`                | query    | Service-authorized: project:manage; the organisation-wide read asks project:manage of every project it found holding a live legacy key, which is only knowable after the read                                                                                       | `projectLegacyKeysInputSchema`                | `projectLegacyKeysSchema`                |
| `project.legacyKeyNotice`           | query    | Permission `project:view`                                                                                                                                                                                                                                           | `projectScopeSchema`                          | `projectLegacyKeyNoticeSchema`           |
| `project.closeLegacyKeyNotice`      | mutation | Permission `project:view`                                                                                                                                                                                                                                           | `projectScopeSchema`                          | `projectLegacyKeyNoticeClosedSchema`     |
| `project.revokeProjectApiKey`       | mutation | Permission `project:manage`                                                                                                                                                                                                                                         | `projectScopeSchema`                          | `projectApiKeyRevokedSchema`             |
| `project.update`                    | mutation | Permission `project:update`                                                                                                                                                                                                                                         | `projectUpdateInputSchema`                    | `projectSettingsSavedSchema`             |
| `project.archiveById`               | mutation | Permission `project:delete`                                                                                                                                                                                                                                         | `projectArchiveByIdInputSchema`               | `projectArchivedSchema`                  |
| `project.updateAggregateRule`       | mutation | Permission `organization:manage, via projectId`                                                                                                                                                                                                                     | `projectUpdateAggregateRuleInputSchema`       | `projectAggregateRuleUpdatedSchema`      |
| `project.aggregateMemberCandidates` | query    | Permission `organization:manage`                                                                                                                                                                                                                                    | `projectAggregateMemberCandidatesInputSchema` | `projectAggregateMemberCandidatesSchema` |
| `project.personalPrivacy`           | query    | Permission `organization:view`                                                                                                                                                                                                                                      | `projectPersonalPrivacyInputSchema`           | `projectPersonalPrivacySchema`           |

```typescript
// project.create
type Input = z.infer<typeof projectCreateInputSchema>; // ../contract/src/project-trpc.schemas.ts:38
// Output: projectProvisionedSchema, ../contract/src/project.responses.ts:27
interface Output {
  success: true;
  projectSlug: string;
}

// project.getHasFirstMessage
// Input: projectScopeSchema, ../contract/src/project-trpc.schemas.ts:15
interface Input {
  projectId: string;
}
// Output: projectFirstMessageSchema, ../contract/src/project.responses.ts:47
interface Output {
  firstMessage: boolean;
}

// project.getLegacyKeyStatus
type Input = z.infer<typeof projectScopeSchema>; // ../contract/src/project-trpc.schemas.ts:15
// Output: projectLegacyKeyStatusSchema, ../contract/src/project.responses.ts:67
interface Output {
  present: boolean;
  lastUsedAt: unknown | null;
}

// project.legacyKeys
// Input: projectLegacyKeysInputSchema, ../contract/src/project-trpc.schemas.ts:106
interface Input {
  organizationId: string;
}
// Output: projectLegacyKeysSchema, ../contract/src/project.responses.ts:179
type Output = {
  projectId: string;
  projectName: string;
  projectSlug: string;
  isPersonal: boolean;
  lastUsedAt: unknown | null;
}[];

// project.legacyKeyNotice
type Input = z.infer<typeof projectScopeSchema>; // ../contract/src/project-trpc.schemas.ts:15
// Output: projectLegacyKeyNoticeSchema, ../contract/src/project.responses.ts:76
interface Output {
  due: boolean;
}

// project.closeLegacyKeyNotice
type Input = z.infer<typeof projectScopeSchema>; // ../contract/src/project-trpc.schemas.ts:15
// Output: projectLegacyKeyNoticeClosedSchema, ../contract/src/project.responses.ts:85
interface Output {
  closed: true;
}

// project.revokeProjectApiKey
type Input = z.infer<typeof projectScopeSchema>; // ../contract/src/project-trpc.schemas.ts:15
// Output: projectApiKeyRevokedSchema, ../contract/src/project.responses.ts:93
interface Output {
  revoked: true;
}

// project.update
type Input = z.infer<typeof projectUpdateInputSchema>; // ../contract/src/project-trpc.schemas.ts:73
// Output: projectSettingsSavedSchema, ../contract/src/project.responses.ts:38
interface Output {
  success: boolean;
  projectSlug: string;
}

// project.archiveById
// Input: projectArchiveByIdInputSchema, ../contract/src/project-trpc.schemas.ts:85
interface Input {
  projectId: string;
  projectToArchiveId: string;
}
// Output: projectArchivedSchema, ../contract/src/project.responses.ts:101
interface Output {
  success: true;
  alreadyArchived: boolean;
}

// project.updateAggregateRule
type Input = z.infer<typeof projectUpdateAggregateRuleInputSchema>; // ../contract/src/project-trpc.schemas.ts:97
// Output: projectAggregateRuleUpdatedSchema, ../contract/src/project.responses.ts:155
interface Output {
  success: true;
  members: {
    attached: string[];
    revoked: string[];
    unchanged: string[];
    failed: string[];
    pending: string[];
  };
}

// project.aggregateMemberCandidates
// Input: projectAggregateMemberCandidatesInputSchema, ../contract/src/project-trpc.schemas.ts:117
interface Input {
  organizationId: string;
}
// Output: projectAggregateMemberCandidatesSchema, ../contract/src/project.responses.ts:188
type Output = {
  id: string;
  name: string;
  isPersonal: boolean;
  owner: {
    name: string | null;
    email: string | null;
  } | null;
}[];

// project.personalPrivacy
// Input: projectPersonalPrivacyInputSchema, ../contract/src/project-trpc.schemas.ts:132
interface Input {
  organizationId: string;
  projectId?: string;
  projectSlug?: string;
}
// Output: projectPersonalPrivacySchema, ../contract/src/project.responses.ts:205
interface Output {
  areAdminsClosedOut: boolean;
  isClosed: boolean;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `project_lifecycle` (aggregate `project`)

Declared at `src/eventing/project-lifecycle.pipeline.ts:55`. Events: `projectCreatedEventSchema`, `projectLegacyKeyRevokedEventSchema`, `projectPresenceSettingChangedEventSchema`, `projectMovedEventSchema`, `projectArchivedEventSchema`, `projectDepartmentAssignedEventSchema`, `projectTraceSharingDisabledEventSchema`, `projectAggregateRuleChangedEventSchema`, `projectRevivedEventSchema`, `projectPersonalOwnerListedEventSchema`, `projectFirstMessageListedEventSchema`.

| Kind    | Name                                | Handles | Declared at                                     |
| ------- | ----------------------------------- | ------- | ----------------------------------------------- |
| command | `recordProjectCreated`              | –       | `src/eventing/project-lifecycle.pipeline.ts:72` |
| command | `recordProjectLegacyKeyRevoked`     | –       | `src/eventing/project-lifecycle.pipeline.ts:73` |
| command | `recordPresenceSettingChanged`      | –       | `src/eventing/project-lifecycle.pipeline.ts:74` |
| command | `recordProjectMoved`                | –       | `src/eventing/project-lifecycle.pipeline.ts:75` |
| command | `recordProjectArchived`             | –       | `src/eventing/project-lifecycle.pipeline.ts:76` |
| command | `recordProjectDepartmentAssigned`   | –       | `src/eventing/project-lifecycle.pipeline.ts:77` |
| command | `recordProjectTraceSharingDisabled` | –       | `src/eventing/project-lifecycle.pipeline.ts:78` |
| command | `recordProjectAggregateRuleChanged` | –       | `src/eventing/project-lifecycle.pipeline.ts:79` |
| command | `recordProjectRevived`              | –       | `src/eventing/project-lifecycle.pipeline.ts:80` |
| command | `recordPersonalOwnerListed`         | –       | `src/eventing/project-lifecycle.pipeline.ts:81` |
| command | `recordFirstMessageListed`          | –       | `src/eventing/project-lifecycle.pipeline.ts:82` |

## Configuration

None: no `static secrets` or `static config` leaf.

<!-- readme:generated:end -->
