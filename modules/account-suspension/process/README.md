# @langwatch/account-suspension-process

The server half of [account-suspension](../README.md). It records one suspension row per person, runs each step through the owning module's API (user, auth, api-key, gateway, automation, workflow, organization, audit log), keeps the steps that failed so the next run finishes them, and lifts a suspension with a compare-and-set claim. The Ops procedures verify the operator's passkey over the exact decision before anything runs. See [ADR-209](../../../dev/docs/adr/209-suspend-an-abusive-account-in-one-step.md).

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("account-suspension").withRepositories(accountSuspensionRepositories).withApi(AccountSuspensionModule).withTransports(accountSuspensionTrpcTransport).withEventing(accountSuspensionSweepEventing).withEventing(accountSuspensionSignUpRefusalEventing)`, `src/account-suspension.module.ts:13`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`AccountSuspensionApi`)

The one operation that suspends an abusive account, and its undo (ADR-209). Peers call `suspend`; the Ops page calls the passkey-signed procedures, which run the same operation.

Peers call these through the token, declared at `../contract/src/account-suspension.api.ts:25`; nothing else in this package is public.

#### `suspend`

Retires each person, ends their credentials and stops what runs where only they belong. One result per person, in the order named; a refusal for one does not stop the others.

```typescript
suspend(input: { userIds: readonly string[]; reason: string; actor: AccountSuspensionActor; /** * What a passkey signed for each person; a run whose basis changed, or that was signed with * a lift under way, is refused for that person. */ signedBases?: readonly { userId: string; basis: string; liftUnfinished?: boolean }[]; }): Promise<AccountSuspensionBatchResult>;
```

#### `findSuspensionBases`

Each person's basis now, in the order named: what an agent approval signs, and checks again before it runs, so a suspension that changed since is never acted on (ADR-209, decision 12).

```typescript
findSuspensionBases(input: { userIds: readonly string[]; }): Promise<readonly AccountSuspensionBasis[]>;
```

#### `unsuspend`

Gives back sign-in and the runners; keys, sessions, CLI logins and triggers stay off. With `suspensionId`, lifts only that suspension: the one the operator signed.

```typescript
unsuspend(input: { userId: string; reason: string; operatorUserId: string; suspensionId?: string; }): Promise<AccountUnsuspensionResult>;
```

#### `previewSuspension`

What suspending each person would change, or why it would be refused; changes nothing.

```typescript
previewSuspension(input: AccountSuspensionCaller & { userIds: readonly string[] }): Promise<AccountSuspensionPreviewList>;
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

| Procedure                           | Kind     | Gate                             | Input                                   | Output                               |
| ----------------------------------- | -------- | -------------------------------- | --------------------------------------- | ------------------------------------ |
| `accountSuspension.overview`        | query    | Platform permission `ops:manage` | inline                                  | `accountSuspensionListSchema`        |
| `accountSuspension.preview`         | query    | Platform permission `ops:manage` | `accountSuspensionUserInputSchema`      | `accountSuspensionPreviewListSchema` |
| `accountSuspension.decisionOptions` | mutation | Platform permission `ops:manage` | `accountSuspensionDecisionSchema`       | `accountSuspensionCeremonySchema`    |
| `accountSuspension.decide`          | mutation | Platform permission `ops:manage` | `accountSuspensionSignedDecisionSchema` | `accountSuspensionDecidedSchema`     |

```typescript
// accountSuspension.overview
// Input: inline, ../contract/src/account-suspension.trpc.ts:20
type Input = unknown;
type Output = z.infer<typeof accountSuspensionListSchema>; // ../contract/src/account-suspension.ts:413

// accountSuspension.preview
// Input: accountSuspensionUserInputSchema, ../contract/src/account-suspension.ts:332
interface Input {
  userIds: string[];
}
type Output = z.infer<typeof accountSuspensionPreviewListSchema>; // ../contract/src/account-suspension.ts:253

// accountSuspension.decisionOptions
// Input: accountSuspensionDecisionSchema, ../contract/src/account-suspension.ts:346
interface Input {
  action: "suspend" | "unsuspend";
  userIds: string[];
  reason: string;
}
type Output = z.infer<typeof accountSuspensionCeremonySchema>; // ../contract/src/account-suspension.ts:375

// accountSuspension.decide
type Input = z.infer<typeof accountSuspensionSignedDecisionSchema>; // ../contract/src/account-suspension.ts:361
type Output = z.infer<typeof accountSuspensionDecidedSchema>; // ../contract/src/account-suspension.ts:403
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `account_suspension_sign_up_refusal` (aggregate `global`)

Declared at `src/eventing/account-suspension-sign-up-refusal.pipeline.ts:31`.

| Kind            | Name                                      | Handles                                                                                       | Declared at                                                      |
| --------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| peer subscriber | `accountSuspensionSignUpScreeningRefused` | `lw.organization.sign_up_screening_refused` from [organization](../../organization/README.md) | `src/eventing/account-suspension-sign-up-refusal.pipeline.ts:38` |

### Pipeline `account_suspension_sweep` (aggregate `global`)

Declared at `src/eventing/account-suspension-sweep.pipeline.ts:31`.

| Kind            | Name                     | Handles                                                                                        | Declared at                                            |
| --------------- | ------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| process manager | `accountSuspensionSweep` | every 5 min (`ACCOUNT_SUSPENSION_SWEEP_INTERVAL_MS = 5 * 60 * 1000`); intents `sweep` (outbox) | `src/eventing/account-suspension-sweep.pipeline.ts:36` |

## Configuration

None: no `static secrets` or `static config` leaf.

<!-- readme:generated:end -->
