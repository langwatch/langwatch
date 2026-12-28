# @langwatch/organization-process

The server half of [organization](../README.md). Organisations and who is in them: membership, invites, teams, groups and personal workspaces, and the sign-up checks that create them.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("organization").withRepositories(organizationRepositories).withChannels(organizationChannels).withApi(OrganizationModule).withTransports(organizationTrpcTransport, inviteTrpcTransport, teamTrpcTransport, groupTrpcTransport, licenseEnforcementTrpcTransport, personalWorkspaceFeaturesTrpcTransport, seatRequestTrpcTransport, overseerAccessTrpcTransport, seatPeakTrpcTransport, bannedEmailDomainsTrpcTransport, signUpScreeningTrpcTransport, plusAddressDomainsTrpcTransport, organizationManagementRest, organizationsProvisioningRest, groupsRest, teamsRest).provideMiddlewareContext(…).withEventing(seatLimitEventing).withEventing(seatPeakEventing).withEventing(organizationLifecycleEventing).withEventing(organizationAuditEventing).withEventing(privateDataplaneRecorderEventing).withEventing(seatHoldCheckEventing).withEventing(signUpScreeningEventing).withEventing(signUpCardEventing).withEventing(inboxClaimEventing).withMigrations(…)`, `src/organization.module.ts:41`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`OrganizationApi`)

Peers call these through the token, declared at `../contract/src/organization.api.ts:341`; nothing else in this package is public.

#### `createAndAssign`

```typescript
createAndAssign(input: Readonly<{ orgName?: string; phoneNumber?: string; signUpData?: Record<string, unknown>; primaryIntent?: OrganizationIntent | null; userDisplayName?: string | null; }>, by: OrganizationCaller): Promise<{ organization: { id: string; name: string }; team: { id: string; slug: string; name: string }; /** False while the founder's grants are still landing; a read hint follows when they do. */ grantsConfirmed: boolean; }>;
```

#### `checkSignUp`

Whether this address may create a new account on the installation (`SIGN_UP_MODE`, `SIGN_UP_ALLOWED_DOMAINS`, the banned domains). One indexed read at least; `hasAnyAccount` (the caller's read) lets the first account bootstrap an invite-only one.

```typescript
checkSignUp(input: Readonly<{ email: string; hasAnyAccount: boolean; door?: SignUpCardDoor }>): Promise<SignUpVerdict>;
```

#### `recordSignUpRefusal`

Puts a door's refusal on the person's sign-up card, for a door that asked `checkSignUp` with no door because a later check could still let the sign-up in (ADR-228). Never throws.

```typescript
recordSignUpRefusal(input: Readonly<{ email: string; door: SignUpCardDoor; verdict: Extract<SignUpVerdict, { allowed: false }>; }>): Promise<void>;
```

#### `screenSignUp`

Screens one sign-up at the last check before its door writes the account (ADR-223); a repeat within 30 minutes returns the same verdict. `off` with `SIGN_UP_SCREENING=off`; `failed` when it could not run, which never refuses.

```typescript
screenSignUp(input: SignUpScreeningRequest): Promise<SignUpScreeningResult>;
```

#### `linkSignUpScreening`

Records the account a door wrote after its screening (ADR-223 decision 5), in the same step as the write. Never throws: a link that fails is reported and the sign-up goes on.

```typescript
linkSignUpScreening(input: Readonly<{ screeningId: string; userId: string }>): Promise<void>;
```

#### `linkSignUpAccount`

Records the account a door just wrote on its address's sign-up card (ADR-228), screened or not, so erasing the account finds a refusal card. Never throws: a link that fails is reported.

```typescript
linkSignUpAccount(input: Readonly<{ userId: string; email: string }>): Promise<void>;
```

#### `findSignUpReviews`

Each named account's latest screening, for the Ops users list; unscreened ones are absent.

```typescript
findSignUpReviews(input: Readonly<{ userIds: readonly string[] }>): Promise<SignUpReview[]>;
```

#### `acceptSignUpReview`

Staff accepted the account's sign-up: every open review on it is cleared and recorded as an accepted fact (ADR-223 decision 3). Answers how many reviews it cleared.

```typescript
acceptSignUpReview(input: Readonly<{ userId: string; operatorId: string }>): Promise<{ accepted: number }>;
```

#### `isUnderReview`

Whether a gated door holds the account (ADR-223 3): in enforce, or at a `runsCode` door with the runner gate on; never with a paid seat, whose release enforce accepts; an unscreened one is screened now. Never throws: a failed read is reported, `failClosed` holding in enforce only.

```typescript
isUnderReview(input: Readonly<{ userId: string; failClosed?: boolean; runsCode?: boolean }>): Promise<boolean>;
```

#### `findHeldSignUps`

Which of these accounts wait on sign-up review now (enforce only). Nobody is screened; a paid seat that frees a waiting review records its accept. A failed read, a paid seat's too, is reported and rejects, so the caller retries.

```typescript
findHeldSignUps(input: Readonly<{ userIds: readonly string[] }>): Promise<string[]>;
```

#### `isOrganizationUnderReview`

Whether a key with no person behind it is held in this organization: while any member waits on sign-up review (or, at a `runsCode` door, fails the runner gate), unscreened members screened first, never in a paying organization. Never throws: a failed read answers as `isUnderReview`.

```typescript
isOrganizationUnderReview(input: Readonly<{ organizationId: string; failClosed?: boolean; runsCode?: boolean }>): Promise<boolean>;
```

#### `checkSignUpScreeningGatewayKeys`

Whether the sign-up screening's two AI gateway keys are set and accepted by the gateway, for the Ops checkup (ADR-223). Answers states only, never a key.

```typescript
checkSignUpScreeningGatewayKeys(): Promise<SignUpScreeningGatewayKeysCheck>;
```

#### `getPendingInvitation`

The invitation waiting for a caller who belongs to no organization yet, on an installation where accounts are created by invitation. Only addresses the account has proven count.

```typescript
getPendingInvitation(by: OrganizationCaller): Promise<PendingInvitationForCaller>;
```

#### `listPendingInvitationsForCaller`

The oldest pending invitation on each address the caller has PROVEN, in any organization (ADR-171 v6). Carries the invitation code, so verified addresses only.

```typescript
listPendingInvitationsForCaller(by: OrganizationCaller): Promise<PendingInvitationsForCaller>;
```

#### `findPendingInvitationsByEmail`

Every pending invitation on one address, in any organization (main's operator read). An operator-scope read: only the identity lookup, behind its own operator gate, asks it.

```typescript
findPendingInvitationsByEmail(input: Readonly<{ email: string }>): Promise<PendingInvitationsByEmail>;
```

#### `findPendingInvitesForEmail`

Every invitation on one address, in any organization, still open (pending, waiting for approval or payment pending, and not expired); no code leaves. An operator-scope read.

```typescript
findPendingInvitesForEmail(input: Readonly<{ email: string }>): Promise<OrganizationOpenInviteRefs>;
```

#### `deleteMember`

```typescript
deleteMember(input: Readonly<{ organizationId: string; userId: string }>, by: OrganizationCaller | null): Promise<void>;
```

#### `removeMember`

Removes a member; when their seat frees at once and a full seat fits, gives it to the person waiting the caller named (seat-rotation.feature).

```typescript
removeMember(input: OrganizationApiRemoveMemberInput, by: OrganizationCaller): Promise<OrganizationMemberRemoved>;
```

#### `getSeatRemovalPreview`

What removing this member does to their seat, and who waits for it: the remove dialog.

```typescript
getSeatRemovalPreview(input: Readonly<{ organizationId: string; userId: string }>): Promise<OrganizationSeatRemovalPreview>;
```

#### `listHeldSeats`

The seats removed, disabled or demoted people still hold: the Users list's greyed rows.

```typescript
listHeldSeats(input: Readonly<{ organizationId: string }>): Promise<OrganizationHeldSeats>;
```

#### `holdSeatOfDepartingMember`

Keeps the full seat of a member about to leave by a path that deletes the membership row itself (directory offboarding), so leaving and coming back costs the same seat. Asked before that path runs; nothing when the seat frees at once (seat-rotation.feature).

```typescript
holdSeatOfDepartingMember(input: Readonly<{ organizationId: string; userId: string }>): Promise<void>;
```

#### `takeBackHeldSeat`

A person admitted back within their seat hold, by a path that writes the membership row itself (directory provisioning), takes the held seat: its date stays and the hold goes.

```typescript
takeBackHeldSeat(input: Readonly<{ organizationId: string; userId: string }>): Promise<void>;
```

#### `openSeatRequestForAdmission`

Opens the seat request of an admission a caller wrote itself (directory provisioning) when a full seat was asked for and Lite or held was given (seat-requests.feature). A repeat only fills a missing request.

```typescript
openSeatRequestForAdmission(input: Readonly<{ organizationId: string; userId: string; admission: OrganizationAdmission }>): Promise<void>;
```

#### `acquireSeatLease`

Takes the organization's seat lease for a caller that writes a seat-holding row itself (a directory admission): waits while another seat change holds it, then refuses seat_change_busy. The holder renews it every `renewEveryMs` and releases it in a finally.

```typescript
acquireSeatLease(input: Readonly<{ organizationId: string }>): Promise<Readonly<{ holder: string; renewEveryMs: number }>>;
```

#### `renewSeatLease`

Pushes this holder's lease expiry out again; false when the lease is no longer this holder's, so a caller about to write a seat-holding row must not write it.

```typescript
renewSeatLease(input: Readonly<{ organizationId: string; holder: string }>): Promise<boolean>;
```

#### `releaseSeatLease`

Drops this holder's seat lease, and only its own.

```typescript
releaseSeatLease(input: Readonly<{ organizationId: string; holder: string }>): Promise<void>;
```

#### `setMemberDisabled`

```typescript
setMemberDisabled(input: Readonly<{ organizationId: string; userId: string; disabled: boolean }>, by: OrganizationCaller | null): Promise<void>;
```

#### `assertRemovalKeepsAnAdministrator`

Refuses when taking this member out would leave the organization with no administrator who can sign in. Asked by a caller that writes the membership row itself — a directory deprovision — before it does.

```typescript
assertRemovalKeepsAnAdministrator(input: Readonly<{ organizationId: string; userId: string }>): Promise<void>;
```

#### `getAllForUser`

```typescript
getAllForUser(input: Readonly<{ isDemo: boolean; demoProjectUserId: string; demoProjectId: string }>, by: OrganizationCaller): Promise<FullyLoadedOrganization[]>;
```

#### `readGuidedOnboardingState`

The guided-onboarding record the organization carries, in the column the organization owns. An organization nobody has onboarded reads as the empty state with no variant; an unknown one refuses by name.

```typescript
readGuidedOnboardingState(input: { organizationId: string }): Promise<GuidedOnboardingRecord>;
```

#### `getJoinSetting`

How colleagues on a matching domain get in, in the columns the organization owns; identity's join ledger reads and writes it here.

```typescript
getJoinSetting(input: { organizationId: string }): Promise<OrganizationJoinSetting>;
```

#### `saveJoinSetting`

```typescript
saveJoinSetting(input: { organizationId: string; setting: OrganizationJoinSetting; }): Promise<void>;
```

#### `getSessionPolicy`

The CLI/device session ceiling in days; zero or an unknown organization is unbounded.

```typescript
getSessionPolicy(input: { organizationId: string }): Promise<{ maxSessionDurationDays: number }>;
```

#### `saveSessionPolicy`

```typescript
saveSessionPolicy(input: { organizationId: string; maxSessionDurationDays: number; }): Promise<void>;
```

#### `getSignInSecurityPolicy`

This organization's sign-in security rules (GAC-09, GAC-10). Throws OrganizationNotFoundError.

```typescript
getSignInSecurityPolicy(input: { organizationId: string }): Promise<SignInSecurityPolicy>;
```

#### `updateSignInSecurityPolicy`

```typescript
updateSignInSecurityPolicy(input: { organizationId: string; policy: SignInSecurityPolicy; }): Promise<void>;
```

#### `findSignInSecurityPoliciesForUser`

The rules of the organizations this person belongs to and is not disabled in; read on every session.

```typescript
findSignInSecurityPoliciesForUser(input: { userId: string }): Promise<SignInSecurityPolicy[]>;
```

#### `findConfiguredSignInSecurityPolicies`

Cross-tenant by design: every organization that set any rule, for an address resolving to nobody and the session path's early-out.

```typescript
findConfiguredSignInSecurityPolicies(): Promise<SignInSecurityPolicy[]>;
```

#### `getDocsPlaygroundPolicy`

Whether members may connect the docs playground (ADR-185); api-key asks at mint and on every docs session key it authenticates. An unknown organization reads as off.

```typescript
getDocsPlaygroundPolicy(input: { organizationId: string }): Promise<DocsPlaygroundPolicy>;
```

#### `saveDocsPlaygroundPolicy`

Turning it off records a fact on which api-key revokes the organisation's live docs keys.

```typescript
saveDocsPlaygroundPolicy(input: { organizationId: string; docsPlaygroundSessionsEnabled: boolean; changedByUserId?: string | null; }): Promise<void>;
```

#### `getPricing`

The organization's pricing model and currency, for workers deciding on its behalf. A system read: no caller. An unknown organization has no model and the schema's default currency.

```typescript
getPricing(input: Readonly<{ organizationId: string }>): Promise<{ pricingModel: PricingModel | null; currency: "USD" | "EUR" }>;
```

#### `getDatasetLimits`

The per-file dataset limit an operator set for the organization, in bytes. A system read: no caller. Null when none is set, and for an unknown organization.

```typescript
getDatasetLimits(input: Readonly<{ organizationId: string }>): Promise<{ attachmentMaxBytes: number | null }>;
```

#### `isInstantEvalsOptedIn`

Whether the organization switched Instant Evals on itself; instant-eval's gate reads it.

```typescript
isInstantEvalsOptedIn(input: { organizationId: string }): Promise<boolean>;
```

#### `recordInstantEvalsOptIn`

The organization's own Instant Evals consent; a second call keeps the first record.

```typescript
recordInstantEvalsOptIn(input: { organizationId: string; userId: string }): Promise<void>;
```

#### `clearInstantEvalsOptIn`

An admin's withdrawal of that consent from Settings; a later switch-on records anew.

```typescript
clearInstantEvalsOptIn(input: { organizationId: string }): Promise<void>;
```

#### `isPiiRedactionModelAccepted`

Whether an organization admin accepted the PII Redaction Model's price (ADR-201).

```typescript
isPiiRedactionModelAccepted(input: { organizationId: string }): Promise<boolean>;
```

#### `recordPiiRedactionModelAcceptance`

An admin's acceptance of that price (ADR-201); a second call keeps the first record.

```typescript
recordPiiRedactionModelAcceptance(input: { organizationId: string; userId: string; }): Promise<void>;
```

#### `getPiiPriceAcceptances`

When the PII price was accepted, epoch ms: for the whole organization, for checks only.

```typescript
getPiiPriceAcceptances(input: { organizationId: string }): Promise<PiiPriceAcceptances>;
```

#### `recordPiiChecksPriceAcceptance`

An admin's acceptance of the PII price for checks only; the first admin's is kept. Over a charge staff set it adds the admin and keeps the date.

```typescript
recordPiiChecksPriceAcceptance(input: { organizationId: string; userId: string }): Promise<void>;
```

#### `recordPiiChecksStaffCharge`

Charges PII checks from now on LangWatch's word, naming no user; an earlier date is kept.

```typescript
recordPiiChecksStaffCharge(input: { organizationId: string }): Promise<void>;
```

#### `withdrawPiiChecksStaffCharge`

Takes a charge staff set away, with its date, unless an admin accepted either price.

```typescript
withdrawPiiChecksStaffCharge(input: { organizationId: string }): Promise<void>;
```

#### `writeGuidedOnboardingState`

Replaces the record, leaving every other sign-up answer where it is.

```typescript
writeGuidedOnboardingState(input: { organizationId: string; record: GuidedOnboardingRecord; }): Promise<GuidedOnboardingRecord>;
```

#### `updateSettings`

`by` is the member saving it, or nothing for an organization key with no member.

```typescript
updateSettings(input: UpdateOrganizationSettingsInput, by: Readonly<{ id: string }> | null): Promise<UpdateOrganizationSettingsResult>;
```

#### `getSettings`

```typescript
getSettings(input: { organizationId: string }): Promise<organizationModule.OrganizationSettings>;
```

#### `listTeams`

```typescript
listTeams(input: ListOrganizationTeamsInput): Promise<OrganizationTeamPage>;
```

#### `listMembers`

```typescript
listMembers(input: { organizationId: string; includeDisabled?: boolean; offset?: number; limit?: number; }): Promise<{ members: OrganizationRestMemberSummary[]; totalCount: number }>;
```

#### `getMember`

```typescript
getMember(input: { organizationId: string; userId: string; }): Promise<OrganizationRestMemberSummary & { teams: OrganizationRestMemberTeamBinding[] }>;
```

#### `updateMember`

Changes exactly one of a member's role or disabled status, and reads the member back.

```typescript
updateMember(input: Readonly<{ organizationId: string; userId: string; role?: OrganizationUserRole; disabled?: boolean; }>, by: OrganizationCaller | null): Promise<OrganizationUpdatedMember>;
```

#### `createForProvisioning`

```typescript
createForProvisioning(input: { name: string; slug?: string }): Promise<{ organization: { id: string; name: string }; team: { id: string; slug: string; name: string }; }>;
```

#### `listProvisioningSummaries`

```typescript
listProvisioningSummaries(): Promise<OrganizationProvisioningSummary[]>;
```

#### `ensureSystemOrganization`

The install's hidden system organization, created with its one team on first ask; no fact.

```typescript
ensureSystemOrganization(): Promise<{ id: string }>;
```

#### `findProvisioningSummary`

```typescript
findProvisioningSummary(organizationId: string): Promise<OrganizationProvisioningSummary | null>;
```

#### `getProvisioningSummary`

The self-hosted provisioning door's read: one organization's summary, or `not_found`.

```typescript
getProvisioningSummary(organizationId: string): Promise<OrganizationProvisioningSummary>;
```

#### `deleteProvisionedOrganization`

```typescript
deleteProvisionedOrganization(input: { organizationId: string }): Promise<void>;
```

#### `findSelfHostedCustomers`

Every organization an operator marked as a self-hosted licence customer.

```typescript
findSelfHostedCustomers(): Promise<{ organizationId: string; organizationName: string }[]>;
```

#### `findFoundedBetween`

Organizations founded in [fromMs, toMs], each with its founder and the founder's memberships up to `followUntilMs` (D12's sign-up health).

```typescript
findFoundedBetween(input: { fromMs: number; toMs: number; followUntilMs: number; }): Promise<OrganizationFounding[]>;
```

#### `findSignUpMemberships`

The person's active memberships, oldest organization first: nurturing's accept replay.

```typescript
findSignUpMemberships(input: Readonly<{ userId: string }>): Promise<SignUpMembership[]>;
```

#### `findRepresentatives`

The organization's longest-standing member, the person a customer's CRM traits are written through, with its name; empty where it has no member.

```typescript
findRepresentatives(input: { organizationId: string; }): Promise<{ userId: string; organizationName: string }[]>;
```

#### `getMemberAccessBreakdown`

The authorization feature's per-member access breakdown, organization's own door onto it.

```typescript
getMemberAccessBreakdown(input: Readonly<{ organizationId: string; userId: string; userName: string | null; userEmail: string | null; }>): Promise<AuthzAccessBreakdownOutput>;
```

#### `createMembership`

Admits somebody on the seat the licence leaves free (ADR-129, ADR-171, admission-seat.ts). A MEMBER's grant lands now or resumes on SSO arrival; a DEVELOPER or Lite row is the whole admission, held `pending` when no seat is free. `"already-present"` answers a retry.

```typescript
createMembership(input: Readonly<{ organizationId: string; userId: string; admittedBy?: Readonly<{ actor: LedgerActor; commandId: string }>; /** The seat the admitting caller decided (ADR-171 v6); absent is the joiner seat. */ seat?: "MEMBER" | "DEVELOPER"; /** Where a join request was made, written on the Developer admission audit row. */ origin?: OrganizationJoinOrigin; }>): Promise<OrganizationAdmission>;
```

#### `recordRefusedSignIn`

After an identity provider refused a sign-in tied to an address: `seat_limit` when an arrival would be held pending (a seat request is opened, flagged refused), else records a refusal notice.

```typescript
recordRefusedSignIn(input: RecordRefusedSignInInput): Promise<RefusedSignInOutcome>;
```

#### `listOpenSeatRequests`

The organization's open seat requests and how a seat is approved for it (ruling R6).

```typescript
listOpenSeatRequests(input: Readonly<{ organizationId: string }>): Promise<OpenSeatRequests>;
```

#### `approveSeatRequest`

Gives the person the full seat they asked for; refuses `member_seat_limit_reached`.

```typescript
approveSeatRequest(input: SeatRequestScope, by: OrganizationCaller): Promise<SeatRequestResolved>;
```

#### `approveSeatRequestWithSeat`

Approve, buying the one full seat it needs where the organization pays per seat in Stripe; answers the Stripe page when Stripe needs the customer first.

```typescript
approveSeatRequestWithSeat(input: SeatRequestScope, by: OrganizationCaller): Promise<SeatApprovalWithSeat>;
```

#### `completeSeatApproval`

After the Stripe page: approves once the seat is paid; `waiting` while it is still open.

```typescript
completeSeatApproval(input: CompleteSeatApprovalInput, by: OrganizationCaller): Promise<SeatApprovalCompletion>;
```

#### `requestSeatAccess`

A member refused for want of a full seat asks for one; an open request answers as it is. Refuses `seat_request_full_member` when the caller holds a full seat already, and `seat_request_no_email` when their account has no email address.

```typescript
requestSeatAccess(input: RequestSeatAccessInput, by: OrganizationCaller): Promise<MyAccessRequest>;
```

#### `getMyAccessRequest`

The caller's own latest seat request in the organization.

```typescript
getMyAccessRequest(input: Readonly<{ organizationId: string }>, by: OrganizationCaller): Promise<MyAccessRequest>;
```

#### `declineSeatRequest`

Closes the request; the membership stays as it is.

```typescript
declineSeatRequest(input: SeatRequestScope, by: OrganizationCaller): Promise<SeatRequestResolved>;
```

#### `isSeatRequested`

Whether this person holds an open seat request in the organization.

```typescript
isSeatRequested(input: Readonly<{ organizationId: string; userId: string }>): Promise<boolean>;
```

#### `getHeldMemberships`

The caller's memberships they cannot use, with whom to contact (ruling R2).

```typescript
getHeldMemberships(by: OrganizationCaller): Promise<HeldMemberships>;
```

#### `getTeamAccessContacts`

Whom a member with no team asks: the support contact, then the active administrators.

```typescript
getTeamAccessContacts(input: Readonly<{ organizationId: string }>): Promise<TeamAccessContacts>;
```

#### `requestTeamAccess`

Tells the administrators the caller waits for a team, mailed once a day at most. A project slug names the project link the caller could not open.

```typescript
requestTeamAccess(input: Readonly<{ organizationId: string; projectSlug?: string }>, by: OrganizationCaller): Promise<TeamAccessRequestOutcome>;
```

#### `getOverseerAccess`

Whether the organization's admins have overseer access, or who asked for it and when.

```typescript
getOverseerAccess(input: Readonly<{ organizationId: string }>): Promise<OverseerAccessStatus>;
```

#### `requestOverseerAccess`

Stores the organization's one request for overseer access and tells LangWatch staff. It never turns access on; a repeat, or an ask while access is on, answers where things stand.

```typescript
requestOverseerAccess(input: RequestOverseerAccessInput, by: OrganizationCaller): Promise<OverseerAccessStatus>;
```

#### `isMember`

```typescript
isMember(input: Readonly<{ organizationId: string; userId: string }>): Promise<boolean>;
```

#### `memberOrganizationIds`

```typescript
memberOrganizationIds(input: Readonly<{ userId: string; organizationIds: string[] }>): Promise<string[]>;
```

#### `organizationIdsForMember`

Every organization this person belongs to. Asked by a peer deciding something about the person rather than about a listed organization.

```typescript
organizationIdsForMember(input: Readonly<{ userId: string; activeOnly?: boolean }>): Promise<string[]>;
```

#### `findBySsoDomain`

The organization an email domain is claimed by for SSO, or null when none claims it.

```typescript
findBySsoDomain(input: Readonly<{ domain: string }>): Promise<{ id: string; name: string; ssoProvider: string | null } | null>;
```

#### `countMembershipsForUser`

How many organizations this person has a membership row in, disabled ones included.

```typescript
countMembershipsForUser(input: Readonly<{ userId: string }>): Promise<number>;
```

#### `holdsConfirmedMember`

Whether an active member confirmed their address: an ownerless key's email check (ADR-220).

```typescript
holdsConfirmedMember(input: Readonly<{ organizationId: string }>): Promise<boolean>;
```

#### `getOrganizationMembers`

```typescript
getOrganizationMembers(input: GetOrganizationMembersInput): Promise<string[]>;
```

#### `getOldestTeamId`

```typescript
getOldestTeamId(input: GetOldestTeamInput): Promise<string>;
```

#### `getOrganizationIdByTeamId`

Throws `organization_not_found_for_team` when no organization owns the team.

```typescript
getOrganizationIdByTeamId(input: GetOrganizationIdByTeamIdInput): Promise<string>;
```

#### `findOrganizationWithMembers`

```typescript
findOrganizationWithMembers(input: Readonly<{ organizationId: string; includeDeactivated: boolean }>, by: OrganizationCaller): Promise<OrganizationWithMembersAndTheirTeams | null>;
```

#### `findMemberById`

```typescript
findMemberById(input: Readonly<{ organizationId: string; userId: string }>, by: OrganizationCaller): Promise<OrganizationMemberWithUser | null>;
```

#### `getAllMembers`

```typescript
getAllMembers(input: Readonly<{ organizationId: string }>): Promise<User[]>;
```

#### `findMembersIncludingDeactivated`

Every member row, disabled and deactivated included: governance's identity match reads it.

```typescript
findMembersIncludingDeactivated(input: Readonly<{ organizationId: string }>): Promise<User[]>;
```

#### `findMembersWithDepartments`

Every member's department, name and disabledAt (main `department.service.ts:112-119`).

```typescript
findMembersWithDepartments(input: { organizationId: string }): Promise< { userId: string; departmentId: string | null; disabledAt: Instant | null; user: { name: string | null; email: string | null }; }[] >;
```

#### `assignMemberDepartment`

Points one member at a department (or clears it), then has governance date the link; false when no such member (main `department.service.ts:229-282`).

```typescript
assignMemberDepartment(input: { organizationId: string; userId: string; departmentId: string | null; }): Promise<boolean>;
```

#### `findMemberDepartments`

Each named member's department column (main `directoryDepartmentSync.service.ts:207-210`).

```typescript
findMemberDepartments(input: { organizationId: string; userIds: readonly string[]; }): Promise<{ userId: string; departmentId: string | null }[]>;
```

#### `findMemberTeamIds`

The organization's teams the member belongs to (main `aiToolEntry.service.ts:1278`).

```typescript
findMemberTeamIds(input: { organizationId: string; userId: string }): Promise<string[]>;
```

#### `findTeamsWithDepartments`

Every team with its department (main `department.service.ts:121-125`).

```typescript
findTeamsWithDepartments(input: { organizationId: string; }): Promise<{ id: string; name: string; departmentId: string | null }[]>;
```

#### `assignTeamDepartment`

Points one team at a department, or clears it; false when no such team (main `department.service.ts:320-330`).

```typescript
assignTeamDepartment(input: { organizationId: string; teamId: string; departmentId: string | null; }): Promise<boolean>;
```

#### `getInvitedMemberIds`

The organization's members and which of them an invitation brought; explains, never grants.

```typescript
getInvitedMemberIds(input: Readonly<{ organizationId: string }>): Promise<OrganizationInvitedMemberIds>;
```

#### `findAdministrators`

Every administrator who can still sign in, with what to call them. Asked by a peer choosing somebody for a decision of an administrator's weight — a way back in, today — which an id on its own cannot be made.

```typescript
findAdministrators(input: Readonly<{ organizationId: string }>): Promise<OrganizationAdministrator[]>;
```

#### `findUserOrgRoleByTeamId`

```typescript
findUserOrgRoleByTeamId(input: Readonly<{ userId: string; teamId: string }>): Promise<OrganizationUserRole | null>;
```

#### `findPrimaryIntent`

```typescript
findPrimaryIntent(organizationId: string): Promise<OrganizationIntent | null>;
```

#### `ensurePersonalWorkspace`

```typescript
ensurePersonalWorkspace(input: PersonalWorkspaceInput): Promise<EnsuredPersonalWorkspace>;
```

#### `ensurePersonalWorkspace`

```typescript
ensurePersonalWorkspace(input: Omit<PersonalWorkspaceInput, "userId">, by: OrganizationCaller): Promise<EnsuredPersonalWorkspace>;
```

#### `getPersonalWorkspace`

Throws `TeamNotFoundError` when the caller has no personal workspace in this organization.

```typescript
getPersonalWorkspace(input: FindPersonalWorkspaceInput): Promise<PersonalWorkspace>;
```

#### `getPersonalWorkspace`

```typescript
getPersonalWorkspace(input: Omit<FindPersonalWorkspaceInput, "userId">, by: OrganizationCaller): Promise<PersonalWorkspace>;
```

#### `updateTeamMemberRole`

```typescript
updateTeamMemberRole(input: Readonly<{ teamId: string; userId: string; role: string; customRoleId?: string }>, by: OrganizationCaller): Promise<void>;
```

#### `changeMemberRole`

```typescript
changeMemberRole(input: Readonly<{ organizationId: string; userId: string; role: OrganizationUserRole; teamRoleUpdates?: { teamId: string; userId: string; role: string; customRoleId?: string }[]; planUser?: { id: string; name?: string | null; email?: string | null }; }>, by: OrganizationCaller | null): Promise<{ teamsLeftWithoutAdmin: { id: string; name: string }[] }>;
```

#### `changeMemberRoleWithSeat`

A role change that needs one more full seat: refused by name before any charge when the change itself is refused, then the seat is bought and the role written (role-change-seat.feature).

```typescript
changeMemberRoleWithSeat(input: Readonly<ChangeMemberRoleWithSeatInput>, by: OrganizationCaller): Promise<MemberRoleWithSeatResult>;
```

#### `completeSeatRoleChange`

Applies a change waiting on its seat payment once that is paid; idempotent.

```typescript
completeSeatRoleChange(input: Readonly<{ organizationId: string; changeId: string }>): Promise<SeatRoleChangeOutcome>;
```

#### `pendingSeatRoleChange`

The member's latest change waiting on a seat payment, or null.

```typescript
pendingSeatRoleChange(input: Readonly<{ organizationId: string; userId: string }>): Promise<PendingSeatRoleChange>;
```

#### `recordBlockedRoleChange`

Keeps a seat role change the offer refused for two live subscriptions, for its admin.

```typescript
recordBlockedRoleChange(input: Readonly<{ organizationId: string; userId: string; role: OrganizationUserRole }>, by: OrganizationCaller): Promise<{ recorded: boolean }>;
```

#### `getAuditLogs`

```typescript
getAuditLogs(input: Readonly<{ organizationId: string; projectId?: string; userId?: string; pageOffset: number; pageSize: number; action?: string; startDate?: number; endDate?: number; targetKind?: string; targetId?: string; }>): Promise<{ auditLogs: EnrichedAuditLog[]; totalCount: number }>;
```

#### `getBillingProfile`

```typescript
getBillingProfile(input: GetOrganizationBillingProfileInput): Promise<OrganizationBillingProfile>;
```

#### `getWithAdministrators`

Main's `findWithAdmins`, for the usage-limit mails; throws `OrganizationNotFoundError`.

```typescript
getWithAdministrators(input: Readonly<{ organizationId: string }>): Promise<OrganizationWithAdministrators>;
```

#### `findSupportContact`

The support contact set in settings, else the longest-seated enabled administrator's email.

```typescript
findSupportContact(input: Readonly<{ organizationId: string }>): Promise<string | null>;
```

#### `getTeam`

```typescript
getTeam(input: GetOrganizationTeamInput): Promise<OrganizationTeam>;
```

#### `findPersonalTeamOwners`

Main `personal-team-scope.ts:78-81`: the personal teams among the ids, archived too.

```typescript
findPersonalTeamOwners(input: Readonly<{ organizationId: string; teamIds: readonly string[] }>): Promise<{ teamId: string; ownerUserId: string | null }[]>;
```

#### `createTeam`

```typescript
createTeam(input: CreateOrganizationTeamInput): Promise<OrganizationTeam>;
```

#### `addTeamMember`

```typescript
addTeamMember(input: AddOrganizationTeamMemberInput): Promise<void>;
```

#### `getTeamById`

```typescript
getTeamById(input: GetOrganizationTeamByIdInput): Promise<OrganizationTeam>;
```

#### `getTeamBySlugForMember`

```typescript
getTeamBySlugForMember(input: Omit<GetOrganizationTeamBySlugForMemberInput, "userId">, by: OrganizationCaller): Promise<OrganizationTeam>;
```

#### `getTeamWithMembers`

```typescript
getTeamWithMembers(input: Omit<GetOrganizationTeamWithMembersInput, "callerUserId">, by: OrganizationCaller): Promise<OrganizationTeamWithMembers>;
```

#### `listTeamsWithMembers`

```typescript
listTeamsWithMembers(input: Omit<ListOrganizationTeamsWithMembersInput, "callerUserId">, by: OrganizationCaller): Promise<OrganizationTeamWithMembers[]>;
```

#### `listTeamAccess`

```typescript
listTeamAccess(input: ListOrganizationTeamAccessInput): Promise<OrganizationTeamAccess[]>;
```

#### `createTeamWithMembers`

```typescript
createTeamWithMembers(input: Omit<CreateOrganizationTeamWithMembersInput, "actor" | "caller">, by: OrganizationCaller): Promise<OrganizationTeam>;
```

#### `updateTeamWithMembers`

```typescript
updateTeamWithMembers(input: Omit<UpdateOrganizationTeamWithMembersInput, "actor" | "caller">, by: OrganizationCaller): Promise<void>;
```

#### `archiveTeam`

```typescript
archiveTeam(input: GetOrganizationTeamInput): Promise<OrganizationTeam>;
```

#### `removeTeamMember`

```typescript
removeTeamMember(input: Omit<RemoveOrganizationTeamMemberInput, "actor">, by: OrganizationCaller): Promise<void>;
```

#### `listGroups`

```typescript
listGroups(input: ListOrganizationGroupsInput): Promise<OrganizationGroupPage>;
```

#### `getGroup`

```typescript
getGroup(input: GetOrganizationGroupInput): Promise<OrganizationGroupDetails>;
```

#### `listGroupsForMember`

```typescript
listGroupsForMember(input: ListMemberOrganizationGroupsInput): Promise<OrganizationGroupSummary[]>;
```

#### `listGroupIdsForMember`

Only the ids of a member's groups: one membership read, no access grants.

```typescript
listGroupIdsForMember(input: ListMemberOrganizationGroupsInput): Promise<string[]>;
```

#### `createGroup`

```typescript
createGroup(input: Omit<CreateOrganizationGroupInput, "actor" | "caller">, by: OrganizationCaller): Promise<OrganizationGroup>;
```

#### `renameGroup`

```typescript
renameGroup(input: RenameOrganizationGroupInput): Promise<OrganizationGroup>;
```

#### `deleteGroup`

```typescript
deleteGroup(input: Omit<DeleteOrganizationGroupInput, "actor">, by: OrganizationCaller): Promise<void>;
```

#### `addGroupMember`

```typescript
addGroupMember(input: ChangeOrganizationGroupMemberInput, by: OrganizationCaller): Promise<void>;
```

#### `removeGroupMember`

```typescript
removeGroupMember(input: ChangeOrganizationGroupMemberInput): Promise<void>;
```

#### `listGroupBindings`

```typescript
listGroupBindings(input: GetOrganizationGroupInput): Promise<OrganizationGroupGrant[]>;
```

#### `addGroupGrant`

```typescript
addGroupGrant(input: Omit<AddOrganizationGroupGrantInput, "actor" | "caller">, by: OrganizationCaller): Promise<OrganizationGroupGrant>;
```

#### `removeGroupGrant`

```typescript
removeGroupGrant(input: Omit<RemoveOrganizationGroupGrantInput, "actor">, by: OrganizationCaller): Promise<void>;
```

#### `applyGroupEdits`

```typescript
applyGroupEdits(input: Omit<ApplyOrganizationGroupEditsInput, "actor" | "caller">, by: OrganizationCaller): Promise<void>;
```

#### `resolveBindingScopeNames`

```typescript
resolveBindingScopeNames(input: Readonly<{ organizationId: string; bindings: readonly OrganizationGroupGrant[] }>): Promise<ReadonlyMap<string, string>>;
```

#### `getPersonalWorkspaceFeatures`

```typescript
getPersonalWorkspaceFeatures(input: Omit<PersonalWorkspaceFeaturesInput, "callerUserId">, by: OrganizationCaller): Promise<PersonalFeatures>;
```

#### `enableAllPersonalWorkspaceFeatures`

```typescript
enableAllPersonalWorkspaceFeatures(input: Omit<PersonalWorkspaceFeaturesInput, "callerUserId">, by: OrganizationCaller): Promise<PersonalFeatures>;
```

#### `disableAllPersonalWorkspaceFeatures`

```typescript
disableAllPersonalWorkspaceFeatures(input: Omit<PersonalWorkspaceFeaturesInput, "callerUserId">, by: OrganizationCaller): Promise<PersonalFeatures>;
```

#### `listVisibleOrganizations`

Every organization the caller can reach, redacted for them.

```typescript
listVisibleOrganizations(input: Readonly<{ isDemo: boolean }>, by: OrganizationCaller): Promise<FullyLoadedOrganization[]>;
```

#### `getScopeGraph`

The caller's scope graph, narrowed; the tRPC host versions it.

```typescript
getScopeGraph(by: OrganizationCaller): Promise<ScopeGraphOrganization[]>;
```

#### `getOrganizationWithMembersForPicker`

One organization with its members, addresses redacted for a non-administrator.

```typescript
getOrganizationWithMembersForPicker(input: Readonly<{ organizationId: string; includeDeactivated: boolean }>, by: OrganizationCaller): Promise<OrganizationWithMembersAndTheirTeams>;
```

#### `getDirectoryCounts`

The Directory's tab badges: how many of each, never the lists.

```typescript
getDirectoryCounts(input: Readonly<{ organizationId: string }>): Promise<OrganizationDirectoryCounts>;
```

#### `getMemberOrRefuse`

One member's full record, refused by name where there is none.

```typescript
getMemberOrRefuse(input: Readonly<{ organizationId: string; userId: string }>, by: OrganizationCaller): Promise<OrganizationMemberWithUser>;
```

#### `createInvitations`

```typescript
createInvitations(input: OrganizationApiCreateInvitationsInput, by: OrganizationCaller): Promise<OrganizationInviteCreated[]>;
```

#### `revokeInvitation`

```typescript
revokeInvitation(input: OrganizationApiInviteScope): Promise<void>;
```

#### `resendInvitation`

```typescript
resendInvitation(input: OrganizationApiInviteScope): Promise<OrganizationInviteResent>;
```

#### `extendInvitation`

A fresh expiry on the same code, and nothing mailed: the link already sent works again.

```typescript
extendInvitation(input: OrganizationApiInviteScope): Promise<OrganizationInviteExtended>;
```

#### `listPendingInvitations`

```typescript
listPendingInvitations(input: Readonly<{ organizationId: string }>): Promise<OrganizationListedInvite[]>;
```

#### `acceptInvitation`

```typescript
acceptInvitation(input: Readonly<{ inviteCode: string; humanCheck: OrganizationHumanCheck }>, by: OrganizationCaller): Promise<OrganizationInviteAccepted>;
```

#### `getInviteLanding`

The invitation behind a code, for whoever holds it. Missing and revoked both throw `InviteNotFoundError`, so a guessed code learns nothing; expired throws `InviteExpiredError`.

```typescript
getInviteLanding(input: Readonly<{ inviteCode: string }>): Promise<InviteLanding>;
```

#### `requestFreshInvite`

Tells an expired invitation's admins somebody is waiting; mints nothing (D11).

```typescript
requestFreshInvite(input: Readonly<{ inviteCode: string }>): Promise<void>;
```

#### `applyPendingInvite`

Applies the PENDING invitation this address already holds here, for a caller that never saw an invitation code. Its role and team assignments replace a default membership entirely.

```typescript
applyPendingInvite(input: Readonly<{ userId: string; organizationId: string; email: string }>): Promise<OrganizationPendingInviteApplied>;
```

#### `checkInvitesWithinCaller`

Refuses, writing nothing, invitations to an address that is already a member (`already_organization_member`) or that would confer more than `by` holds: the check {@link createPaymentPendingInvites} makes, for a caller that must ask before its own write.

```typescript
checkInvitesWithinCaller(input: Readonly<{ organizationId: string; invites: readonly Readonly<{ email: string; role: OrganizationUserRole; teamIds: string }>[]; }>, by: OrganizationCaller): Promise<void>;
```

#### `createSeatCheckoutWithInvites`

Bounds the invitations by `by`, opens billing's seat checkout, then holds them payment pending against the subscription it opened (C2 A, Round 50). Refuses `grant_exceeds_caller_permissions` before any checkout opens.

```typescript
createSeatCheckoutWithInvites(input: OrganizationApiSeatCheckoutInput, by: OrganizationCaller): Promise<OrganizationSeatCheckoutRedirect>;
```

#### `createPaymentPendingInvites`

Holds a seat checkout's invitations until it is paid, as main's billing did; an address that already holds an open invitation here is skipped. `by` is who invited: nobody is invited to more than they hold (checked before storing; acceptance after payment is `system`).

```typescript
createPaymentPendingInvites(input: Readonly<{ organizationId: string; subscriptionId: string; invites: readonly Readonly<{ email: string; role: OrganizationUserRole; teamIds: string }>[]; }>, by: OrganizationCaller): Promise<void>;
```

#### `countMemberSeats`

The seats an organization holds: full and lite members, live invitations included, disabled memberships excluded. The one count a licence and a plan read.

```typescript
countMemberSeats(input: Readonly<{ organizationId: string }>): Promise<OrganizationMemberSeats>;
```

#### `findSeatOccupantsSince`

The people who held a seat since `since`: today's full-seat members, and everyone removed or disabled since then. Read by the Ops seat sharing check.

```typescript
findSeatOccupantsSince(input: Readonly<{ organizationId: string; since: number }>): Promise<OrganizationSeatOccupants>;
```

#### `getSeatPeak`

The most full and Lite Member seats held at once in each month, beside the plan's caps (ADR-002). For our own team on the ops console; `counted: false` until counting opened.

```typescript
getSeatPeak(input: Readonly<{ organizationId: string }>): Promise<OrganizationSeatPeak>;
```

#### `findBannedEmailDomains`

Every email domain a platform operator banned from signing up, newest first (ADR-218).

```typescript
findBannedEmailDomains(): Promise<BannedEmailDomain[]>;
```

#### `findListedBannedEmailDomains`

Which of these stored domain names are banned now: one indexed read, no operator lookup.

```typescript
findListedBannedEmailDomains(input: Readonly<{ domains: readonly string[] }>): Promise<string[]>;
```

#### `banEmailDomains`

Bans 1 to 25 domains from signing up; each bans its subdomains too. By default all or none; `onListed: "skip"` leaves a listed domain as it is and answers only the rows it wrote.

```typescript
banEmailDomains(input: Readonly<{ domains: readonly string[]; reason: string | null; by: BanEmailDomainsActor; onListed?: BannedEmailDomainOnListed; }>): Promise<BannedEmailDomain[]>;
```

#### `unbanEmailDomain`

Lets a banned domain sign up again; never reached by an agent (ADR-218, decision 6).

```typescript
unbanEmailDomain(input: Readonly<{ domain: string }>): Promise<void>;
```

#### `findPlusAddressDomains`

The domains that allow plus-addressed sign-ups, newest first, and whether the rule applies.

```typescript
findPlusAddressDomains(): Promise<PlusAddressDomainsOverview>;
```

#### `findListedPlusAddressDomains`

Which of these stored domain names are on the allowlist now: one indexed read.

```typescript
findListedPlusAddressDomains(input: Readonly<{ domains: readonly string[] }>): Promise<string[]>;
```

#### `changePlusAddressDomains`

Allows or removes 1 to 25 domains (ADR-221). An operator's signed change claims its nonce once, then is all or none; an agent's skips a domain already in that state and names it.

```typescript
changePlusAddressDomains(input: Readonly<{ change: PlusAddressChange; domains: readonly string[]; reason: string | null; by: PlusAddressDomainsActor; }>): Promise<PlusAddressDomainsChanged>;
```

#### `checkLimit`

Whether one more of a limited resource fits the organization's plan, for this caller.

```typescript
checkLimit(input: Readonly<{ organizationId: string; limitType: LimitType }>, by: OrganizationCaller): Promise<LimitCheckResult>;
```

#### `checkAllLimits`

Every enforced limit at once, keyed by limit type.

```typescript
checkAllLimits(input: Readonly<{ organizationId: string }>, by: OrganizationCaller): Promise<Record<LimitType, LimitCheckResult>>;
```

#### `reportLimitBlocked`

A client pre-check refused somebody: re-checked, so a fabricated report raises nothing.

```typescript
reportLimitBlocked(input: Readonly<{ organizationId: string; limitType: LimitType }>, by: OrganizationCaller): Promise<void>;
```

#### `changeTeamMemberRole`

One team-role change, with the personal-team, plan and seat guards.

```typescript
changeTeamMemberRole(input: OrganizationApiUpdateTeamMemberRoleInput, by: OrganizationCaller): Promise<void>;
```

#### `readAuditLogs`

The audit trail, once the plan and the project filter have been cleared.

```typescript
readAuditLogs(input: Readonly<{ organizationId: string; projectId?: string; userId?: string; pageOffset: number; pageSize: number; action?: string; startDate?: number; endDate?: number; targetKind?: string; targetId?: string; }>, by: OrganizationCaller): Promise<{ auditLogs: EnrichedAuditLog[]; totalCount: number }>;
```

#### `getPersonalProjectLooks`

Who looked inside the caller's own personal project (ADR-272); refused to anyone else.

```typescript
getPersonalProjectLooks(input: Readonly<{ organizationId: string; projectId: string }>, by: OrganizationCaller): Promise<PersonalProjectLooks>;
```

#### `listTeamsWithProjects`

```typescript
listTeamsWithProjects(input: Readonly<{ organizationId: string }>, by: OrganizationCaller): Promise<TeamWithProjects[]>;
```

#### `listTeamAccessMatrix`

```typescript
listTeamAccessMatrix(input: Readonly<{ organizationId: string }>, by: OrganizationCaller): Promise<OrganizationTeamAccess[]>;
```

#### `getTeamWithProjects`

```typescript
getTeamWithProjects(input: Readonly<{ organizationId: string; slug: string }>, by: OrganizationCaller): Promise<TeamWithProjects>;
```

#### `updateTeamMembers`

```typescript
updateTeamMembers(input: Omit<UpdateOrganizationTeamWithMembersInput, "actor" | "caller">, by: OrganizationCaller): Promise<void>;
```

#### `createTeamWithGatedMembers`

```typescript
createTeamWithGatedMembers(input: Omit<CreateOrganizationTeamWithMembersInput, "actor" | "caller">, by: OrganizationCaller): Promise<OrganizationTeam>;
```

#### `archiveTeamById`

```typescript
archiveTeamById(input: Readonly<{ teamId: string }>): Promise<void>;
```

#### `removeTeamMemberById`

```typescript
removeTeamMemberById(input: Readonly<{ teamId: string; userId: string }>, by: OrganizationCaller): Promise<void>;
```

#### `listGroupsWithScopeNames`

```typescript
listGroupsWithScopeNames(input: Readonly<{ organizationId: string }>): Promise<GroupListItem[]>;
```

#### `getGroupWithScopeNames`

```typescript
getGroupWithScopeNames(input: GetOrganizationGroupInput): Promise<GroupDetail>;
```

#### `createLicensedGroup`

```typescript
createLicensedGroup(input: Omit<CreateOrganizationGroupInput, "actor" | "caller">, by: OrganizationCaller): Promise<OrganizationGroup>;
```

#### `listMemberGroupsWithScopeNames`

```typescript
listMemberGroupsWithScopeNames(input: ListMemberOrganizationGroupsInput): Promise<GroupMembershipView[]>;
```

#### `initializeOrganization`

```typescript
initializeOrganization(input: OnboardingInitializeOrganizationInput, by: OrganizationCaller): Promise<Omit<OrganizationInitialized, "projectSlug">>;
```

#### `recordIntegrationMethod`

```typescript
recordIntegrationMethod(input: Readonly<{ userId: string; selection: string }>): void;
```

#### `readPersonalWorkspaceFeatures`

```typescript
readPersonalWorkspaceFeatures(input: Readonly<{ projectId: string }>, by: OrganizationCaller): Promise<PersonalFeatures>;
```

#### `enablePersonalWorkspaceFeatures`

```typescript
enablePersonalWorkspaceFeatures(input: Readonly<{ projectId: string }>, by: OrganizationCaller): Promise<PersonalFeatures>;
```

#### `disablePersonalWorkspaceFeatures`

```typescript
disablePersonalWorkspaceFeatures(input: Readonly<{ projectId: string }>, by: OrganizationCaller): Promise<PersonalFeatures>;
```

#### `countUsage`

The usage report's figures (ADR-156, section 10).

```typescript
countUsage(input: { organizationIds: readonly string[] }): Promise<OrganizationUsageCount>;
```

#### `listAllIds`

Organization ids on this install ordered by id, a page at a time for fleet-wide scans. No limit reads them all; `next` is null on the last page.

```typescript
listAllIds(input?: OrganizationIdPageInput): Promise<OrganizationIdPage>;
```

#### `searchForOperators`

Organizations whose name, slug or id holds the query; system organizations left out.

```typescript
searchForOperators(input: Readonly<{ query: string; limit: number }>): Promise<OrganizationOperatorSummary[]>;
```

#### `findForOperators`

The same summaries for these ids; an id with no organization is left out.

```typescript
findForOperators(input: Readonly<{ organizationIds: readonly string[] }>): Promise<OrganizationOperatorSummary[]>;
```

#### `getOpsSnapshot`

One organization for a staff investigation: ids, counts and its creation time, never a name, slug or address (ADR-202, ops functions). Throws `OrganizationNotFoundError`.

```typescript
getOpsSnapshot(input: Readonly<{ organizationId: string }>): Promise<OrganizationOpsSnapshot>;
```

#### `findInviteFacts`

Every invitation of one organization, whatever its status, newest first, as ids, flags and times: never an address, a code or a link (ADR-202, ops functions). Empty when none.

```typescript
findInviteFacts(input: Readonly<{ organizationId: string }>): Promise<OrganizationInviteFact[]>;
```

## REST transport

### `groupsRest`

|             |                                      |
| ----------- | ------------------------------------ |
| Declared at | `src/transport/group.rest.ts:48`     |
| Base URL    | `/api/groups`, twin `/api/v1/groups` |
| Addressing  | dated                                |
| Credential  | organization                         |
| Versions    | `2026-08-07`                         |

#### `GET /` · `getApiGroups`

List all groups for the organization

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:53`.

Answers at `/api/groups`, `/api/v1/groups`; also, undocumented, `/api/groups/2026-08-07`, `/api/v1/groups/2026-08-07`, `/api/groups/latest`, `/api/v1/groups/latest`.

```typescript
// Query: organizationGroupRestListQuerySchema, ../contract/src/features/group/group.rest.ts:136
interface Query {
  page?: number;
  limit?: number;
}
type Response = z.infer<typeof organizationGroupRestPageSchema>; // ../contract/src/features/group/group.rest.ts:51
```

#### `POST /` · `postApiGroups`

Create a new group

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:81`.

Answers at `/api/groups`, `/api/v1/groups`; also, undocumented, `/api/groups/2026-08-07`, `/api/v1/groups/2026-08-07`, `/api/groups/latest`, `/api/v1/groups/latest`.

```typescript
// Body: organizationGroupRestCreateSchema, ../contract/src/features/group/group.rest.ts:148
interface Body {
  name: string;
  bindings?: {
    role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
    customRoleId?: string;
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
  memberIds?: string[];
}
// Response: organizationGroupRestCreatedSchema, ../contract/src/features/group/group.rest.ts:63
interface Response {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  createdAt: unknown;
}
```

#### `GET /:groupId` · `getApiGroupsById`

Get a group with members and bindings

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:111`.

Answers at `/api/groups/:groupId`, `/api/v1/groups/:groupId`; also, undocumented, `/api/groups/2026-08-07/:groupId`, `/api/v1/groups/2026-08-07/:groupId`, `/api/groups/latest/:groupId`, `/api/v1/groups/latest/:groupId`.

```typescript
// Params: organizationGroupRestParamsSchema, ../contract/src/features/group/group.rest.ts:175
interface Params {
  groupId: string;
}
type Response = z.infer<typeof organizationGroupRestDetailsSchema>; // ../contract/src/features/group/group.rest.ts:88
```

#### `PATCH /:groupId` · `patchApiGroupsById`

Rename a group

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:131`.

Answers at `/api/groups/:groupId`, `/api/v1/groups/:groupId`; also, undocumented, `/api/groups/2026-08-07/:groupId`, `/api/v1/groups/2026-08-07/:groupId`, `/api/groups/latest/:groupId`, `/api/v1/groups/latest/:groupId`.

```typescript
type Params = z.infer<typeof organizationGroupRestParamsSchema>; // ../contract/src/features/group/group.rest.ts:175
// Body: organizationGroupRestRenameSchema, ../contract/src/features/group/group.rest.ts:158
interface Body {
  name: string;
}
// Response: organizationGroupRestRenamedSchema, ../contract/src/features/group/group.rest.ts:75
interface Response {
  id: string;
  name: string;
  slug: string;
}
```

#### `DELETE /:groupId` · `deleteApiGroupsById`

Delete a group

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:150`.

Answers at `/api/groups/:groupId`, `/api/v1/groups/:groupId`; also, undocumented, `/api/groups/2026-08-07/:groupId`, `/api/v1/groups/2026-08-07/:groupId`, `/api/groups/latest/:groupId`, `/api/v1/groups/latest/:groupId`.

```typescript
type Params = z.infer<typeof organizationGroupRestParamsSchema>; // ../contract/src/features/group/group.rest.ts:175
// Response: organizationRestSuccessSchema, ../contract/src/features/group/group.rest.ts:125
interface Response {
  success: boolean;
}
```

#### `GET /:groupId/members` · `getApiGroupsByIdMembers`

List members of a group

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:168`.

Answers at `/api/groups/:groupId/members`, `/api/v1/groups/:groupId/members`; also, undocumented, `/api/groups/2026-08-07/:groupId/members`, `/api/v1/groups/2026-08-07/:groupId/members`, `/api/groups/latest/:groupId/members`, `/api/v1/groups/latest/:groupId/members`.

```typescript
type Params = z.infer<typeof organizationGroupRestParamsSchema>; // ../contract/src/features/group/group.rest.ts:175
// Response: organizationGroupRestMemberListSchema, ../contract/src/features/group/group.rest.ts:98
interface Response {
  data: {
    userId: string;
    name: string | null;
    email: string | null;
  }[];
}
```

#### `POST /:groupId/members` · `postApiGroupsByIdMembers`

Add a member to a group

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:180`.

Answers at `/api/groups/:groupId/members`, `/api/v1/groups/:groupId/members`; also, undocumented, `/api/groups/2026-08-07/:groupId/members`, `/api/v1/groups/2026-08-07/:groupId/members`, `/api/groups/latest/:groupId/members`, `/api/v1/groups/latest/:groupId/members`.

```typescript
type Params = z.infer<typeof organizationGroupRestParamsSchema>; // ../contract/src/features/group/group.rest.ts:175
// Body: organizationGroupRestAddMemberSchema, ../contract/src/features/group/group.rest.ts:168
interface Body {
  userId: string;
}
type Response = z.infer<typeof organizationRestSuccessSchema>; // ../contract/src/features/group/group.rest.ts:125
```

#### `DELETE /:groupId/members/:userId` · `deleteApiGroupsByIdMembersByUserId`

Remove a member from a group

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:200`.

Answers at `/api/groups/:groupId/members/:userId`, `/api/v1/groups/:groupId/members/:userId`; also, undocumented, `/api/groups/2026-08-07/:groupId/members/:userId`, `/api/v1/groups/2026-08-07/:groupId/members/:userId`, `/api/groups/latest/:groupId/members/:userId`, `/api/v1/groups/latest/:groupId/members/:userId`.

```typescript
// Params: organizationGroupRestMemberParamsSchema, ../contract/src/features/group/group.rest.ts:185
interface Params {
  groupId: string;
  userId: string;
}
type Response = z.infer<typeof organizationRestSuccessSchema>; // ../contract/src/features/group/group.rest.ts:125
```

#### `GET /:groupId/bindings` · `getApiGroupsByIdBindings`

List role bindings for a group

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:218`.

Answers at `/api/groups/:groupId/bindings`, `/api/v1/groups/:groupId/bindings`; also, undocumented, `/api/groups/2026-08-07/:groupId/bindings`, `/api/v1/groups/2026-08-07/:groupId/bindings`, `/api/groups/latest/:groupId/bindings`, `/api/v1/groups/latest/:groupId/bindings`.

```typescript
type Params = z.infer<typeof organizationGroupRestParamsSchema>; // ../contract/src/features/group/group.rest.ts:175
// Response: organizationGroupRestBindingListSchema, ../contract/src/features/group/group.rest.ts:107
interface Response {
  data: {
    id: string;
    role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
    customRoleId: string | null;
    customRoleName: string | null;
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
}
```

#### `POST /:groupId/bindings` · `postApiGroupsByIdBindings`

Add a role binding to a group

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:233`.

Answers at `/api/groups/:groupId/bindings`, `/api/v1/groups/:groupId/bindings`; also, undocumented, `/api/groups/2026-08-07/:groupId/bindings`, `/api/v1/groups/2026-08-07/:groupId/bindings`, `/api/groups/latest/:groupId/bindings`, `/api/v1/groups/latest/:groupId/bindings`.

```typescript
type Params = z.infer<typeof organizationGroupRestParamsSchema>; // ../contract/src/features/group/group.rest.ts:175
// Body: organizationGroupGrantInputSchema, ../contract/src/features/group/group.ts:115
interface Body {
  role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
  customRoleId?: string;
  scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
  scopeId: string;
}
// Response: organizationGroupRestBindingSchema, ../contract/src/features/group/group.rest.ts:117
interface Response {
  id: string;
  role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
  scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
  scopeId: string;
}
```

#### `DELETE /:groupId/bindings/:bindingId` · `deleteApiGroupsByIdBindingsByBindingId`

Remove a role binding from a group

Permission `organization:manage`. Entitlement `enterprise` (feature `GROUPS`). Declared at `src/transport/group.rest.ts:259`.

Answers at `/api/groups/:groupId/bindings/:bindingId`, `/api/v1/groups/:groupId/bindings/:bindingId`; also, undocumented, `/api/groups/2026-08-07/:groupId/bindings/:bindingId`, `/api/v1/groups/2026-08-07/:groupId/bindings/:bindingId`, `/api/groups/latest/:groupId/bindings/:bindingId`, `/api/v1/groups/latest/:groupId/bindings/:bindingId`.

```typescript
// Params: organizationGroupRestBindingParamsSchema, ../contract/src/features/group/group.rest.ts:195
interface Params {
  groupId: string;
  bindingId: string;
}
type Response = z.infer<typeof organizationRestSuccessSchema>; // ../contract/src/features/group/group.rest.ts:125
```

### `organizationManagementRest`

|             |                                                     |
| ----------- | --------------------------------------------------- |
| Declared at | `src/transport/organization-management.rest.ts:159` |
| Base URL    | `/api/organization`, twin `/api/v1/organization`    |
| Addressing  | dated                                               |
| Credential  | organization                                        |
| Versions    | `2026-08-07`                                        |

#### `GET /` · `getOrganization`

Read the organization profile: name, slug, support contact, presence and trace sharing settings, the seat new directory members land on, and the S3 storage shape. The single sign-on fields and the S3 secret are never returned.

Permission `organization:view`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:164`.

Answers at `/api/organization`, `/api/v1/organization`; also, undocumented, `/api/organization/2026-08-07`, `/api/v1/organization/2026-08-07`, `/api/organization/latest`, `/api/v1/organization/latest`.

```typescript
type Response = z.infer<typeof organizationManagementRestSettingsSchema>; // ../contract/src/organization-management.rest.ts:18
```

#### `PATCH /` · `updateOrganization`

Update the organization profile. Partial: only the fields present are written, and the response is exactly what a subsequent GET returns.

Permission `organization:manage`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:175`.

Answers at `/api/organization`, `/api/v1/organization`; also, undocumented, `/api/organization/2026-08-07`, `/api/v1/organization/2026-08-07`, `/api/organization/latest`, `/api/v1/organization/latest`.

```typescript
// Body: organizationManagementRestUpdateSchema, ../contract/src/organization-management.rest.ts:38
interface Body {
  name?: string;
  supportContact?: string | null;
  presenceEnabled?: boolean;
  traceSharingEnabled?: boolean;
  primaryIntent?: "AGENT_GOVERNANCE" | "LLM_OPS" | null;
  directorySeat?: "FULL" | "LITE";
  s3Endpoint?: string | null;
  s3AccessKeyId?: string | null;
  s3SecretAccessKey?: string | null;
  s3Bucket?: string | null;
}
type Response = z.infer<typeof organizationManagementRestSettingsSchema>; // ../contract/src/organization-management.rest.ts:18
```

#### `GET /members` · `listOrganizationMembers`

List the organization's members with their organization role and disabled status. Disabled members are included only when includeDisabled=true.

Permission `organization:view`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:193`.

Answers at `/api/organization/members`, `/api/v1/organization/members`; also, undocumented, `/api/organization/2026-08-07/members`, `/api/v1/organization/2026-08-07/members`, `/api/organization/latest/members`, `/api/v1/organization/latest/members`.

```typescript
// Query: organizationManagementRestListMembersQuerySchema, ../contract/src/organization-management.rest.ts:255
interface Query {
  includeDisabled?: "true" | "false";
  offset?: number;
  limit?: number;
}
type Response = z.infer<typeof organizationManagementRestMemberListSchema>; // ../contract/src/organization-management.rest.ts:121
```

#### `GET /members/:userId` · `getOrganizationMember`

Read one member, including the teams they reach through team-scoped role bindings. Personal workspaces are not listed: they are not access an administrator manages.

Permission `organization:view`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:214`.

Answers at `/api/organization/members/:userId`, `/api/v1/organization/members/:userId`; also, undocumented, `/api/organization/2026-08-07/members/:userId`, `/api/v1/organization/2026-08-07/members/:userId`, `/api/organization/latest/members/:userId`, `/api/v1/organization/latest/members/:userId`.

```typescript
// Params: organizationManagementRestUserIdParamsSchema, ../contract/src/organization-management.rest.ts:264
interface Params {
  userId: string;
}
type Response = z.infer<typeof organizationManagementRestMemberWithTeamsSchema>; // ../contract/src/organization-management.rest.ts:100
```

#### `GET /members/:userId/access` · `getOrganizationMemberAccess`

The member's full access breakdown: organization role, group memberships with their bindings, and direct bindings, each with the permissions it grants and the scope it grants them on.

Permission `organization:manage`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:236`.

Answers at `/api/organization/members/:userId/access`, `/api/v1/organization/members/:userId/access`; also, undocumented, `/api/organization/2026-08-07/members/:userId/access`, `/api/v1/organization/2026-08-07/members/:userId/access`, `/api/organization/latest/members/:userId/access`, `/api/v1/organization/latest/members/:userId/access`.

```typescript
type Params = z.infer<typeof organizationManagementRestUserIdParamsSchema>; // ../contract/src/organization-management.rest.ts:264
type Response = z.infer<typeof organizationManagementRestAccessBreakdownSchema>; // ../contract/src/organization-management.rest.ts:157
```

#### `PATCH /members/:userId` · `updateOrganizationMember`

Change a member's organization role, or disable / re-enable their membership. Send exactly one of role or disabled. Re-enabling consumes a seat, so it is checked against the plan.

Permission `organization:manage`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:260`.

Answers at `/api/organization/members/:userId`, `/api/v1/organization/members/:userId`; also, undocumented, `/api/organization/2026-08-07/members/:userId`, `/api/v1/organization/2026-08-07/members/:userId`, `/api/organization/latest/members/:userId`, `/api/v1/organization/latest/members/:userId`.

```typescript
type Params = z.infer<typeof organizationManagementRestUserIdParamsSchema>; // ../contract/src/organization-management.rest.ts:264
// Body: organizationManagementRestUpdateMemberSchema, ../contract/src/organization-management.rest.ts:90
interface Body {
  role?: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";
  disabled?: boolean;
}
type Response = z.infer<typeof organizationManagementRestUpdatedMemberSchema>; // ../contract/src/organization-management.rest.ts:110
```

#### `DELETE /members/:userId` · `removeOrganizationMember`

Remove a member from the organization and every team in it. The member the credential acts as cannot remove themselves.

Permission `organization:manage`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:288`.

Answers at `/api/organization/members/:userId`, `/api/v1/organization/members/:userId`; also, undocumented, `/api/organization/2026-08-07/members/:userId`, `/api/v1/organization/2026-08-07/members/:userId`, `/api/organization/latest/members/:userId`, `/api/v1/organization/latest/members/:userId`.

```typescript
type Params = z.infer<typeof organizationManagementRestUserIdParamsSchema>; // ../contract/src/organization-management.rest.ts:264
// Response: organizationManagementRestSuccessSchema, ../contract/src/organization-management.rest.ts:279
interface Response {
  success: true;
}
```

#### `GET /invites` · `listOrganizationInvites`

List pending invites. Each carries its invite code and acceptance link, because a provisioning run with no email provider still has to hand the person something to open.

Permission `organization:manage`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:306`.

Answers at `/api/organization/invites`, `/api/v1/organization/invites`; also, undocumented, `/api/organization/2026-08-07/invites`, `/api/v1/organization/2026-08-07/invites`, `/api/organization/latest/invites`, `/api/v1/organization/latest/invites`.

```typescript
type Response = z.infer<typeof organizationManagementRestInviteListSchema>; // ../contract/src/organization-management.rest.ts:241
```

#### `POST /invites` · `createOrganizationInvites`

Create up to 50 invites in one batch, each with team assignments that may carry a custom role. Validation is strict: a team or custom role that cannot be assigned refuses the batch rather than silently granting less than was asked. emailNotSent reports, per invite, whether the invite email could be delivered.

Permission `organization:manage`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:321`.

Answers at `/api/organization/invites`, `/api/v1/organization/invites`; also, undocumented, `/api/organization/2026-08-07/invites`, `/api/v1/organization/2026-08-07/invites`, `/api/organization/latest/invites`, `/api/v1/organization/latest/invites`.

```typescript
// Body: organizationManagementRestCreateInvitesSchema, ../contract/src/organization-management.rest.ts:220
interface Body {
  invites: {
    email: string;
    role: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";
    teams?: {
      teamId: string;
      role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
      customRoleId?: string;
    }[];
  }[];
}
type Response = z.infer<typeof organizationManagementRestCreatedInvitesSchema>; // ../contract/src/organization-management.rest.ts:231
```

#### `DELETE /invites/:inviteId` · `revokeOrganizationInvite`

Revoke a pending invite. An invite id from another organization, or one already revoked, answers 404.

Permission `organization:manage`. Entitlement `enterprise` (feature `MANAGEMENT_API`). Declared at `src/transport/organization-management.rest.ts:367`.

Answers at `/api/organization/invites/:inviteId`, `/api/v1/organization/invites/:inviteId`; also, undocumented, `/api/organization/2026-08-07/invites/:inviteId`, `/api/v1/organization/2026-08-07/invites/:inviteId`, `/api/organization/latest/invites/:inviteId`, `/api/v1/organization/latest/invites/:inviteId`.

```typescript
// Params: organizationManagementRestInviteIdParamsSchema, ../contract/src/organization-management.rest.ts:272
interface Params {
  inviteId: string;
}
type Response = z.infer<typeof organizationManagementRestSuccessSchema>; // ../contract/src/organization-management.rest.ts:279
```

### `organizationsProvisioningRest`

|             |                                                    |
| ----------- | -------------------------------------------------- |
| Declared at | `src/transport/organizations.rest.ts:11`           |
| Base URL    | `/api/organizations`, twin `/api/v1/organizations` |
| Addressing  | dated                                              |
| Credential  | instance_admin                                     |
| Versions    | `2026-08-07`                                       |

#### `GET /` · `listOrganizations`

List every organization this instance hosts, self-hosted instance administrators only.

Authenticated: Holding the instance administrator bearer key is the only authority this door checks; there is no tenant to ask a permission of. Declared at `src/transport/organizations.rest.ts:16`.

Answers at `/api/organizations`, `/api/v1/organizations`; also, undocumented, `/api/organizations/2026-08-07`, `/api/v1/organizations/2026-08-07`, `/api/organizations/latest`, `/api/v1/organizations/latest`.

```typescript
// Response: organizationsProvisioningRestListSchema, ../contract/src/organizations-provisioning.rest.ts:37
interface Response {
  organizations: {
    id: string;
    name: string;
    slug: string;
    createdAt: unknown;
  }[];
}
```

#### `GET /:organizationId` · `getOrganizationById`

Read one organization's provisioning summary, self-hosted instance administrators only.

Authenticated: Holding the instance administrator bearer key is the only authority this door checks; there is no tenant to ask a permission of. Declared at `src/transport/organizations.rest.ts:35`.

Answers at `/api/organizations/:organizationId`, `/api/v1/organizations/:organizationId`; also, undocumented, `/api/organizations/2026-08-07/:organizationId`, `/api/v1/organizations/2026-08-07/:organizationId`, `/api/organizations/latest/:organizationId`, `/api/v1/organizations/latest/:organizationId`.

```typescript
// Params: organizationsProvisioningRestParamsSchema, ../contract/src/organizations-provisioning.rest.ts:15
interface Params {
  organizationId: string;
}
// Response: organizationsProvisioningRestGotOneSchema, ../contract/src/organizations-provisioning.rest.ts:46
interface Response {
  organization: {
    id: string;
    name: string;
    slug: string;
    createdAt: unknown;
  };
}
```

### `teamsRest`

|             |                                    |
| ----------- | ---------------------------------- |
| Declared at | `src/transport/team.rest.ts:95`    |
| Base URL    | `/api/teams`, twin `/api/v1/teams` |
| Addressing  | dated                              |
| Credential  | organization                       |
| Versions    | `2026-08-07`                       |

#### `GET /` · `listTeams`

List all non-archived teams for the organization (paginated)

Permission `team:view`. Declared at `src/transport/team.rest.ts:100`.

Answers at `/api/teams`, `/api/v1/teams`; also, undocumented, `/api/teams/2026-08-07`, `/api/v1/teams/2026-08-07`, `/api/teams/latest`, `/api/v1/teams/latest`.

```typescript
// Query: organizationTeamRestPaginationQuerySchema, ../contract/src/features/team/team.rest.ts:84
interface Query {
  page?: number;
  limit?: number;
}
type Response = z.infer<typeof organizationTeamRestPageSchema>; // ../contract/src/features/team/team.rest.ts:39
```

#### `POST /` · `createTeam`

Create a new team that can group projects and members

Permission `team:manage`. Declared at `src/transport/team.rest.ts:124`.

Answers at `/api/teams`, `/api/v1/teams`; also, undocumented, `/api/teams/2026-08-07`, `/api/v1/teams/2026-08-07`, `/api/teams/latest`, `/api/v1/teams/latest`.

```typescript
// Body: organizationTeamRestCreateSchema, ../contract/src/features/team/team.rest.ts:101
interface Body {
  name: string;
}
// Response: organizationTeamRestSchema, ../contract/src/features/team/team.rest.ts:24
interface Response {
  id: string;
  name: string;
  slug: string;
  organizationId: string;
  createdAt: unknown;
  updatedAt: unknown;
}
```

#### `GET /:teamId` · `getTeam`

Get a team by its id

Permission `team:view`. Declared at `src/transport/team.rest.ts:145`.

Answers at `/api/teams/:teamId`, `/api/v1/teams/:teamId`; also, undocumented, `/api/teams/2026-08-07/:teamId`, `/api/v1/teams/2026-08-07/:teamId`, `/api/teams/latest/:teamId`, `/api/v1/teams/latest/:teamId`.

```typescript
// Params: organizationTeamRestParamsSchema, ../contract/src/features/team/team.rest.ts:135
interface Params {
  teamId: string;
}
type Response = z.infer<typeof organizationTeamRestSchema>; // ../contract/src/features/team/team.rest.ts:24
```

#### `PATCH /:teamId` · `updateTeam`

Update a team by its id

Permission `team:manage`. Declared at `src/transport/team.rest.ts:163`.

Answers at `/api/teams/:teamId`, `/api/v1/teams/:teamId`; also, undocumented, `/api/teams/2026-08-07/:teamId`, `/api/v1/teams/2026-08-07/:teamId`, `/api/teams/latest/:teamId`, `/api/v1/teams/latest/:teamId`.

```typescript
type Params = z.infer<typeof organizationTeamRestParamsSchema>; // ../contract/src/features/team/team.rest.ts:135
// Body: organizationTeamRestUpdateSchema, ../contract/src/features/team/team.rest.ts:116
interface Body {
  name?: string;
}
type Response = z.infer<typeof organizationTeamRestSchema>; // ../contract/src/features/team/team.rest.ts:24
```

#### `DELETE /:teamId` · `archiveTeam`

Archive a team (soft-delete)

Permission `team:manage`. Declared at `src/transport/team.rest.ts:185`.

Answers at `/api/teams/:teamId`, `/api/v1/teams/:teamId`; also, undocumented, `/api/teams/2026-08-07/:teamId`, `/api/v1/teams/2026-08-07/:teamId`, `/api/teams/latest/:teamId`, `/api/v1/teams/latest/:teamId`.

```typescript
type Params = z.infer<typeof organizationTeamRestParamsSchema>; // ../contract/src/features/team/team.rest.ts:135
// Response: organizationTeamRestArchivedSchema, ../contract/src/features/team/team.rest.ts:51
interface Response {
  id: string;
  name: string;
  archivedAt: unknown | null;
}
```

#### `GET /:teamId/members` · `listTeamMembers`

List members of a team

Permission `team:view`. Declared at `src/transport/team.rest.ts:209`.

Answers at `/api/teams/:teamId/members`, `/api/v1/teams/:teamId/members`; also, undocumented, `/api/teams/2026-08-07/:teamId/members`, `/api/v1/teams/2026-08-07/:teamId/members`, `/api/teams/latest/:teamId/members`, `/api/v1/teams/latest/:teamId/members`.

```typescript
type Params = z.infer<typeof organizationTeamRestParamsSchema>; // ../contract/src/features/team/team.rest.ts:135
// Response: organizationTeamRestMemberListSchema, ../contract/src/features/team/team.rest.ts:73
interface Response {
  data: {
    userId: string;
    name: string | null;
    email: string | null;
    role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
  }[];
}
```

#### `POST /:teamId/members` · `addTeamMember`

Add a member to a team

Permission `team:manage`. Declared at `src/transport/team.rest.ts:236`.

Answers at `/api/teams/:teamId/members`, `/api/v1/teams/:teamId/members`; also, undocumented, `/api/teams/2026-08-07/:teamId/members`, `/api/v1/teams/2026-08-07/:teamId/members`, `/api/teams/latest/:teamId/members`, `/api/v1/teams/latest/:teamId/members`.

```typescript
type Params = z.infer<typeof organizationTeamRestParamsSchema>; // ../contract/src/features/team/team.rest.ts:135
// Body: organizationTeamRestAddMemberSchema, ../contract/src/features/team/team.rest.ts:127
interface Body {
  userId: string;
  role?: "ADMIN" | "MEMBER" | "VIEWER";
}
// Response: organizationTeamRestSuccessSchema, ../contract/src/features/team/team.rest.ts:154
interface Response {
  success: boolean;
}
```

#### `DELETE /:teamId/members/:userId` · `removeTeamMember`

Remove a member from a team

Permission `team:manage`. Declared at `src/transport/team.rest.ts:269`.

Answers at `/api/teams/:teamId/members/:userId`, `/api/v1/teams/:teamId/members/:userId`; also, undocumented, `/api/teams/2026-08-07/:teamId/members/:userId`, `/api/v1/teams/2026-08-07/:teamId/members/:userId`, `/api/teams/latest/:teamId/members/:userId`, `/api/v1/teams/latest/:teamId/members/:userId`.

```typescript
// Params: organizationTeamRestMemberParamsSchema, ../contract/src/features/team/team.rest.ts:146
interface Params {
  teamId: string;
  userId: string;
}
type Response = z.infer<typeof organizationTeamRestSuccessSchema>; // ../contract/src/features/team/team.rest.ts:154
```

#### `GET /:teamId/projects` · `listTeamProjects`

List projects in a team

Permission `team:view`. Declared at `src/transport/team.rest.ts:294`.

Answers at `/api/teams/:teamId/projects`, `/api/v1/teams/:teamId/projects`; also, undocumented, `/api/teams/2026-08-07/:teamId/projects`, `/api/v1/teams/2026-08-07/:teamId/projects`, `/api/teams/latest/:teamId/projects`, `/api/v1/teams/latest/:teamId/projects`.

```typescript
type Params = z.infer<typeof organizationTeamRestParamsSchema>; // ../contract/src/features/team/team.rest.ts:135
// Response: organizationTeamRestProjectListSchema, ../contract/src/features/team/team.rest.ts:173
interface Response {
  data: {
    id: string;
    name: string;
    slug: string;
    createdAt: unknown;
    updatedAt: unknown;
  }[];
}
```

## tRPC transport

### `bannedEmailDomains`

Contract `../contract/src/banned-email-domains.ts:165`, router `src/transport/banned-email-domains.trpc.ts:17`.

| Procedure                  | Kind     | Gate                             | Input                         | Output |
| -------------------------- | -------- | -------------------------------- | ----------------------------- | ------ |
| `bannedEmailDomains.find`  | query    | Platform permission `ops:view`   | inline                        | inline |
| `bannedEmailDomains.ban`   | mutation | Platform permission `ops:manage` | `banEmailDomainInputSchema`   | inline |
| `bannedEmailDomains.unban` | mutation | Platform permission `ops:manage` | `unbanEmailDomainInputSchema` | inline |

```typescript
// bannedEmailDomains.find
// Input: inline, ../contract/src/banned-email-domains.ts:167
type Input = unknown;
// Output: inline, ../contract/src/banned-email-domains.ts:168
type Output = {
  domain: string;
  reason: string | null;
  bannedBy: {
    userId: string;
    email: string | null;
  };
  via: "ops" | "agent";
  staffAccessRequestId: string | null;
  createdAt: number;
}[];

// bannedEmailDomains.ban
// Input: banEmailDomainInputSchema, ../contract/src/banned-email-domains.ts:147
interface Input {
  domain: string;
  reason?: string;
}
// Output: inline, ../contract/src/banned-email-domains.ts:171
type Output = {
  domain: string;
  reason: string | null;
  bannedBy: {
    userId: string;
    email: string | null;
  };
  via: "ops" | "agent";
  staffAccessRequestId: string | null;
  createdAt: number;
}[];

// bannedEmailDomains.unban
// Input: unbanEmailDomainInputSchema, ../contract/src/banned-email-domains.ts:154
interface Input {
  domain: string;
}
// Output: inline, ../contract/src/banned-email-domains.ts:174
interface Output {
  ok: true;
}
```

### `group`

Contract `../contract/src/features/group/group.trpc.ts:29`, router `src/transport/group.trpc.ts:16`.

| Procedure             | Kind     | Gate                                                                        | Input                            | Output                    |
| --------------------- | -------- | --------------------------------------------------------------------------- | -------------------------------- | ------------------------- |
| `group.listAll`       | query    | Permission `organization:manage`; Entitlement `enterprise` (feature `SCIM`) | `organizationApiScopeSchema`     | inline                    |
| `group.getById`       | query    | Permission `organization:manage`                                            | `groupApiGroupScopeSchema`       | `groupDetailSchema`       |
| `group.create`        | mutation | Permission `organization:manage`; Entitlement `enterprise` (feature `SCIM`) | `groupApiCreateInputSchema`      | `organizationGroupSchema` |
| `group.addGrant`      | mutation | Permission `organization:manage`; Entitlement `enterprise` (feature `RBAC`) | `groupApiAddGrantInputSchema`    | `groupGrantCreatedSchema` |
| `group.removeGrant`   | mutation | Permission `organization:manage`                                            | `groupApiRemoveGrantInputSchema` | `groupWriteAckSchema`     |
| `group.addMember`     | mutation | Permission `organization:manage`                                            | `groupApiMemberInputSchema`      | `groupWriteAckSchema`     |
| `group.delete`        | mutation | Permission `organization:manage`                                            | `groupApiGroupScopeSchema`       | `groupWriteAckSchema`     |
| `group.rename`        | mutation | Permission `organization:manage`                                            | `groupApiRenameInputSchema`      | `organizationGroupSchema` |
| `group.listForMember` | query    | Permission `organization:manage`                                            | `groupApiMemberScopeSchema`      | inline                    |
| `group.removeMember`  | mutation | Permission `organization:manage`                                            | `groupApiMemberInputSchema`      | `groupWriteAckSchema`     |
| `group.applyEdits`    | mutation | Permission `organization:manage`; Entitlement `enterprise` (feature `RBAC`) | `groupApiApplyEditsInputSchema`  | `groupWriteAckSchema`     |

```typescript
// group.listAll
// Input: organizationApiScopeSchema, ../contract/src/organization.trpc-schemas.ts:15
interface Input {
  organizationId: string;
}
// Output: groupListItemSchema.array() (inline, ../contract/src/features/group/group.trpc.ts:32)

// group.getById
// Input: groupApiGroupScopeSchema, ../contract/src/features/group/group.trpc-schemas.ts:21
interface Input {
  organizationId: string;
  groupId: string;
}
type Output = z.infer<typeof groupDetailSchema>; // ../contract/src/features/group/group.responses.ts:48

// group.create
// Input: groupApiCreateInputSchema, ../contract/src/features/group/group.trpc-schemas.ts:34
interface Input {
  organizationId: string;
  name: string;
  grants?: {
    role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
    customRoleId?: string;
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeId: string;
  }[];
  memberIds?: string[];
}
// Output: organizationGroupSchema, ../contract/src/features/group/group.ts:59
interface Output {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  externalId: string | null;
  scimSource: string | null;
  createdAt: unknown;
  updatedAt: unknown;
}

// group.addGrant
// Input: groupApiAddGrantInputSchema, ../contract/src/features/group/group.trpc-schemas.ts:46
interface Input {
  organizationId: string;
  groupId: string;
  role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
  customRoleId?: string;
  scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
  scopeId: string;
}
// Output: groupGrantCreatedSchema, ../contract/src/features/group/group.responses.ts:87
interface Output {
  id: string;
}

// group.removeGrant
// Input: groupApiRemoveGrantInputSchema, ../contract/src/features/group/group.trpc-schemas.ts:57
interface Input {
  organizationId: string;
  grantId: string;
}
// Output: groupWriteAckSchema, ../contract/src/features/group/group.responses.ts:93
interface Output {
  success: true;
}

// group.addMember
// Input: groupApiMemberInputSchema, ../contract/src/features/group/group.trpc-schemas.ts:69
interface Input {
  organizationId: string;
  groupId: string;
  userId: string;
}
type Output = z.infer<typeof groupWriteAckSchema>; // ../contract/src/features/group/group.responses.ts:93

// group.delete
type Input = z.infer<typeof groupApiGroupScopeSchema>; // ../contract/src/features/group/group.trpc-schemas.ts:21
type Output = z.infer<typeof groupWriteAckSchema>; // ../contract/src/features/group/group.responses.ts:93

// group.rename
// Input: groupApiRenameInputSchema, ../contract/src/features/group/group.trpc-schemas.ts:81
interface Input {
  organizationId: string;
  groupId: string;
  name: string;
}
type Output = z.infer<typeof organizationGroupSchema>; // ../contract/src/features/group/group.ts:59

// group.listForMember
// Input: groupApiMemberScopeSchema, ../contract/src/features/group/group.trpc-schemas.ts:93
interface Input {
  organizationId: string;
  userId: string;
}
// Output: inline, ../contract/src/features/group/group.trpc.ts:65
type Output = {
  id: string;
  name: string;
  scimSource: string | null;
  grants: {
    id: string;
    role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM";
    customRoleName: string | null;
    scopeType: "ORGANIZATION" | "TEAM" | "PROJECT";
    scopeName: string;
  }[];
}[];

// group.removeMember
type Input = z.infer<typeof groupApiMemberInputSchema>; // ../contract/src/features/group/group.trpc-schemas.ts:69
type Output = z.infer<typeof groupWriteAckSchema>; // ../contract/src/features/group/group.responses.ts:93

// group.applyEdits
type Input = z.infer<typeof groupApiApplyEditsInputSchema>; // ../contract/src/features/group/group.trpc-schemas.ts:109
type Output = z.infer<typeof groupWriteAckSchema>; // ../contract/src/features/group/group.responses.ts:93
```

### `invite`

Contract `../contract/src/invite.trpc.ts:37`, router `src/transport/invite.trpc.ts:18`.

| Procedure                              | Kind     | Gate                                                                                                                                  | Input                                    | Output                                          |
| -------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------- |
| `invite.createInvites`                 | mutation | Permission `organization:manage`; Entitlement `enterprise` (feature `RBAC`)                                                           | `createInvitesFromBrowserSchema`         | `organizationInvitesCreatedSchema`              |
| `invite.deleteInvite`                  | mutation | Permission `organization:manage`                                                                                                      | `organizationApiInviteScopeSchema`       | –                                               |
| `invite.checkInvites`                  | mutation | Permission `organization:manage`                                                                                                      | inline                                   | –                                               |
| `invite.resendInvite`                  | mutation | Permission `organization:manage`                                                                                                      | `organizationApiInviteScopeSchema`       | `organizationInviteResentSchema`                |
| `invite.getOrganizationPendingInvites` | query    | Permission `organization:manage`                                                                                                      | `organizationApiScopeSchema`             | `organizationListedInvitesSchema`               |
| `invite.acceptInvite`                  | mutation | No permission: runs before or across organization membership: creating an organization, listing the caller's own, accepting an invite | `organizationApiAcceptInviteInputSchema` | `organizationInviteAcceptedSchema`              |
| `invite.upgradeWithInvites`            | mutation | Permission `organization:manage`                                                                                                      | `organizationApiSeatCheckoutInputSchema` | `organizationSeatCheckoutRedirectSchema`        |
| `invite.myPendingInvitation`           | query    | No permission: runs before or across organization membership: creating an organization, listing the caller's own, accepting an invite | inline                                   | `organizationPendingInvitationForCallerSchema`  |
| `invite.pendingForMe`                  | query    | No permission: runs before or across organization membership: creating an organization, listing the caller's own, accepting an invite | inline                                   | `organizationPendingInvitationsForCallerSchema` |

```typescript
// invite.createInvites
type Input = z.infer<typeof createInvitesFromBrowserSchema>; // ../contract/src/invite.trpc.ts:32
type Output = z.infer<typeof organizationInvitesCreatedSchema>; // ../contract/src/organization.responses.ts:70

// invite.deleteInvite
// Input: organizationApiInviteScopeSchema, ../contract/src/organization.trpc-schemas.ts:222
interface Input {
  inviteId: string;
  organizationId: string;
}

// invite.checkInvites
// Input: inline, ../contract/src/invite.trpc.ts:48
interface Input {
  organizationId: string;
  invites: {
    email: string;
    role: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";
  }[];
}

// invite.resendInvite
type Input = z.infer<typeof organizationApiInviteScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:222
type Output = z.infer<typeof organizationInviteResentSchema>; // ../contract/src/organization.responses.ts:73

// invite.getOrganizationPendingInvites
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
type Output = z.infer<typeof organizationListedInvitesSchema>; // ../contract/src/organization.responses.ts:116

// invite.acceptInvite
// Input: organizationApiAcceptInviteInputSchema, ../contract/src/organization.trpc-schemas.ts:283
interface Input {
  inviteCode: string;
  captchaToken?: string;
}
type Output = z.infer<typeof organizationInviteAcceptedSchema>; // ../contract/src/organization.responses.ts:132

// invite.upgradeWithInvites
// Input: organizationApiSeatCheckoutInputSchema, ../contract/src/organization.trpc-schemas.ts:248
interface Input {
  organizationId: string;
  baseUrl: string;
  currency?: "USD" | "EUR";
  billingInterval?: "monthly" | "annual";
  totalSeats: number;
  retentionDays?: number;
  invites: {
    email: string;
    role: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";
  }[];
}
// Output: organizationSeatCheckoutRedirectSchema, ../contract/src/organization.trpc-schemas.ts:261
interface Output {
  url: string | null;
}

// invite.myPendingInvitation
// Input: inline, ../contract/src/invite.trpc.ts:84
type Input = Record<string, unknown>;
// Output: organizationPendingInvitationForCallerSchema, ../contract/src/organization.responses.ts:162
interface Output {
  inviteCode: string | null;
}

// invite.pendingForMe
// Input: inline, ../contract/src/invite.trpc.ts:89
type Input = Record<string, unknown>;
// Output: organizationPendingInvitationsForCallerSchema, ../contract/src/organization.responses.ts:212
type Output = {
  inviteCode: string;
  organizationName: string;
  inviterName: string | null;
  role: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";
}[];
```

### `licenseEnforcement`

Contract `../contract/src/license-enforcement.trpc.ts:24`, router `src/transport/license-enforcement.trpc.ts:14`.

| Procedure                               | Kind     | Gate                           | Input                     | Output                   |
| --------------------------------------- | -------- | ------------------------------ | ------------------------- | ------------------------ |
| `licenseEnforcement.checkLimit`         | query    | Permission `organization:view` | `limitScopeSchema`        | `limitCheckResultSchema` |
| `licenseEnforcement.checkAllLimits`     | query    | Permission `organization:view` | `organizationScopeSchema` | `allLimitChecksSchema`   |
| `licenseEnforcement.reportLimitBlocked` | mutation | Permission `organization:view` | `limitScopeSchema`        | –                        |

```typescript
// licenseEnforcement.checkLimit
// Input: limitScopeSchema, ../contract/src/license-enforcement.trpc.ts:19
interface Input {
  organizationId: string;
  limitType: "members" | "membersLite";
}
// Output: limitCheckResultSchema, ../contract/src/license-limit-type.ts:32
interface Output {
  allowed: boolean;
  current: number;
  max: number;
  limitType: "members" | "membersLite";
  heldForPayment?: boolean;
}

// licenseEnforcement.checkAllLimits
// Input: organizationScopeSchema, ../contract/src/license-enforcement.trpc.ts:16
interface Input {
  organizationId: string;
}
// Output: allLimitChecksSchema, ../contract/src/license-limit-type.ts:38
type Output = Record<
  string,
  {
    allowed: boolean;
    current: number;
    max: number;
    limitType: "members" | "membersLite";
    heldForPayment?: boolean;
  }
>;

// licenseEnforcement.reportLimitBlocked
type Input = z.infer<typeof limitScopeSchema>; // ../contract/src/license-enforcement.trpc.ts:19
```

### `organization`

Contract `../contract/src/organization.trpc.ts:107`, router `src/transport/organization.trpc.ts:80`.

| Procedure                                              | Kind     | Gate                                                                                                                                  | Input                                                | Output                                 |
| ------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------- |
| `organization.createAndAssign`                         | mutation | No permission: runs before or across organization membership: creating an organization, listing the caller's own, accepting an invite | `organizationApiCreateAndAssignInputSchema`          | `organizationCreatedSchema`            |
| `organization.deleteMember`                            | mutation | Permission `organization:manage`                                                                                                      | `organizationApiRemoveMemberInputSchema`             | `organizationMemberRemovedSchema`      |
| `organization.getSeatRemovalPreview`                   | query    | Permission `organization:manage`                                                                                                      | `organizationApiMemberScopeSchema`                   | `organizationSeatRemovalPreviewSchema` |
| `organization.listHeldSeats`                           | query    | Permission `organization:manage`                                                                                                      | `organizationApiScopeSchema`                         | `organizationHeldSeatsSchema`          |
| `organization.setMemberDisabled`                       | mutation | Permission `organization:manage`                                                                                                      | `organizationApiSetMemberDisabledInputSchema`        | `organizationWriteAckSchema`           |
| `organization.getAll`                                  | query    | No permission: runs before or across organization membership: creating an organization, listing the caller's own, accepting an invite | `organizationApiGetAllInputSchema`                   | `organizationFullyLoadedListSchema`    |
| `organization.getScopeGraph`                           | query    | No permission: answers the scope skeleton of the caller's own memberships; no single scope holds it                                   | `organizationApiScopeGraphInputSchema`               | `scopeGraphSchema`                     |
| `organization.update`                                  | mutation | Permission `organization:manage`                                                                                                      | `organizationApiUpdateInputSchema`                   | `organizationWriteAckSchema`           |
| `organization.getOrganizationWithMembersAndTheirTeams` | query    | Permission `organization:view`                                                                                                        | `organizationApiWithMembersInputSchema`              | `organizationMemberDirectorySchema`    |
| `organization.getDirectoryCounts`                      | query    | Permission `organization:manage`                                                                                                      | `organizationApiScopeSchema`                         | `organizationDirectoryCountsSchema`    |
| `organization.getMemberById`                           | query    | Permission `organization:manage`                                                                                                      | `organizationApiMemberScopeSchema`                   | `organizationMemberRecordSchema`       |
| `organization.getInvitedMemberIds`                     | query    | Permission `organization:manage`                                                                                                      | `organizationApiScopeSchema`                         | `organizationInvitedMemberIdsSchema`   |
| `organization.updateTeamMemberRole`                    | mutation | Permission `organization:manage, via teamId`; Entitlement `enterprise` (feature `RBAC`)                                               | `organizationApiUpdateTeamMemberRoleInputSchema`     | `organizationWriteAckSchema`           |
| `organization.getAllOrganizationMembers`               | query    | Permission `organization:manage`                                                                                                      | `organizationApiScopeSchema`                         | `organizationUserRowsSchema`           |
| `organization.updateMemberRole`                        | mutation | Permission `organization:manage`; Entitlement `enterprise` (feature `RBAC`)                                                           | `organizationApiUpdateMemberRoleInputSchema`         | `organizationMemberRoleChangedSchema`  |
| `organization.changeMemberRoleWithSeat`                | mutation | Permission `organization:manage and subscription:manage`                                                                              | `changeMemberRoleWithSeatInputSchema`                | `memberRoleWithSeatResultSchema`       |
| `organization.completeSeatRoleChange`                  | mutation | Permission `organization:manage and subscription:manage`                                                                              | `completeSeatRoleChangeInputSchema`                  | `seatRoleChangeOutcomeSchema`          |
| `organization.pendingSeatRoleChange`                   | query    | Permission `organization:manage`                                                                                                      | `organizationApiMemberScopeSchema`                   | `pendingSeatRoleChangeSchema`          |
| `organization.recordBlockedRoleChange`                 | mutation | Permission `organization:manage and subscription:manage`                                                                              | `recordBlockedRoleChangeInputSchema`                 | `recordBlockedRoleChangeResultSchema`  |
| `organization.getDirectorySeat`                        | query    | Permission `organization:manage`                                                                                                      | `organizationApiScopeSchema`                         | `organizationApiDirectorySeatSchema`   |
| `organization.saveDirectorySeat`                       | mutation | Permission `organization:manage`                                                                                                      | `organizationApiDirectorySeatSchema`                 | `organizationWriteAckSchema`           |
| `organization.getDocsPlaygroundPolicy`                 | query    | Permission `organization:manage`                                                                                                      | `organizationApiScopeSchema`                         | `docsPlaygroundPolicySchema`           |
| `organization.saveDocsPlaygroundPolicy`                | mutation | Permission `organization:manage`                                                                                                      | `organizationApiSaveDocsPlaygroundPolicyInputSchema` | `organizationWriteAckSchema`           |
| `organization.getAuditLogs`                            | query    | Permission `auditLog:view, via organizationId`; Entitlement `enterprise` (feature `AUDIT_LOGS`)                                       | `organizationApiAuditLogsInputSchema`                | `organizationAuditLogPageSchema`       |
| `organization.getPersonalProjectLooks`                 | query    | Permission `organization:view`                                                                                                        | `organizationApiPersonalProjectLooksInputSchema`     | `personalProjectLooksSchema`           |

```typescript
// organization.createAndAssign
type Input = z.infer<typeof organizationApiCreateAndAssignInputSchema>; // ../contract/src/organization.trpc.ts:77
// Output: organizationCreatedSchema, ../contract/src/organization.responses.ts:29
interface Output {
  success: true;
  organization: {
    id: string;
    name: string;
  };
  team: {
    id: string;
    slug: string;
    name: string;
  };
}

// organization.deleteMember
// Input: organizationApiRemoveMemberInputSchema, ../contract/src/organization.responses.ts:419
interface Input {
  organizationId: string;
  userId: string;
  giveSeatToUserId?: string | null;
}
// Output: organizationMemberRemovedSchema, ../contract/src/organization.responses.ts:436
interface Output {
  success: true;
  seatGivenToUserId: string | null;
  seatHandoverFailed: boolean;
}

// organization.getSeatRemovalPreview
// Input: organizationApiMemberScopeSchema, ../contract/src/organization.trpc-schemas.ts:47
interface Input {
  userId: string;
  organizationId: string;
}
// Output: organizationSeatRemovalPreviewSchema, ../contract/src/organization.responses.ts:459
interface Output {
  holdsFullSeat: boolean;
  seatFreesAt: unknown | null;
  waiting: {
    userId: string;
    name: string | null;
    email: string | null;
  } | null;
}

// organization.listHeldSeats
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
// Output: organizationHeldSeatsSchema, ../contract/src/organization.responses.ts:482
interface Output {
  heldSeats: {
    userId: string;
    name: string | null;
    email: string | null;
    seatTakenAt: unknown;
    seatFreesAt: unknown;
    reason: "REMOVED" | "DISABLED" | "DEMOTED";
  }[];
}

// organization.setMemberDisabled
// Input: organizationApiSetMemberDisabledInputSchema, ../contract/src/organization.trpc-schemas.ts:127
interface Input {
  userId: string;
  organizationId: string;
  disabled: boolean;
}
// Output: organizationWriteAckSchema, ../contract/src/organization.responses.ts:14
interface Output {
  success: true;
}

// organization.getAll
// Input: organizationApiGetAllInputSchema, ../contract/src/organization.trpc-schemas.ts:137
interface Input {
  isDemo?: boolean;
}
// Output: organizationFullyLoadedListSchema, ../contract/src/organization.trpc.ts:92
type Output = unknown[];

// organization.getScopeGraph
// Input: organizationApiScopeGraphInputSchema, ../contract/src/scope-graph.ts:68
type Input = Record<string, unknown>;
type Output = z.infer<typeof scopeGraphSchema>; // ../contract/src/scope-graph.ts:73

// organization.update
// Input: organizationApiUpdateInputSchema, ../contract/src/organization.trpc-schemas.ts:170
interface Input {
  organizationId: string;
  name: string;
  s3Endpoint?: string;
  s3AccessKeyId?: string;
  s3SecretAccessKey?: string;
  s3Bucket?: string;
  presenceEnabled?: boolean;
  traceSharingEnabled?: boolean;
  supportContact?: string | null;
  primaryIntent?: "AGENT_GOVERNANCE" | "LLM_OPS" | null;
}
type Output = z.infer<typeof organizationWriteAckSchema>; // ../contract/src/organization.responses.ts:14

// organization.getOrganizationWithMembersAndTheirTeams
// Input: organizationApiWithMembersInputSchema, ../contract/src/organization.trpc-schemas.ts:181
interface Input {
  organizationId: string;
  includeDeactivated?: boolean;
}
type Output = z.infer<typeof organizationMemberDirectorySchema>; // ../contract/src/organization.responses.ts:324

// organization.getDirectoryCounts
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
// Output: organizationDirectoryCountsSchema, ../contract/src/organization.responses.ts:343
interface Output {
  members: number;
  openInvites: number;
  joinRequests: number;
  groups: number;
  teams: number;
  personalWorkspaces: number;
}

// organization.getMemberById
type Input = z.infer<typeof organizationApiMemberScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:47
type Output = z.infer<typeof organizationMemberRecordSchema>; // ../contract/src/organization.responses.ts:287

// organization.getInvitedMemberIds
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
// Output: organizationInvitedMemberIdsSchema, ../contract/src/organization.responses.ts:394
interface Output {
  memberUserIds: string[];
  invitedUserIds: string[];
}

// organization.updateTeamMemberRole
// Input: organizationApiUpdateTeamMemberRoleInputSchema, ../contract/src/organization.trpc-schemas.ts:348
interface Input {
  teamId: string;
  userId: string;
  role: "ADMIN" | "MEMBER" | "VIEWER" | string;
  customRoleId?: string;
}
type Output = z.infer<typeof organizationWriteAckSchema>; // ../contract/src/organization.responses.ts:14

// organization.getAllOrganizationMembers
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
// Output: organizationUserRowsSchema, ../contract/src/organization.responses.ts:261
type Output = {
  id: string;
  name: string | null;
  email: string | null;
  deactivatedAt: unknown | null;
}[];

// organization.updateMemberRole
// Input: organizationApiUpdateMemberRoleInputSchema, ../contract/src/organization.trpc-schemas.ts:307
interface Input {
  userId: string;
  organizationId: string;
  role: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";
  teamRoleUpdates?: {
    teamId: string;
    userId: string;
    role: "ADMIN" | "MEMBER" | "VIEWER" | string;
    customRoleId?: string;
  }[];
}
// Output: organizationMemberRoleChangedSchema, ../contract/src/organization.responses.ts:357
interface Output {
  success: true;
  teamsLeftWithoutAdmin: {
    id: string;
    name: string;
  }[];
}

// organization.changeMemberRoleWithSeat
// Input: changeMemberRoleWithSeatInputSchema, ../contract/src/seat-role-change.ts:24
interface Input {
  organizationId: string;
  userId: string;
  role: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";
  quotedAt?: number;
}
type Output = z.infer<typeof memberRoleWithSeatResultSchema>; // ../contract/src/seat-role-change.ts:55

// organization.completeSeatRoleChange
// Input: completeSeatRoleChangeInputSchema, ../contract/src/seat-role-change.ts:96
interface Input {
  organizationId: string;
  changeId: string;
}
// Output: seatRoleChangeOutcomeSchema, ../contract/src/seat-role-change.ts:105
interface Output {
  status: "waiting" | "applied" | "failed" | "seat_only" | "superseded";
  reason: string | null;
}

// organization.pendingSeatRoleChange
type Input = z.infer<typeof organizationApiMemberScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:47
// Output: pendingSeatRoleChangeSchema, ../contract/src/seat-role-change.ts:125
type Output = {
  changeId: string;
  role: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";
  url: string | null;
  status: "waiting" | "applied" | "failed" | "seat_only" | "superseded";
  reason: string | null;
} | null;

// organization.recordBlockedRoleChange
// Input: recordBlockedRoleChangeInputSchema, ../contract/src/seat-role-change.ts:80
interface Input {
  organizationId: string;
  userId: string;
  role: "ADMIN" | "MEMBER" | "EXTERNAL" | "DEVELOPER";
}
// Output: recordBlockedRoleChangeResultSchema, ../contract/src/seat-role-change.ts:87
interface Output {
  recorded: boolean;
}

// organization.getDirectorySeat
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
// Output: organizationApiDirectorySeatSchema, ../contract/src/organization.trpc-schemas.ts:26
interface Output {
  organizationId: string;
  directorySeat: "FULL" | "LITE";
}

// organization.saveDirectorySeat
type Input = z.infer<typeof organizationApiDirectorySeatSchema>; // ../contract/src/organization.trpc-schemas.ts:26
type Output = z.infer<typeof organizationWriteAckSchema>; // ../contract/src/organization.responses.ts:14

// organization.getDocsPlaygroundPolicy
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
// Output: docsPlaygroundPolicySchema, ../contract/src/organization.ts:306
interface Output {
  docsPlaygroundSessionsEnabled: boolean;
  docsPlaygroundSessionsDisabledAt: unknown | null;
}

// organization.saveDocsPlaygroundPolicy
// Input: organizationApiSaveDocsPlaygroundPolicyInputSchema, ../contract/src/organization.trpc-schemas.ts:36
interface Input {
  organizationId: string;
  docsPlaygroundSessionsEnabled: boolean;
}
type Output = z.infer<typeof organizationWriteAckSchema>; // ../contract/src/organization.responses.ts:14

// organization.getAuditLogs
// Input: organizationApiAuditLogsInputSchema, ../contract/src/organization.trpc-schemas.ts:372
interface Input {
  organizationId: string;
  projectId?: string;
  userId?: string;
  pageOffset?: number;
  pageSize?: number;
  action?: string;
  startDate?: number;
  endDate?: number;
  targetKind?: string;
  targetId?: string;
}
type Output = z.infer<typeof organizationAuditLogPageSchema>; // ../contract/src/organization.responses.ts:541

// organization.getPersonalProjectLooks
// Input: organizationApiPersonalProjectLooksInputSchema, ../contract/src/personal-workspace.ts:277
interface Input {
  organizationId: string;
  projectId: string;
}
// Output: personalProjectLooksSchema, ../contract/src/personal-workspace.ts:302
interface Output {
  looks: {
    lookedAt: unknown;
    name: string | null;
    withKey: boolean;
    byStaff: boolean;
  }[];
}
```

### `overseerAccess`

Contract `../contract/src/organization.trpc.ts:280`, router `src/transport/overseer-access.trpc.ts:11`.

| Procedure                | Kind     | Gate                             | Input                              | Output                       |
| ------------------------ | -------- | -------------------------------- | ---------------------------------- | ---------------------------- |
| `overseerAccess.status`  | query    | Permission `organization:manage` | `organizationApiScopeSchema`       | `overseerAccessStatusSchema` |
| `overseerAccess.request` | mutation | Permission `organization:manage` | `requestOverseerAccessInputSchema` | `overseerAccessStatusSchema` |

```typescript
// overseerAccess.status
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
type Output = z.infer<typeof overseerAccessStatusSchema>; // ../contract/src/organization.trpc.ts:261

// overseerAccess.request
// Input: requestOverseerAccessInputSchema, ../contract/src/organization.trpc.ts:272
interface Input {
  organizationId: string;
  reason?: string;
}
type Output = z.infer<typeof overseerAccessStatusSchema>; // ../contract/src/organization.trpc.ts:261
```

### `personalWorkspaceFeatures`

Contract `../contract/src/personal-workspace-features.trpc.ts:20`, router `src/transport/personal-workspace-features.trpc.ts:21`.

| Procedure                              | Kind     | Gate                                                                 | Input                                  | Output                   |
| -------------------------------------- | -------- | -------------------------------------------------------------------- | -------------------------------------- | ------------------------ |
| `personalWorkspaceFeatures.get`        | query    | No permission: a personal workspace belongs to its owner, not a team | `personalWorkspaceFeaturesScopeSchema` | `personalFeaturesSchema` |
| `personalWorkspaceFeatures.enableAll`  | mutation | No permission: a personal workspace belongs to its owner, not a team | `personalWorkspaceFeaturesScopeSchema` | `personalFeaturesSchema` |
| `personalWorkspaceFeatures.disableAll` | mutation | No permission: a personal workspace belongs to its owner, not a team | `personalWorkspaceFeaturesScopeSchema` | `personalFeaturesSchema` |

```typescript
// personalWorkspaceFeatures.get
// Input: personalWorkspaceFeaturesScopeSchema, ../contract/src/personal-workspace-features.trpc.ts:17
interface Input {
  projectId: string;
}
// Output: personalFeaturesSchema, ../contract/src/personal-workspace.ts:112
interface Output {
  evaluations: boolean;
  datasets: boolean;
  annotations: boolean;
  automations: boolean;
}

// personalWorkspaceFeatures.enableAll
type Input = z.infer<typeof personalWorkspaceFeaturesScopeSchema>; // ../contract/src/personal-workspace-features.trpc.ts:17
type Output = z.infer<typeof personalFeaturesSchema>; // ../contract/src/personal-workspace.ts:112

// personalWorkspaceFeatures.disableAll
type Input = z.infer<typeof personalWorkspaceFeaturesScopeSchema>; // ../contract/src/personal-workspace-features.trpc.ts:17
type Output = z.infer<typeof personalFeaturesSchema>; // ../contract/src/personal-workspace.ts:112
```

### `plusAddressDomains`

Contract `../contract/src/plus-address-domains.ts:148`, router `src/transport/plus-address-domains.trpc.ts:17`.

| Procedure                 | Kind  | Gate                           | Input  | Output                             |
| ------------------------- | ----- | ------------------------------ | ------ | ---------------------------------- |
| `plusAddressDomains.find` | query | Platform permission `ops:view` | inline | `plusAddressDomainsOverviewSchema` |

```typescript
// plusAddressDomains.find
// Input: inline, ../contract/src/plus-address-domains.ts:150
type Input = unknown;
type Output = z.infer<typeof plusAddressDomainsOverviewSchema>; // ../contract/src/plus-address-domains.ts:52
```

### `organizationSeatPeak`

Contract `../contract/src/seat-peak.ts:58`, router `src/transport/seat-peak.trpc.ts:14`.

| Procedure                  | Kind  | Gate                             | Input  | Output                       |
| -------------------------- | ----- | -------------------------------- | ------ | ---------------------------- |
| `organizationSeatPeak.get` | query | Platform permission `ops:manage` | inline | `organizationSeatPeakSchema` |

```typescript
// organizationSeatPeak.get
// Input: inline, ../contract/src/seat-peak.ts:60
interface Input {
  organizationId: string;
}
type Output = z.infer<typeof organizationSeatPeakSchema>; // ../contract/src/seat-peak.ts:54
```

### `seatRequest`

Contract `../contract/src/features/seat-request/seat-request.trpc.ts:20`, router `src/transport/seat-request.trpc.ts:18`.

| Procedure                          | Kind     | Gate                                                                                                                                  | Input                             | Output                           |
| ---------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------- |
| `seatRequest.listOpen`             | query    | Permission `seatRequests:view`                                                                                                        | `organizationApiScopeSchema`      | `openSeatRequestsSchema`         |
| `seatRequest.approve`              | mutation | Permission `seatRequests:manage`                                                                                                      | `seatRequestScopeSchema`          | `seatRequestResolvedSchema`      |
| `seatRequest.approveWithSeat`      | mutation | Permission `seatRequests:manage and subscription:manage`                                                                              | `seatRequestScopeSchema`          | `seatApprovalWithSeatSchema`     |
| `seatRequest.completeSeatApproval` | mutation | Permission `seatRequests:manage and subscription:manage`                                                                              | `completeSeatApprovalInputSchema` | `seatApprovalCompletionSchema`   |
| `seatRequest.decline`              | mutation | Permission `seatRequests:manage`                                                                                                      | `seatRequestScopeSchema`          | `seatRequestResolvedSchema`      |
| `seatRequest.requestAccess`        | mutation | Permission `members:view`                                                                                                             | `requestSeatAccessInputSchema`    | `myAccessRequestSchema`          |
| `seatRequest.myAccessRequest`      | query    | Permission `members:view`                                                                                                             | `organizationApiScopeSchema`      | `myAccessRequestSchema`          |
| `seatRequest.myHeldMemberships`    | query    | No permission: runs before or across organization membership: creating an organization, listing the caller's own, accepting an invite | inline                            | `heldMembershipsSchema`          |
| `seatRequest.teamAccessContacts`   | query    | Permission `members:view`                                                                                                             | `organizationApiScopeSchema`      | `teamAccessContactsSchema`       |
| `seatRequest.requestTeamAccess`    | mutation | Permission `members:view`                                                                                                             | inline                            | `teamAccessRequestOutcomeSchema` |

```typescript
// seatRequest.listOpen
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
type Output = z.infer<typeof openSeatRequestsSchema>; // ../contract/src/features/seat-request/seat-request.ts:57

// seatRequest.approve
// Input: seatRequestScopeSchema, ../contract/src/features/seat-request/seat-request.ts:65
interface Input {
  organizationId: string;
  seatRequestId: string;
}
// Output: seatRequestResolvedSchema, ../contract/src/features/seat-request/seat-request.ts:75
interface Output {
  outcome: "enabled" | "promoted" | "invited" | "already_member" | "declined";
}

// seatRequest.approveWithSeat
type Input = z.infer<typeof seatRequestScopeSchema>; // ../contract/src/features/seat-request/seat-request.ts:65
// Output: seatApprovalWithSeatSchema, ../contract/src/features/seat-request/seat-request.ts:141
type Output =
  | {
      status: "approved";
      outcome: "enabled" | "promoted" | "invited" | "already_member" | "declined";
      seatAdded: boolean;
    }
  | {
      status: "payment_required";
      url: string | null;
      paymentRef: string;
    };

// seatRequest.completeSeatApproval
// Input: completeSeatApprovalInputSchema, ../contract/src/features/seat-request/seat-request.ts:152
interface Input {
  organizationId: string;
  seatRequestId: string;
  paymentRef: string;
}
// Output: seatApprovalCompletionSchema, ../contract/src/features/seat-request/seat-request.ts:168
type Output =
  | {
      status: "approved";
      outcome: "enabled" | "promoted" | "invited" | "already_member" | "declined";
    }
  | {
      status: "waiting";
    }
  | {
      status: "failed";
    };

// seatRequest.decline
type Input = z.infer<typeof seatRequestScopeSchema>; // ../contract/src/features/seat-request/seat-request.ts:65
type Output = z.infer<typeof seatRequestResolvedSchema>; // ../contract/src/features/seat-request/seat-request.ts:75

// seatRequest.requestAccess
type Input = z.infer<typeof requestSeatAccessInputSchema>; // ../contract/src/features/seat-request/seat-request.ts:106
// Output: myAccessRequestSchema, ../contract/src/features/seat-request/seat-request.ts:117
interface Output {
  status: "none" | "open" | "approved" | "declined";
  openedAt: number | null;
  resolvedAt: number | null;
}

// seatRequest.myAccessRequest
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
type Output = z.infer<typeof myAccessRequestSchema>; // ../contract/src/features/seat-request/seat-request.ts:117

// seatRequest.myHeldMemberships
// Input: inline, ../contract/src/features/seat-request/seat-request.trpc.ts:50
type Input = Record<string, unknown>;
// Output: heldMembershipsSchema, ../contract/src/features/seat-request/seat-request.ts:191
interface Output {
  hasActiveMembership: boolean;
  held: {
    organizationId: string;
    organizationName: string;
    reason: "seat_limit" | "access_turned_off";
    contacts: {
      name: string;
      email: string | null;
    }[];
  }[];
}

// seatRequest.teamAccessContacts
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
// Output: teamAccessContactsSchema, ../contract/src/features/seat-request/team-access.ts:21
interface Output {
  supportContact: string | null;
  administrators: {
    name: string;
    email: string | null;
  }[];
}

// seatRequest.requestTeamAccess
// Input: inline, ../contract/src/features/seat-request/seat-request.trpc.ts:59
interface Input {
  organizationId: string;
  projectSlug?: string;
}
// Output: teamAccessRequestOutcomeSchema, ../contract/src/features/seat-request/team-access.ts:42
interface Output {
  outcome: "sent" | "already_sent" | "already_sent_without_project" | "pending" | "not_delivered";
}
```

### `signUpScreening`

Contract `../contract/src/sign-up-screening.ts:236`, router `src/transport/sign-up-screening.trpc.ts:14`.

| Procedure                 | Kind     | Gate                             | Input                           | Output |
| ------------------------- | -------- | -------------------------------- | ------------------------------- | ------ |
| `signUpScreening.reviews` | query    | Platform permission `ops:manage` | `signUpReviewsInputSchema`      | inline |
| `signUpScreening.accept`  | mutation | Platform permission `ops:manage` | `acceptSignUpReviewInputSchema` | inline |

```typescript
// signUpScreening.reviews
// Input: signUpReviewsInputSchema, ../contract/src/sign-up-screening.ts:226
interface Input {
  userIds: string[];
}
// Output: inline, ../contract/src/sign-up-screening.ts:239
type Output = {
  userId: string;
  screeningId: string;
  decision: "allow" | "refuse" | "unsure";
  underReview: boolean;
  review: "accepted" | "switched_off" | null;
}[];

// signUpScreening.accept
// Input: acceptSignUpReviewInputSchema, ../contract/src/sign-up-screening.ts:233
interface Input {
  userId: string;
}
// Output: inline, ../contract/src/sign-up-screening.ts:242
interface Output {
  accepted: number;
}
```

### `team`

Contract `../contract/src/features/team/team.trpc.ts:25`, router `src/transport/team.trpc.ts:9`.

| Procedure                    | Kind     | Gate                                                                        | Input                                 | Output                    |
| ---------------------------- | -------- | --------------------------------------------------------------------------- | ------------------------------------- | ------------------------- |
| `team.getBySlug`             | query    | Permission `organization:view`                                              | `teamApiSlugSchema`                   | `organizationTeamSchema`  |
| `team.getTeamsWithMembers`   | query    | Permission `organization:view`                                              | `organizationApiScopeSchema`          | inline                    |
| `team.getTeamsWithGrants`    | query    | Permission `organization:manage`                                            | `organizationApiScopeSchema`          | inline                    |
| `team.getTeamWithMembers`    | query    | Permission `organization:view`                                              | `teamApiSlugWithOrganizationSchema`   | `teamWithProjectsSchema`  |
| `team.update`                | mutation | Permission `team:manage`; Entitlement `enterprise` (feature `RBAC`)         | `teamApiUpdateInputSchema`            | `teamWriteAckSchema`      |
| `team.createTeamWithMembers` | mutation | Permission `organization:manage`; Entitlement `enterprise` (feature `RBAC`) | `teamApiCreateWithMembersInputSchema` | `organizationTeamSchema`  |
| `team.archiveById`           | mutation | Permission `team:manage`                                                    | `teamApiTeamScopeSchema`              | `teamWriteAckSchema`      |
| `team.removeMember`          | mutation | Permission `team:manage`                                                    | `teamApiRemoveMemberInputSchema`      | `teamMemberRemovedSchema` |

```typescript
// team.getBySlug
// Input: teamApiSlugSchema, ../contract/src/features/team/team.trpc-schemas.ts:17
interface Input {
  organizationId: string;
  slug: string;
}
// Output: organizationTeamSchema, ../contract/src/features/team/team.ts:25
interface Output {
  id: string;
  name: string;
  slug: string;
  organizationId: string;
  isPersonal: boolean;
  ownerUserId: string | null;
  archivedAt: unknown | null;
  createdAt: unknown;
  updatedAt: unknown;
}

// team.getTeamsWithMembers
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
// Output: teamWithProjectsSchema.array() (inline, ../contract/src/features/team/team.trpc.ts:33)

// team.getTeamsWithGrants
type Input = z.infer<typeof organizationApiScopeSchema>; // ../contract/src/organization.trpc-schemas.ts:15
// Output: organizationTeamAccessSchema.array() (inline, ../contract/src/features/team/team.trpc.ts:38)

// team.getTeamWithMembers
// Input: teamApiSlugWithOrganizationSchema, ../contract/src/features/team/team.trpc-schemas.ts:33
interface Input {
  slug: string;
  organizationId: string;
}
type Output = z.infer<typeof teamWithProjectsSchema>; // ../contract/src/features/team/team.responses.ts:19

// team.update
// Input: teamApiUpdateInputSchema, ../contract/src/features/team/team.trpc-schemas.ts:45
interface Input {
  teamId: string;
  name: string;
  members: {
    userId: string;
    role: "ADMIN" | "MEMBER" | "VIEWER" | string;
    customRoleId?: string;
  }[];
}
// Output: teamWriteAckSchema, ../contract/src/features/team/team.responses.ts:25
interface Output {
  success: true;
}

// team.createTeamWithMembers
// Input: teamApiCreateWithMembersInputSchema, ../contract/src/features/team/team.trpc-schemas.ts:57
interface Input {
  organizationId: string;
  name: string;
  members: {
    userId: string;
    role: "ADMIN" | "MEMBER" | "VIEWER" | string;
    customRoleId?: string;
  }[];
}
type Output = z.infer<typeof organizationTeamSchema>; // ../contract/src/features/team/team.ts:25

// team.archiveById
// Input: teamApiTeamScopeSchema, ../contract/src/features/team/team.trpc-schemas.ts:62
interface Input {
  teamId: string;
}
type Output = z.infer<typeof teamWriteAckSchema>; // ../contract/src/features/team/team.responses.ts:25

// team.removeMember
// Input: teamApiRemoveMemberInputSchema, ../contract/src/features/team/team.trpc-schemas.ts:73
interface Input {
  teamId: string;
  userId: string;
}
// Output: teamMemberRemovedSchema, ../contract/src/features/team/team.responses.ts:33
interface Output {
  success: true;
  removedUserId: string;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `organization_inbox_claim` (aggregate `organization_inbox_claim`)

Declared at `src/eventing/inbox-claim.pipeline.ts:43`. Events: `inboxClaimRefusedEventSchema`.

| Kind            | Name                     | Handles                                             | Declared at                               |
| --------------- | ------------------------ | --------------------------------------------------- | ----------------------------------------- |
| command         | `refuseInboxClaim`       | –                                                   | `src/eventing/inbox-claim.pipeline.ts:48` |
| process manager | `inboxClaimDeactivation` | intents `deactivate` (outbox)                       | `src/eventing/inbox-claim.pipeline.ts:58` |
| peer subscriber | `inboxClaimUserCreated`  | `lw.user.created` from [user](../../user/README.md) | `src/eventing/inbox-claim.pipeline.ts:49` |

### Pipeline `organization_audit` (aggregate `organization_audit`)

Declared at `src/eventing/organization-audit.pipeline.ts:46`. Events: `organizationAuditRecordedEventSchema`.

| Kind            | Name                | Handles                                                                                                                | Declared at                                      |
| --------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| command         | `recordAudit`       | –                                                                                                                      | `src/eventing/organization-audit.pipeline.ts:51` |
| process manager | `organizationAudit` | every 1 d (`ORGANIZATION_AUDIT_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `pruneAudit`, `recordAudit` (outbox) | `src/eventing/organization-audit.pipeline.ts:52` |

### Pipeline `organization_lifecycle` (aggregate `organization`)

Declared at `src/eventing/organization-lifecycle.pipeline.ts:152`. Events: `organizationSignedUpEventSchema`, `membersInvitedEventSchema`, `inviteAcceptedEventSchema`, `integrationMethodChosenEventSchema`, `personalWorkspaceProvisionedEventSchema`, `personalTeamCreatedEventSchema`, `personalWorkspaceArchivedEventSchema`, `personalWorkspaceRevivedEventSchema`, `personalWorkspaceFeaturesChangedEventSchema`, `organizationPresenceSettingChangedEventSchema`, `organizationTraceSharingDisabledEventSchema`, `organizationDocsPlaygroundSessionsDisabledEventSchema`, `organizationMemberDisabledEventSchema`, `organizationMemberEnabledEventSchema`, `organizationMemberRemovedEventSchema`, `organizationMemberDepartmentChangedEventSchema`, `organizationMemberRoleChangedEventSchema`, `organizationMemberAdmittedEventSchema`, `organizationCreatedEventSchema`, `organizationMemberListedEventSchema`.

| Kind    | Name                                     | Handles | Declared at                                           |
| ------- | ---------------------------------------- | ------- | ----------------------------------------------------- |
| command | `recordSignedUp`                         | –       | `src/eventing/organization-lifecycle.pipeline.ts:178` |
| command | `recordMembersInvited`                   | –       | `src/eventing/organization-lifecycle.pipeline.ts:179` |
| command | `recordInviteAccepted`                   | –       | `src/eventing/organization-lifecycle.pipeline.ts:180` |
| command | `recordIntegrationMethodChosen`          | –       | `src/eventing/organization-lifecycle.pipeline.ts:181` |
| command | `recordPersonalWorkspaceProvisioned`     | –       | `src/eventing/organization-lifecycle.pipeline.ts:182` |
| command | `recordPersonalTeamCreated`              | –       | `src/eventing/organization-lifecycle.pipeline.ts:183` |
| command | `recordPersonalWorkspaceArchived`        | –       | `src/eventing/organization-lifecycle.pipeline.ts:184` |
| command | `recordPersonalWorkspaceRevived`         | –       | `src/eventing/organization-lifecycle.pipeline.ts:185` |
| command | `recordPersonalWorkspaceFeaturesChanged` | –       | `src/eventing/organization-lifecycle.pipeline.ts:186` |
| command | `recordPresenceSettingChanged`           | –       | `src/eventing/organization-lifecycle.pipeline.ts:190` |
| command | `recordTraceSharingDisabled`             | –       | `src/eventing/organization-lifecycle.pipeline.ts:191` |
| command | `recordDocsPlaygroundSessionsDisabled`   | –       | `src/eventing/organization-lifecycle.pipeline.ts:192` |
| command | `recordMemberDisabled`                   | –       | `src/eventing/organization-lifecycle.pipeline.ts:196` |
| command | `recordMemberEnabled`                    | –       | `src/eventing/organization-lifecycle.pipeline.ts:197` |
| command | `recordMemberRemoved`                    | –       | `src/eventing/organization-lifecycle.pipeline.ts:198` |
| command | `recordMemberDepartmentChanged`          | –       | `src/eventing/organization-lifecycle.pipeline.ts:199` |
| command | `recordMemberRoleChanged`                | –       | `src/eventing/organization-lifecycle.pipeline.ts:200` |
| command | `recordMemberAdmitted`                   | –       | `src/eventing/organization-lifecycle.pipeline.ts:201` |
| command | `recordCreated`                          | –       | `src/eventing/organization-lifecycle.pipeline.ts:202` |
| command | `recordMemberListed`                     | –       | `src/eventing/organization-lifecycle.pipeline.ts:203` |

### Pipeline `organization_private_dataplane_recorder` (aggregate `global`)

Declared at `src/eventing/organization-private-dataplane.pipeline.ts:33`.

| Kind            | Name                       | Handles                                                                                         | Declared at                                                  |
| --------------- | -------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| process manager | `privateDataplaneRecorder` | every 5 min (`PRIVATE_DATAPLANE_RECORD_INTERVAL_MS = 5 * 60 * 1000`); intents `record` (outbox) | `src/eventing/organization-private-dataplane.pipeline.ts:38` |

### Pipeline `organization_seat_hold_check` (aggregate `global`)

Declared at `src/eventing/seat-hold-check.pipeline.ts:39`.

| Kind            | Name            | Handles                                                                              | Declared at                                   |
| --------------- | --------------- | ------------------------------------------------------------------------------------ | --------------------------------------------- |
| process manager | `seatHoldCheck` | every 1 h (`SEAT_HOLD_CHECK_INTERVAL_MS = 60 * 60 * 1000`); intents `check` (outbox) | `src/eventing/seat-hold-check.pipeline.ts:45` |

### Pipeline `organization_seat_limit` (aggregate `organization_seat_limit`)

Declared at `src/eventing/seat-limit.pipeline.ts:18`. Events: `seatLimitReachedEventSchema`.

| Kind    | Name                     | Handles | Declared at                              |
| ------- | ------------------------ | ------- | ---------------------------------------- |
| command | `recordSeatLimitReached` | –       | `src/eventing/seat-limit.pipeline.ts:23` |

### Pipeline `organization_seat_peak` (aggregate `organization_seat_peak`)

Declared at `src/eventing/seat-peak.pipeline.ts:66`. Events: `seatChangedEventSchema`, `seatSnapshotTakenEventSchema`.

| Kind            | Name                   | Handles                                                                                                                   | Declared at                             |
| --------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| command         | `recordSeatChanged`    | –                                                                                                                         | `src/eventing/seat-peak.pipeline.ts:71` |
| command         | `recordSeatSnapshot`   | –                                                                                                                         | `src/eventing/seat-peak.pipeline.ts:72` |
| process manager | `organizationSeatPeak` | every 1 d (`SEAT_PEAK_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `pruneSeatChanges`, `recordSeatChanged` (outbox) | `src/eventing/seat-peak.pipeline.ts:74` |
| subscriber      | `seatPeakFold`         | –                                                                                                                         | `src/eventing/seat-peak.pipeline.ts:73` |

### Pipeline `signup_card` (aggregate `signup_card`)

Declared at `src/eventing/sign-up-card.pipeline.ts:46`. Events: `signUpCardEventRecordedEventSchema`.

| Kind            | Name                     | Handles                                                                         | Declared at                                |
| --------------- | ------------------------ | ------------------------------------------------------------------------------- | ------------------------------------------ |
| command         | `recordSignUpCardEvent`  | –                                                                               | `src/eventing/sign-up-card.pipeline.ts:51` |
| subscriber      | `signUpCardSync`         | `lw.organization.sign_up_card_event_recorded` from [organization](../README.md) | `src/eventing/sign-up-card.pipeline.ts:52` |
| peer subscriber | `signUpCardAuthBlocked`  | `lw.auth.sign_up_blocked` from [auth](../../auth/README.md)                     | `src/eventing/sign-up-card.pipeline.ts:59` |
| peer subscriber | `signUpCardUserCreated`  | `lw.user.created` from [user](../../user/README.md)                             | `src/eventing/sign-up-card.pipeline.ts:67` |
| peer subscriber | `signUpCardSsoJoined`    | `lw.identity.sso_joined` from [identity](../../identity/README.md)              | `src/eventing/sign-up-card.pipeline.ts:77` |
| peer subscriber | `signUpCardSsoAutoAdded` | `lw.auth.sso_auto_added` from [auth](../../auth/README.md)                      | `src/eventing/sign-up-card.pipeline.ts:82` |

### Pipeline `signup_screening` (aggregate `signup_screening`)

Declared at `src/eventing/sign-up-screening.pipeline.ts:103`. Events: `signUpScreenedEventSchema`, `signUpScreeningAcceptedEventSchema`, `signUpScreeningSwitchedOffEventSchema`, `signUpScreeningRefusedEventSchema`.

| Kind            | Name                               | Handles                                                                                                                          | Declared at                                      |
| --------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| command         | `recordSignUpScreened`             | –                                                                                                                                | `src/eventing/sign-up-screening.pipeline.ts:113` |
| command         | `acceptSignUpScreening`            | –                                                                                                                                | `src/eventing/sign-up-screening.pipeline.ts:114` |
| command         | `recordSignUpScreeningSwitchedOff` | –                                                                                                                                | `src/eventing/sign-up-screening.pipeline.ts:115` |
| process manager | `signUpRefusalDigest`              | every 15 min (`SIGN_UP_REFUSAL_DIGEST_INTERVAL_MS = 15 * 60 * 1000`); intents `digest` (outbox)                                  | `src/eventing/sign-up-screening.pipeline.ts:147` |
| process manager | `signUpAttemptSweep`               | every 1 d (`SIGN_UP_ATTEMPT_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `sweep` (outbox)                                  | `src/eventing/sign-up-screening.pipeline.ts:155` |
| subscriber      | `signUpScreenedCard`               | `lw.organization.sign_up_screened` from [organization](../README.md)                                                             | `src/eventing/sign-up-screening.pipeline.ts:117` |
| subscriber      | `signUpReviewCard`                 | `lw.organization.sign_up_screening_accepted`, `lw.organization.sign_up_screening_switched_off` from [organization](../README.md) | `src/eventing/sign-up-screening.pipeline.ts:126` |
| subscriber      | `signUpScreenedTrace`              | `lw.organization.sign_up_screened` from [organization](../README.md)                                                             | `src/eventing/sign-up-screening.pipeline.ts:140` |
| peer subscriber | `signUpAttemptsUserErased`         | `lw.user.erased` from [user](../../user/README.md)                                                                               | `src/eventing/sign-up-screening.pipeline.ts:167` |
| peer subscriber | `signUpReviewUserDeactivated`      | `lw.user.deactivated` from [user](../../user/README.md)                                                                          | `src/eventing/sign-up-screening.pipeline.ts:173` |

## Configuration

| Kind   | Leaf                               | Environment variable                    | Declared at                                  |
| ------ | ---------------------------------- | --------------------------------------- | -------------------------------------------- |
| secret | `internalSlackSignupsWebhook`      | `SLACK_CHANNEL_SIGNUPS`                 | `src/app/organization.app.ts:449`            |
| secret | `internalSlackBotToken`            | `SLACK_BUG_REPORTS_BOT_TOKEN`           | `src/app/organization.app.ts:450`            |
| secret | `signUpScreeningGatewayKey`        | `SIGN_UP_SCREENING_GATEWAY_KEY`         | `src/app/organization.app.ts:451`            |
| secret | `signUpCompanyScreeningGatewayKey` | `SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY` | `src/app/organization.app.ts:452`            |
| config | `slackApiBase`                     | `SLACK_API_BASE`                        | `../contract/src/organization.config.ts:30`  |
| config | `signUp.mode`                      | `SIGN_UP_MODE`                          | `../contract/src/organization.config.ts:32`  |
| config | `signUp.allowedDomains`            | `SIGN_UP_ALLOWED_DOMAINS`               | `../contract/src/organization.config.ts:33`  |
| config | `signUp.adminEmails`               | `ADMIN_EMAILS`                          | `../contract/src/organization.config.ts:34`  |
| config | `signUp.disposableEmails`          | `SIGN_UP_DISPOSABLE_EMAILS`             | `../contract/src/organization.config.ts:36`  |
| config | `signUp.screening`                 | `SIGN_UP_SCREENING`                     | `../contract/src/organization.config.ts:44`  |
| config | `signUp.screeningModel`            | `SIGN_UP_SCREENING_MODEL`               | `../contract/src/organization.config.ts:55`  |
| config | `signUp.screeningPromptProject`    | `SIGN_UP_SCREENING_PROMPT_PROJECT`      | `../contract/src/organization.config.ts:66`  |
| config | `signUp.runnerGate`                | `SIGN_UP_RUNNER_GATE`                   | `../contract/src/organization.config.ts:75`  |
| config | `signUp.slackChannelId`            | `SLACK_SIGNUPS_CHANNEL_ID`              | `../contract/src/organization.config.ts:83`  |
| config | `signUp.companySeriesWindowHours`  | `SIGN_UP_COMPANY_SERIES_WINDOW_HOURS`   | `../contract/src/organization.config.ts:88`  |
| config | `signUp.companySeriesMinMatches`   | `SIGN_UP_COMPANY_SERIES_MIN_MATCHES`    | `../contract/src/organization.config.ts:93`  |
| config | `signUp.restrictEmailAliases`      | `SIGN_UP_RESTRICT_EMAIL_ALIASES`        | `../contract/src/organization.config.ts:98`  |
| config | `publicBaseUrl`                    | `BASE_HOST`                             | `../contract/src/organization.config.ts:100` |
| config | `gateway.internalUrl`              | `LW_GATEWAY_INTERNAL_URL`               | `../contract/src/organization.config.ts:103` |
| config | `gateway.publicUrl`                | `LW_GATEWAY_PUBLIC_URL`                 | `../contract/src/organization.config.ts:104` |
| config | `gateway.legacyUrl`                | `LW_GATEWAY_BASE_URL`                   | `../contract/src/organization.config.ts:105` |
| config | `isSaas`                           | `IS_SAAS`                               | `../contract/src/organization.config.ts:108` |

<!-- readme:generated:end -->
