# @langwatch/account-suspension-process

The server half of [account-suspension](../README.md). It records one suspension row per person, runs each step through the owning module's API (user, auth, api-key, gateway, automation, workflow, organization, audit log), keeps the steps that failed so the next run finishes them, and lifts a suspension with a compare-and-set claim. The Ops procedures verify the operator's passkey over the exact decision before anything runs. See [ADR-209](../../../dev/docs/adr/209-suspend-an-abusive-account-in-one-step.md).

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("account-suspension").withRepositories(accountSuspensionRepositories).withApi(AccountSuspensionModule).withTransports(accountSuspensionTrpcTransport)`, `src/account-suspension.module.ts:11`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`AccountSuspensionApi`)

The one operation that suspends an abusive account, and its undo (ADR-209). Peers call `suspend`; the Ops page calls the passkey-signed procedures, which run the same operation.

Peers call these through the token, declared at `../contract/src/account-suspension.api.ts:24`; nothing else in this package is public.

#### `suspend`

Retires the person, ends their credentials and stops what runs where only they belong.

```typescript
suspend(input: { userId: string; reason: string; actor: AccountSuspensionActor; }): Promise<AccountSuspensionResult>;
```

#### `unsuspend`

Gives back sign-in and the runners; keys, sessions, CLI logins and triggers stay off.

```typescript
unsuspend(input: { userId: string; reason: string; operatorUserId: string; }): Promise<AccountUnsuspensionResult>;
```

#### `previewSuspension`

What a suspension of this person would change; changes nothing.

```typescript
previewSuspension(input: AccountSuspensionCaller & { userId: string }): Promise<AccountSuspensionPreview>;
```

#### `overview`

The Ops page: the newest suspensions, and whether the operator can sign.

```typescript
overview(input: AccountSuspensionCaller): Promise<AccountSuspensionList>;
```

#### `decisionOptions`

The ceremony over the hash of the decision and the person's current suspension.

```typescript
decisionOptions(input: AccountSuspensionCaller & AccountSuspensionDecision): Promise<AccountSuspensionCeremony>;
```

#### `decide`

Verifies the passkey over that same hash, then runs the decision.

```typescript
decide(input: AccountSuspensionCaller & AccountSuspensionSignedDecision): Promise<AccountSuspensionDecided>;
```

## REST transport

None: this module declares no REST family.

## tRPC transport

### `accountSuspension`

Contract `../contract/src/account-suspension.trpc.ts:18`, router `src/transport/account-suspension.trpc.ts:17`.

| Procedure                           | Kind     | Gate                             | Input                                   | Output                            |
| ----------------------------------- | -------- | -------------------------------- | --------------------------------------- | --------------------------------- |
| `accountSuspension.overview`        | query    | Platform permission `ops:manage` | inline                                  | `accountSuspensionListSchema`     |
| `accountSuspension.preview`         | query    | Platform permission `ops:manage` | `accountSuspensionUserInputSchema`      | `accountSuspensionPreviewSchema`  |
| `accountSuspension.decisionOptions` | mutation | Platform permission `ops:manage` | `accountSuspensionDecisionSchema`       | `accountSuspensionCeremonySchema` |
| `accountSuspension.decide`          | mutation | Platform permission `ops:manage` | `accountSuspensionSignedDecisionSchema` | `accountSuspensionDecidedSchema`  |

```typescript
// accountSuspension.overview
// Input: inline, ../contract/src/account-suspension.trpc.ts:20
type Input = unknown;
type Output = z.infer<typeof accountSuspensionListSchema>; // ../contract/src/account-suspension.ts:271

// accountSuspension.preview
// Input: accountSuspensionUserInputSchema, ../contract/src/account-suspension.ts:207
interface Input {
  userId: string;
}
type Output = z.infer<typeof accountSuspensionPreviewSchema>; // ../contract/src/account-suspension.ts:152

// accountSuspension.decisionOptions
// Input: accountSuspensionDecisionSchema, ../contract/src/account-suspension.ts:221
interface Input {
  action: "suspend" | "unsuspend";
  userId: string;
  reason: string;
}
type Output = z.infer<typeof accountSuspensionCeremonySchema>; // ../contract/src/account-suspension.ts:250

// accountSuspension.decide
type Input = z.infer<typeof accountSuspensionSignedDecisionSchema>; // ../contract/src/account-suspension.ts:236
type Output = z.infer<typeof accountSuspensionDecidedSchema>; // ../contract/src/account-suspension.ts:261
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

None: account-suspension declares no pipeline, process manager, subscriber or task.

## Configuration

None: no `static secrets` or `static config` leaf.

<!-- readme:generated:end -->
