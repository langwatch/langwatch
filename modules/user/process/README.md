# @langwatch/user-process

The server half of [user](../README.md). Users: profiles and avatars, account and single sign-on status, and the sign-in record.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("user").withRepositories(userRepositories).withChannels(userChannels).withApi(UserModule).withTransports(meRest, userAvatarRest, userTrpcTransport).withEventing(userLifecycleEventing).withTasks(…).withMigrations(…)`, `src/user.module.ts:19`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`UserApi`)

Portable User use cases exposed to process peers and transports.

Peers call these through the token, declared at `../contract/src/user.api.ts:71`; nothing else in this package is public.

#### `findById`

```typescript
findById(input: { id: string }): Promise<UserProfile | null>;
```

#### `updateProfile`

Changes the name only; an address change is `updateEmail`, behind auth's door.

```typescript
updateProfile(input: UpdateUserProfileInput): Promise<UserProfile>;
```

#### `updateEmail`

Writes a normalized address and nothing else; auth's door ends the sessions after it.

```typescript
updateEmail(input: UpdateUserEmailInput): Promise<UserProfile>;
```

#### `personalCallerFor`

```typescript
personalCallerFor(input: { project: { isPersonal: boolean; ownerUserId: string | null }; callerUserId: string | undefined; }): string;
```

#### `getProfiles`

```typescript
getProfiles(input: UserProfilesInput): Promise<UserFullProfile[]>;
```

#### `getAccountInfo`

```typescript
getAccountInfo(input: UserIdInput): Promise<UserAccountInfo>;
```

#### `getSsoStatus`

```typescript
getSsoStatus(input: UserIdInput): Promise<UserSsoStatus>;
```

#### `updateLastLogin`

```typescript
updateLastLogin(input: UserIdInput): Promise<void>;
```

#### `recordSignIn`

Stamps the sign-in unless an operator is browsing as this account.

```typescript
recordSignIn(input: { caller: UserCaller }): Promise<void>;
```

#### `getTraceExplorerTourPreference`

```typescript
getTraceExplorerTourPreference(input: UserIdInput): Promise<UserTourPreference>;
```

#### `dismissTraceExplorerTour`

```typescript
dismissTraceExplorerTour(input: UserIdInput): Promise<UserTourPreference>;
```

#### `getDismissedTours`

The page tours this person has closed, on any project or device.

```typescript
getDismissedTours(input: UserIdInput): Promise<UserDismissedTours>;
```

#### `dismissTour`

Records that this person closed a tour; closing it again changes nothing.

```typescript
dismissTour(input: UserDismissTourInput): Promise<UserDismissedTours>;
```

#### `getLangyCodeAccessPreference`

```typescript
getLangyCodeAccessPreference(input: UserIdInput): Promise<UserCodeAccessPreference>;
```

#### `setLangyCodeAccessPreference`

```typescript
setLangyCodeAccessPreference(input: UserIdInput & UserCodeAccessPreference): Promise<void>;
```

#### `getNotificationPreference`

The person's own answer about one topic's browser notifications.

```typescript
getNotificationPreference(input: UserNotificationTopicInput): Promise<UserNotificationPreference>;
```

#### `setNotificationPreference`

```typescript
setNotificationPreference(input: SetUserNotificationPreferenceInput): Promise<UserNotificationPreferenceSaved>;
```

#### `isOperator`

Whether the account behind an id holds the platform-operator grant.

```typescript
isOperator(input: { userId: string }): Promise<boolean>;
```

#### `searchForOperators`

Accounts whose id, name or address holds the query, for a platform operator's search.

```typescript
searchForOperators(input: { query: string; limit: number }): Promise<UserProfile[]>;
```

#### `findByEmail`

The account holding an address, matched on its stored lower-cased form, however typed.

```typescript
findByEmail(input: UserEmailInput): Promise<UserProfile | null>;
```

#### `findInboxHolders`

The accounts stored under any spelling of one inbox (`inboxOf` in organization-contract), oldest first.

```typescript
findInboxHolders(input: Readonly<{ inbox: string }>): Promise<InboxHolder[]>;
```

#### `findSignInAccounts`

The accounts behind one address, matched the way sign-in matches it, as ids, method codes, flags and times only (ADR-202). Empty when there is none or the text is no address.

```typescript
findSignInAccounts(input: Readonly<{ email: string }>): Promise<UserSignInAccount[]>;
```

#### `listEmailVerifications`

A page of active accounts' address confirmation, by last change then id: strictly after `after`, changed at or before `upTo` (epoch ms), `userIds` narrowing it. Ties page by id, so a walk skips nobody. `limit` is clamped to 1..500.

```typescript
listEmailVerifications(input: UserEmailVerificationsInput): Promise<UserEmailVerification[]>;
```

#### `create`

Mints a directory account with no sign-in method of its own.

```typescript
create(input: CreateUserInput): Promise<UserProfile>;
```

#### `recordCreated`

Commits the created fact for an account Better Auth wrote itself (social and single sign-on sign-up), which never passes a mint here. Keyed by the user, so a repeat records nothing new.

```typescript
recordCreated(input: UserIdInput): Promise<void>;
```

#### `createPasskeyUser`

Mints an account whose only sign-in method is the passkey about to be registered.

```typescript
createPasskeyUser(input: CreatePasskeyUserInput): Promise<CreatedUser>;
```

#### `adoptUnconfirmedAccount`

An address proof adopts the unfinished account on it: one transaction confirms the address and drops every sign-in method set before the proof; memberships stay (rulings 2026-10-06).

```typescript
adoptUnconfirmedAccount(input: UserEmailInput): Promise<AdoptUnconfirmedAccountOutcome>;
```

#### `markEmailConfirmed`

Confirms the account's address in place, only while it still holds `email`, keeping every sign-in method. Called by the owner of a flow that proved it (ADR-220 decisions 6 and 7).

```typescript
markEmailConfirmed(input: MarkEmailConfirmedInput): Promise<EmailConfirmationOutcome>;
```

#### `adoptByPasswordReset`

A completed password reset proves the address: an unconfirmed account drops every link, passkey and two-step enrolment but the password the reset set, in one transaction, and stays unconfirmed for the caller to confirm last. A confirmed account keeps them all (ADR-220, 6).

```typescript
adoptByPasswordReset(input: MarkEmailConfirmedInput): Promise<ProofAdoption>;
```

#### `adoptByFederatedSignIn`

A single sign-on that vouches for the address proves it: an unconfirmed account drops every way in and two-step enrolment but `vouchedBy`, in one transaction, and stays unconfirmed for the caller to confirm last. A confirmed account keeps them all (ADR-220 decision 6).

```typescript
adoptByFederatedSignIn(input: AdoptByFederatedSignInInput): Promise<ProofAdoption>;
```

#### `countFederatedAdoptionDrops`

What that adoption would remove now, committing nothing: each way in but `vouchedBy`, each passkey and two-step enrolment. Zero once confirmed or holding another address.

```typescript
countFederatedAdoptionDrops(input: AdoptByFederatedSignInInput): Promise<number>;
```

#### `registerCredentialAccount`

Mints the account auth's register door cleared, its address proof already spent (D-A1U-2).

```typescript
registerCredentialAccount(input: CredentialAccountInput): Promise<CreatedUser>;
```

#### `hasPassword`

```typescript
hasPassword(input: UserIdInput): Promise<boolean>;
```

#### `setFirstPassword`

```typescript
setFirstPassword(input: SetFirstUserPasswordInput): Promise<SetFirstUserPasswordResult>;
```

#### `findPasswordHolders`

Holders of a credential password, oldest id first; `emails` narrows to those addresses, matched in any case. Read by auth's require-password-reset task.

```typescript
findPasswordHolders(input: { emails: readonly string[] | null }): Promise<PasswordHolder[]>;
```

#### `markPasswordResetRequired`

Marks these users' passwords as requiring a reset now; a mark already set keeps its time.

```typescript
markPasswordResetRequired(input: { userIds: readonly string[] }): Promise<{ marked: number }>;
```

#### `getPasskeyOffer`

Whether to offer this person a passkey or two-step verification now, on this session.

```typescript
getPasskeyOffer(input: UserIdInput & { sessionId: string | null }): Promise<UserSecureAccountOffer>;
```

#### `dismissPasskeyNudge`

```typescript
dismissPasskeyNudge(input: UserIdInput): Promise<void>;
```

#### `findJoinOfferDismissedDomains`

The company domains this person said "no thanks" to being offered (D12).

```typescript
findJoinOfferDismissedDomains(input: UserIdInput): Promise<string[]>;
```

#### `dismissJoinOffer`

Remembers a "no thanks" for one domain; saying it twice changes nothing.

```typescript
dismissJoinOffer(input: UserIdInput & { domain: string }): Promise<void>;
```

#### `rotatePassword`

Verifies the current password and replaces it, as ONE operation.

```typescript
rotatePassword(input: RotateUserPasswordInput): Promise<UserPasswordRotationOutcome>;
```

#### `findAuth0DatabaseAccount`

The Auth0 database identity, or absent where the person holds only social ones.

```typescript
findAuth0DatabaseAccount(input: { userId: string; }): Promise<{ providerAccountId: string } | null>;
```

#### `listLinkedAccounts`

```typescript
listLinkedAccounts(input: { userId: string }): Promise<UserLinkedAccount[]>;
```

#### `findHeldBackSignInMethods`

Mounted sign-in providers a release flag holds back, so Settings offers none of them.

```typescript
findHeldBackSignInMethods(): Promise<string[]>;
```

#### `unlinkAccount`

```typescript
unlinkAccount(input: UnlinkUserAccountInput): Promise<UnlinkUserAccountOutcome>;
```

#### `unlinkOwnAccount`

Removes one of the caller's own sign-in methods, refusing the last one.

```typescript
unlinkOwnAccount(input: UnlinkUserAccountInput): Promise<void>;
```

#### `deactivate`

Retires an account, never the last active operator, in one write; records no fact.

```typescript
deactivate(input: UserLifecycleChangeInput): Promise<UserProfile>;
```

#### `recordDeactivated`

Records a written retirement as user's fact, at the instant the database stamped.

```typescript
recordDeactivated(input: UserLifecycleChangeInput): Promise<void>;
```

#### `reactivate`

Refuses `user_suspended` while a suspension holds the account (ADR-209).

```typescript
reactivate(input: UserLifecycleChangeInput): Promise<UserProfile>;
```

#### `setSuspensionHold`

Sets or releases a suspension's hold on the account, so no other path reactivates it. The hold belongs to the suspension that set it last; a release by another clears nothing. With `from`, the hold changes hands only while suspension `from` still holds it.

```typescript
setSuspensionHold(input: { id: string; held: boolean; suspensionId: string; from?: string; }): Promise<void>;
```

#### `reactivateAccount`

Restores a retired account. Operators only.

```typescript
reactivateAccount(input: { userId: string; caller: UserCaller }): Promise<void>;
```

#### `setAvatar`

```typescript
setAvatar(input: SetUserAvatarInput): Promise<UserAvatarResult>;
```

#### `setOwnAvatar`

Throttles, then stores the caller's own uploaded photo.

```typescript
setOwnAvatar(input: SetOwnAvatarInput): Promise<UserAvatarResult>;
```

#### `removeAvatar`

```typescript
removeAvatar(input: RemoveUserAvatarInput): Promise<void>;
```

#### `getAvatarUrl`

A signed URL for an uploaded avatar; anything that is not one is refused as not found.

```typescript
getAvatarUrl(input: UserAvatarRestParams): Promise<UserAvatarUrl>;
```

#### `findLastHomePath`

```typescript
findLastHomePath(input: UserIdInput): Promise<string | null>;
```

#### `setLastHomePath`

```typescript
setLastHomePath(input: SetUserHomePathInput): Promise<void>;
```

#### `requestBudgetIncrease`

```typescript
requestBudgetIncrease(input: UserApiRequestBudgetIncreaseInput & { userId: string }): Promise<UserBudgetIncreaseRequested>;
```

#### `getHomePagePickerState`

```typescript
getHomePagePickerState(input: { userId: string; organizationId: string; }): Promise<UserHomePagePickerState>;
```

#### `getKeyProject`

The identity of the project a calling key belongs to, for `/api/me/project`.

```typescript
getKeyProject(input: { projectId: string }): Promise<MeProject>;
```

#### `countUsage`

The usage report's figures (ADR-156, section 10).

```typescript
countUsage(): Promise<UserUsageCount>;
```

#### `countUsageForMembers`

The same figures for one organization, counted over the members the caller names.

```typescript
countUsageForMembers(input: { memberUserIds: readonly string[] }): Promise<UserUsageCount>;
```

#### `findSignedInSince`

Which of these people last signed in at or after `since` (epoch ms).

```typescript
findSignedInSince(input: { userIds: readonly string[]; since: number; }): Promise<readonly string[]>;
```

#### `hasAccountOnDomain`

Whether anybody with an address on this domain has an account; no address leaves.

```typescript
hasAccountOnDomain(input: { domain: string }): Promise<boolean>;
```

#### `findCreatedSince`

Accounts created at or after `since` (epoch ms), newest first, install-wide for an operator's read. `limit` is clamped to 1..500.

```typescript
findCreatedSince(input: { since: number; limit: number }): Promise<UserProfile[]>;
```

#### `findAccountsOnDomain`

Accounts whose address is on `domain` or a subdomain of it, oldest first, install-wide; only ids and creation times leave. Callers pass the lower-case ASCII form; the Unicode form matches too. `limit` is clamped to 1..500.

```typescript
findAccountsOnDomain(input: { domain: string; limit: number }): Promise<UserAccountOnDomain[]>;
```

#### `hasAnyAccount`

Whether the installation holds any account at all; false only on a fresh install.

```typescript
hasAnyAccount(): Promise<boolean>;
```

#### `isFirstCreatedAccount`

Whether this account is the install's first-created one, deactivated or not. Once the first account was erased no remaining one is.

```typescript
isFirstCreatedAccount(input: { userId: string }): Promise<boolean>;
```

## REST transport

### `meRest`

|             |                               |
| ----------- | ----------------------------- |
| Declared at | `src/transport/me.rest.ts:13` |
| Base URL    | `/api/me`, twin `/api/v1/me`  |
| Addressing  | dated                         |
| Credential  | project                       |
| Versions    | `2026-08-07`                  |

#### `GET /project` · `getApiMeProject`

Identity of the project the calling API key belongs to: id, name, slug and whether it is a personal workspace project. Answers any API key bound to the project, an ingestion key holding only traces:create included, so a client (the CLI's identity notice, a widget, a traces link) can say which project a key targets without any further access.

Authenticated: Any key bound to a project, an ingestion key holding only traces:create included, reads only that project's identity (id, name, slug, isPersonal), which the door resolved from the key itself. Declared at `src/transport/me.rest.ts:17`.

Answers at `/api/me/project`, `/api/v1/me/project`; also, undocumented, `/api/me/2026-08-07/project`, `/api/v1/me/2026-08-07/project`, `/api/me/latest/project`, `/api/v1/me/latest/project`.

```typescript
// Response: meProjectResponseSchema, ../contract/src/user-rest.schemas.ts:19
interface Response {
  id: string;
  name: string;
  slug: string;
  isPersonal: boolean;
}
```

### `userAvatarRest`

|             |                                        |
| ----------- | -------------------------------------- |
| Declared at | `src/transport/user-avatar.rest.ts:36` |
| Base URL    | none: each route's path is its address |
| Addressing  | literal                                |
| Credential  | project                                |

#### `GET,HEAD /api/user-avatar/:projectId/:userAvatarId` · `readUserAvatarBytes`

Deferred scope: a key reads the avatars its own project stores, which the runtime pins; the object's purpose and owner kind are what gate the bytes. Declared at `src/transport/user-avatar.rest.ts:43`.

Answers at `/api/user-avatar/:projectId/:userAvatarId`, `/api/v1/user-avatar/:projectId/:userAvatarId`.

```typescript
// Params: userAvatarRestParamsSchema, ../contract/src/user-rest.schemas.ts:32
interface Params {
  projectId: string;
  userAvatarId: string;
}
// Response: inline, src/transport/user-avatar.rest.ts:47
type Response = unknown;
```

## tRPC transport

### `user`

Contract `../contract/src/user.trpc.ts:43`, router `src/transport/user.trpc.ts:40`.

| Procedure                             | Kind     | Gate                                                                                                                                                           | Input                                         | Output                                  |
| ------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------- |
| `user.getAvatarUrl`                   | query    | No permission: a photo shows wherever a person is shown, across organizations; the object's purpose and owner kind gate it                                     | `userAvatarRestParamsSchema`                  | `userAvatarUrlSchema`                   |
| `user.getTraceExplorerTourPreference` | query    | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userTourPreferenceSchema`              |
| `user.dismissTraceExplorerTour`       | mutation | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userTourPreferenceSchema`              |
| `user.getDismissedTours`              | query    | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userDismissedToursSchema`              |
| `user.dismissTour`                    | mutation | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiDismissTourInputSchema`               | `userDismissedToursSchema`              |
| `user.getNotificationPreference`      | query    | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiNotificationTopicInputSchema`         | `userNotificationPreferenceSchema`      |
| `user.setNotificationPreference`      | mutation | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiSetNotificationPreferenceInputSchema` | `userNotificationPreferenceSavedSchema` |
| `user.isAdmin`                        | query    | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userApiIsAdminSchema`                  |
| `user.updateLastLogin`                | mutation | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | –                                       |
| `user.getSsoStatus`                   | query    | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userSsoStatusSchema`                   |
| `user.getAccountInfo`                 | query    | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userAccountInfoSchema`                 |
| `user.getLinkedAccounts`              | query    | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userApiLinkedAccountsSchema`           |
| `user.getHeldBackSignInMethods`       | query    | No permission: the same answer for every signed-in person on this deployment, no tenant's data                                                                 | `userApiEmptyInputSchema`                     | `userApiHeldBackSignInMethodsSchema`    |
| `user.secureAccountNudge`             | query    | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userSecureAccountOfferSchema`          |
| `user.dismissSecureAccountNudge`      | mutation | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userApiSuccessSchema`                  |
| `user.updateName`                     | mutation | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiUpdateNameInputSchema`                | `userApiUpdatedNameSchema`              |
| `user.hasPassword`                    | query    | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userApiHasPasswordSchema`              |
| `user.reactivate`                     | mutation | No permission: operator-only for the named account; the application enforces operator standing itself, against the platform operator list rather than a tenant | `userApiUserInputSchema`                      | `userApiSuccessSchema`                  |
| `user.setAvatar`                      | mutation | Permission `organization:view`                                                                                                                                 | `userApiSetAvatarInputSchema`                 | `userAvatarResultSchema`                |
| `user.removeAvatar`                   | mutation | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiEmptyInputSchema`                     | `userApiSuccessSchema`                  |
| `user.requestBudgetIncrease`          | mutation | Permission `organization:view`                                                                                                                                 | `userApiRequestBudgetIncreaseInputSchema`     | `userApiBudgetIncreaseRequestedSchema`  |
| `user.setLastHomePath`                | mutation | No permission: operates on the session user's own account, so no tenant scope applies                                                                          | `userApiSetLastHomePathInputSchema`           | `userApiOkSchema`                       |
| `user.homePagePickerState`            | query    | Permission `organization:view`                                                                                                                                 | `userApiOrganizationInputSchema`              | `userApiHomePagePickerStateSchema`      |

```typescript
// user.getAvatarUrl
type Input = z.infer<typeof userAvatarRestParamsSchema>; // ../contract/src/user-rest.schemas.ts:32
// Output: userAvatarUrlSchema, ../contract/src/user.ts:522
interface Output {
  url: string;
}

// user.getTraceExplorerTourPreference
// Input: userApiEmptyInputSchema, ../contract/src/user.schemas.ts:19
type Input = Record<string, unknown>;
// Output: userTourPreferenceSchema, ../contract/src/user.ts:373
interface Output {
  dismissed: boolean;
  dismissedAt: unknown | null;
}

// user.dismissTraceExplorerTour
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
type Output = z.infer<typeof userTourPreferenceSchema>; // ../contract/src/user.ts:373

// user.getDismissedTours
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
// Output: userDismissedToursSchema, ../contract/src/user.ts:464
interface Output {
  tours: "online_evaluation_editor"[];
}

// user.dismissTour
// Input: userApiDismissTourInputSchema, ../contract/src/user.schemas.ts:27
interface Input {
  tour: "online_evaluation_editor";
}
type Output = z.infer<typeof userDismissedToursSchema>; // ../contract/src/user.ts:464

// user.getNotificationPreference
// Input: userApiNotificationTopicInputSchema, ../contract/src/user.schemas.ts:37
interface Input {
  topic: "langy" | "staff-access";
}
// Output: userNotificationPreferenceSchema, ../contract/src/user.ts:398
interface Output {
  topic: "langy" | "staff-access";
  choice: "enabled" | "declined" | null;
}

// user.setNotificationPreference
// Input: userApiSetNotificationPreferenceInputSchema, ../contract/src/user.schemas.ts:48
interface Input {
  topic: "langy" | "staff-access";
  choice: "enabled" | "declined";
}
// Output: userNotificationPreferenceSavedSchema, ../contract/src/user.ts:416
interface Output {
  topic: "langy" | "staff-access";
  choice: "enabled" | "declined";
  isAnyTopicEnabled: boolean;
}

// user.isAdmin
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
// Output: userApiIsAdminSchema, ../contract/src/user.responses.ts:22
interface Output {
  isAdmin: boolean;
}

// user.updateLastLogin
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19

// user.getSsoStatus
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
// Output: userSsoStatusSchema, ../contract/src/user.ts:360
interface Output {
  pendingSsoSetup: boolean;
}

// user.getAccountInfo
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
// Output: userAccountInfoSchema, ../contract/src/user.ts:345
interface Output {
  createdAt: unknown;
}

// user.getLinkedAccounts
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
// Output: userApiLinkedAccountsSchema, ../contract/src/user.responses.ts:69
type Output = {
  id: string;
  provider: string;
  providerAccountId: string;
}[];

// user.getHeldBackSignInMethods
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
// Output: userApiHeldBackSignInMethodsSchema, ../contract/src/user.responses.ts:32
interface Output {
  heldBack: string[];
}

// user.secureAccountNudge
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
// Output: userSecureAccountOfferSchema, ../contract/src/user.ts:650
interface Output {
  offer: boolean;
  passkey: boolean;
  twoStep: boolean;
  signedInWith: "password" | "passkey" | "federated" | "unknown";
}

// user.dismissSecureAccountNudge
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
// Output: userApiSuccessSchema, ../contract/src/user.responses.ts:12
interface Output {
  success: true;
}

// user.updateName
// Input: userApiUpdateNameInputSchema, ../contract/src/user.schemas.ts:56
interface Input {
  name: string;
}
// Output: userApiUpdatedNameSchema, ../contract/src/user.responses.ts:48
interface Output {
  name: string;
}

// user.hasPassword
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
// Output: userApiHasPasswordSchema, ../contract/src/user.responses.ts:40
interface Output {
  hasPassword: boolean;
}

// user.reactivate
// Input: userApiUserInputSchema, ../contract/src/user.schemas.ts:109
interface Input {
  userId: string;
}
type Output = z.infer<typeof userApiSuccessSchema>; // ../contract/src/user.responses.ts:12

// user.setAvatar
// Input: userApiSetAvatarInputSchema, ../contract/src/user.schemas.ts:123
interface Input {
  organizationId: string;
  imageDataUrl: string;
}
// Output: userAvatarResultSchema, ../contract/src/user.ts:516
interface Output {
  image: string;
}

// user.removeAvatar
type Input = z.infer<typeof userApiEmptyInputSchema>; // ../contract/src/user.schemas.ts:19
type Output = z.infer<typeof userApiSuccessSchema>; // ../contract/src/user.responses.ts:12

// user.requestBudgetIncrease
// Input: userApiRequestBudgetIncreaseInputSchema, ../contract/src/user.schemas.ts:147
interface Input {
  organizationId: string;
  scope: string;
  scopeId: string;
  limitUsd: string;
  spentUsd: string;
  period?: string;
  message?: string;
}
// Output: userApiBudgetIncreaseRequestedSchema, ../contract/src/user.responses.ts:79
interface Output {
  ok: true;
  sentTo: string;
}

// user.setLastHomePath
// Input: userApiSetLastHomePathInputSchema, ../contract/src/user.schemas.ts:156
interface Input {
  path: string | null;
}
// Output: userApiOkSchema, ../contract/src/user.responses.ts:17
interface Output {
  ok: true;
}

// user.homePagePickerState
// Input: userApiOrganizationInputSchema, ../contract/src/user.schemas.ts:131
interface Input {
  organizationId: string;
}
// Output: userApiHomePagePickerStateSchema, ../contract/src/user.responses.ts:92
interface Output {
  lastHomePath: string | null;
  firstProjectSlug: string | null;
}
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `user_lifecycle` (aggregate `user_account`)

Declared at `src/eventing/user-lifecycle.pipeline.ts:63`. Events: `userDeactivatedEventSchema`, `userReactivatedEventSchema`, `userRegisteredEventSchema`, `userCreatedEventSchema`, `userErasedEventSchema`.

| Kind            | Name                    | Handles                                                                                                                                              | Declared at                                  |
| --------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| command         | `recordUserDeactivated` | –                                                                                                                                                    | `src/eventing/user-lifecycle.pipeline.ts:74` |
| command         | `recordUserReactivated` | –                                                                                                                                                    | `src/eventing/user-lifecycle.pipeline.ts:75` |
| command         | `recordUserRegistered`  | –                                                                                                                                                    | `src/eventing/user-lifecycle.pipeline.ts:76` |
| command         | `recordUserCreated`     | –                                                                                                                                                    | `src/eventing/user-lifecycle.pipeline.ts:77` |
| command         | `recordUserErased`      | –                                                                                                                                                    | `src/eventing/user-lifecycle.pipeline.ts:78` |
| process manager | `userLifecycleFacts`    | every 1 d (`USER_FACTS_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `pruneFacts`, `recordErased`, `recordRegistered`, `recordCreated` (outbox) | `src/eventing/user-lifecycle.pipeline.ts:79` |

## Configuration

| Kind   | Leaf                | Environment variable      | Declared at                         |
| ------ | ------------------- | ------------------------- | ----------------------------------- |
| config | `publicBaseUrl`     | `BASE_HOST`               | `../contract/src/user.config.ts:13` |
| config | `passkeysEnabled`   | `PASSKEYS_ENABLED`        | `../contract/src/user.config.ts:15` |
| config | `mfaEnrollmentOpen` | `MFA_ENROLLMENT_OPEN`     | `../contract/src/user.config.ts:16` |
| config | `localPasswords`    | `LOCAL_PASSWORDS_ENABLED` | `../contract/src/user.config.ts:17` |

<!-- readme:generated:end -->
