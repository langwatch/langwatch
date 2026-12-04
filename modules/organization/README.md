# organization

Organisations and who is in them: membership, invites, teams, groups and personal workspaces, and the sign-up checks that create them.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Classification | core (`modules/catalogue.json`)                                                                                              |
| Subjects       | group, invite, membership, organization, personal-workspace, personal-workspace-features, team                               |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser) · [client](client)                                  |
| Api token      | `OrganizationApi` = `moduleApi<OrganizationApi>()("organization")`, `contract/src/organization.api.ts:1124` (184 operations) |
| Other token    | `TeamManagementApi`, `process/src/transport/team.rest.ts:60`                                                                 |
| Installed by   | api, worker, tasks (process); ui (browser)                                                                                   |

## What organization owns

| Kind                           | Name                                                                                                                                                                                                                                                                                                                    | Declared at                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Postgres table                 | `BannedEmailDomain`                                                                                                                                                                                                                                                                                                     | `process/src/repositories/prisma/prisma.banned-email-domain.repository.ts:24`        |
| Postgres table                 | `OrganizationAccessNotice`                                                                                                                                                                                                                                                                                              | `process/src/repositories/prisma/prisma.organization-access-notice.repository.ts:16` |
| Postgres table                 | `OrganizationSeatLease`                                                                                                                                                                                                                                                                                                 | `process/src/repositories/prisma/prisma.organization-seat.repository.ts:126`         |
| Postgres table                 | `Organization`                                                                                                                                                                                                                                                                                                          | `process/src/repositories/prisma/prisma.scope-graph.repository.ts:14`                |
| Postgres table                 | `OrganizationUser`                                                                                                                                                                                                                                                                                                      | `process/src/repositories/prisma/prisma.scope-graph.repository.ts:14`                |
| Postgres table                 | `SeatHold`                                                                                                                                                                                                                                                                                                              | `process/src/repositories/prisma/prisma.seat-hold.repository.ts:25`                  |
| Postgres table                 | `SeatRequest`                                                                                                                                                                                                                                                                                                           | `process/src/repositories/prisma/prisma.seat-request.repository.ts:25`               |
| Postgres table                 | `SignUpAttempt`                                                                                                                                                                                                                                                                                                         | `process/src/repositories/prisma/prisma.sign-up-attempt.repository.ts:49`            |
| Postgres table                 | `Organization`                                                                                                                                                                                                                                                                                                          | `process/src/repositories/prisma/prisma.sign-up-policy.repository.ts:9`              |
| Postgres table                 | `OrganizationInvite`                                                                                                                                                                                                                                                                                                    | `process/src/repositories/prisma/prisma.sign-up-policy.repository.ts:9`              |
| Postgres table                 | `Team`                                                                                                                                                                                                                                                                                                                  | `process/src/repositories/prisma/prisma.team.repository.ts:32`                       |
| Postgres, accessed not claimed | `User`                                                                                                                                                                                                                                                                                                                  | `process/src/repositories/prisma/prisma.organization-user-directory.repository.ts:6` |
| Stores required                |                                                                                                                                                                                                                                                                                                                         | `process/src/channels/http/http.organization.channels.ts:18`                         |
| Stores required                | prisma, encryption, redis, clickhouse, objectStorage, eventReadSeat                                                                                                                                                                                                                                                     | `process/src/repositories/live/live.organization.repositories.ts:19`                 |
| Secrets                        | `internalSlackSignupsWebhook` (SLACK_CHANNEL_SIGNUPS)                                                                                                                                                                                                                                                                   | `process/src/app/organization.app.ts:388`                                            |
| Config                         | `signUp.mode` (SIGN_UP_MODE), `signUp.allowedDomains` (SIGN_UP_ALLOWED_DOMAINS), `signUp.adminEmails` (ADMIN_EMAILS), `signUp.disposableEmails` (SIGN_UP_DISPOSABLE_EMAILS), `signUp.screening` (SIGN_UP_SCREENING), `signUp.screeningModel` (SIGN_UP_SCREENING_MODEL), `publicBaseUrl` (BASE_HOST), `isSaas` (IS_SAAS) | `contract/src/organization.config.ts:22`                                             |

Anything else organization needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name            | Token                 | Module                                                |
| --------------- | --------------------- | ----------------------------------------------------- |
| `billing`       | `BillingApi`          | [billing](../../enterprise/modules/billing/README.md) |
| `entitlement`   | `EntitlementApi`      | [entitlement](../entitlement/README.md)               |
| `identity`      | `IdentityApi`         | [identity](../identity/README.md)                     |
| `notifications` | `NotificationService` | [notification](../notification/README.md)             |
| `permissions`   | `AuthzApi`            | [authz](../authz/README.md)                           |
| `roles`         | `RoleApi`             | [role](../role/README.md)                             |
| `users`         | `UserApi`             | [user](../user/README.md)                             |

## Who depends on organization

[account-suspension](../account-suspension/README.md), [annotation](../annotation/README.md), [api-key](../api-key/README.md), [auth](../auth/README.md), [coding-agent](../coding-agent/README.md), [data-privacy](../data-privacy/README.md), [demo-data](../../enterprise/modules/demo-data/README.md), [digest](../../enterprise/modules/digest/README.md), [enterprise-gateway](../../enterprise/modules/enterprise-gateway/README.md), [feature-flag](../feature-flag/README.md), [gateway](../gateway/README.md), [github](../github/README.md), [governance](../../enterprise/modules/governance/README.md), [identity](../identity/README.md), [instant-eval](../instant-eval/README.md), [model-provider](../model-provider/README.md), [nurturing](../../enterprise/modules/nurturing/README.md), [onboarding](../onboarding/README.md), [ops](../ops/README.md), [project](../project/README.md), [slack](../slack/README.md), [staff-access](../staff-access/README.md) (as a peer).

<!-- readme:generated:end -->
