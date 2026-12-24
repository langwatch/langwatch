# ADR-001: Account suspension owns the one suspend and unsuspend operation

**Status:** Accepted

**Behaviour:** [Account suspension](../specs/account-suspension.feature),
[agent path](../../staff-access/specs/staff-access-suspend.feature).
Product decision: [ADR-209](../../../dev/docs/adr/209-suspend-an-abusive-account-in-one-step.md).

## Context

Switching an abusive account off touches the user, auth, API keys, the gateway, triggers,
workflow runners, memberships and the audit log. Each of those already has an owner. The
operation that strings them together, remembers what it changed and undoes it needs one home
that every caller (Ops, an approved agent, and later an automatic detector) shares.

## Decision

The `account-suspension` module owns that operation and the `AccountSuspension` table. One
`AccountSuspensionApi` token is its peer boundary. `AccountSuspensionModule` privately owns the
operation service (suspend, unsuspend, preview) and the decision service (the Ops passkey door).

## Public surfaces and transports

`transport/account-suspension.trpc.ts` declares the Ops page procedures (overview, preview,
decision options, decide), each behind `ops:manage` on the platform. The module has no REST
route: the agent path is staff access's `POST /api/staff-access/ops/suspensions`, which calls
`AccountSuspensionApi.suspend`. The browser half serves `/ops/suspensions`.

## Dependencies

Peers are called only through their `*Api`: Auth (retire the account, passkey ceremony), User
(the person, the suspension hold, reactivation), Organization (members, the membership switch),
Project (project ids), ApiKey, Gateway, Automation and Workflow (one bulk call each), and
AuditLog. Staff access depends on this module; this module depends on no staff access code.

## Persistence

The module claims `AccountSuspension`: one row per suspension, at most one open per person (a
partial unique index), with the prior state it changed. One repository with a Prisma and a
memory backend, proven by one contract test run on both. No other module queries the table.

## Runtime and registration

API, worker and tasks compose the same App. Nothing runs on a schedule; every run is a caller's
decision.

## Environment and configuration

No config leaves and no secrets. Module code reads no environment variables.

## Errors

Refusals are handled errors in the contract (`account_suspension_operator_refused`,
`account_suspension_self_refused`, `account_suspension_user_not_found`,
`account_not_suspended`, `account_suspension_decision_expired`), registered in
`@langwatch/handled-error`. A step that fails is recorded on the row, never thrown past the run.

## Contracts and validation

`@langwatch/account-suspension-contract` holds the zod schemas, the tRPC declaration, the errors
and the API token. The browser imports only the contract and the shared framework packages.

## Consequences

The future automatic suspension adds an actor kind and calls `suspend`; it needs no new door.
A new step means a new owner API and one more entry in the step list.
