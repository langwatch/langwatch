# account-suspension

Account suspension switches an abusive account off in one step, and undoes it. One operation retires the account and ends every session and CLI login, revokes the person's API keys, and in organizations only they belong to also revokes the gateway keys, turns off the triggers and stops the workflow runners. An organization shared with another active member is left alone and reported as needing a human. A platform operator runs it from Ops with a passkey, an approved agent runs it through staff access, and an unsuspend gives back sign-in only. See [ADR-209](../../dev/docs/adr/209-suspend-an-abusive-account-in-one-step.md).

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Classification | core (`modules/catalogue.json`)                                                                                                                |
| Subjects       | account-suspension                                                                                                                             |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser)                                                                       |
| Api token      | `AccountSuspensionApi` = `moduleApi<AccountSuspensionApi>()("account-suspension")`, `contract/src/account-suspension.api.ts:53` (6 operations) |
| Installed by   | api, worker, tasks (process); ui (browser)                                                                                                     |

## What account-suspension owns

| Kind            | Name                | Declared at                                                                   |
| --------------- | ------------------- | ----------------------------------------------------------------------------- |
| Postgres table  | `AccountSuspension` | `process/src/repositories/prisma/prisma.account-suspension.repository.ts:26`  |
| Stores required | prisma              | `process/src/repositories/prisma/prisma.account-suspension.repositories.ts:7` |

Anything else account-suspension needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name            | Token             | Module                                    |
| --------------- | ----------------- | ----------------------------------------- |
| `apiKeys`       | `ApiKeyApi`       | [api-key](../api-key/README.md)           |
| `auditLog`      | `AuditLogApi`     | [audit-log](../audit-log/README.md)       |
| `auth`          | `AuthApi`         | [auth](../auth/README.md)                 |
| `automation`    | `AutomationApi`   | [automation](../automation/README.md)     |
| `gateway`       | `GatewayApi`      | [gateway](../gateway/README.md)           |
| `organizations` | `OrganizationApi` | [organization](../organization/README.md) |
| `projects`      | `ProjectApi`      | [project](../project/README.md)           |
| `users`         | `UserApi`         | [user](../user/README.md)                 |
| `workflows`     | `WorkflowApi`     | [workflow](../workflow/README.md)         |

## Who depends on account-suspension

[staff-access](../staff-access/README.md) (as a peer).

<!-- readme:generated:end -->
