# user

Users: profiles and avatars, account and single sign-on status, and the sign-in record.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------ |
| Classification | core (`modules/catalogue.json`)                                                            |
| Subjects       | user, user-avatar                                                                          |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser)                   |
| Api token      | `UserApi` = `moduleApi<UserApi>()("user")`, `contract/src/user.api.ts:256` (66 operations) |
| Other token    | `UserAvatarFileApi`, `process/src/transport/user-avatar.rest.ts:23`                        |
| Installed by   | api, worker, tasks (process); ui (browser)                                                 |

## What user owns

| Kind                           | Name                                                                                                                                                     | Declared at                                                                          |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Postgres table                 | `Account`                                                                                                                                                | `process/src/repositories/prisma/prisma.user-signin-credential.repository.ts:33`     |
| Postgres table                 | `User`                                                                                                                                                   | `process/src/repositories/prisma/prisma.user.repository.ts:122`                      |
| Postgres table                 | `Account`                                                                                                                                                | `process/src/repositories/prisma/prisma.user.repository.ts:122`                      |
| Postgres table                 | `Passkey`                                                                                                                                                | `process/src/repositories/prisma/prisma.user.repository.ts:122`                      |
| Postgres table                 | `UserErasure`                                                                                                                                            | `process/src/repositories/prisma/prisma.user.repository.ts:122`                      |
| Postgres table                 | `TwoFactor`                                                                                                                                              | `process/src/repositories/prisma/prisma.user.repository.ts:122`                      |
| Postgres, accessed not claimed | `Organization`, `OrganizationUser`, `Project`                                                                                                            | `process/src/repositories/prisma/prisma.user-organization-directory.repository.ts:9` |
| Stores required                |                                                                                                                                                          | `process/src/channels/user.channels.ts:26`                                           |
| Stores required                | prisma, redis, eventReadSeat                                                                                                                             | `process/src/repositories/live/live.user.repositories.ts:13`                         |
| Config                         | `publicBaseUrl` (BASE_HOST), `passkeysEnabled` (PASSKEYS_ENABLED), `mfaEnrollmentOpen` (MFA_ENROLLMENT_OPEN), `localPasswords` (LOCAL_PASSWORDS_ENABLED) | `contract/src/user.config.ts:13`                                                     |

Anything else user needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name            | Token                 | Module                                      |
| --------------- | --------------------- | ------------------------------------------- |
| `authz`         | `AuthzApi`            | [authz](../authz/README.md)                 |
| `notifications` | `NotificationService` | [notification](../notification/README.md)   |
| `storedObjects` | `StoredObjectApi`     | [stored-object](../stored-object/README.md) |

## Who depends on user

[account-suspension](../account-suspension/README.md), [agent](../agent/README.md), [annotation](../annotation/README.md), [auth](../auth/README.md), [automation](../automation/README.md), [coding-agent](../coding-agent/README.md), [dashboard](../dashboard/README.md), [data-retention](../data-retention/README.md), [dataset](../dataset/README.md), [digest](../../enterprise/modules/digest/README.md), [enterprise-gateway](../../enterprise/modules/enterprise-gateway/README.md), [evaluation](../evaluation/README.md), [evaluator](../evaluator/README.md), [governance](../../enterprise/modules/governance/README.md), [identity](../identity/README.md), [insight](../insight/README.md), [langy](../langy/README.md), [model-provider](../model-provider/README.md), [monitor](../monitor/README.md), [nurturing](../../enterprise/modules/nurturing/README.md), [onboarding](../onboarding/README.md), [ops](../ops/README.md), [organization](../organization/README.md), [scenario](../scenario/README.md), [scim](../../enterprise/modules/scim/README.md), [staff-access](../staff-access/README.md), [trace](../trace/README.md) (as a peer).

<!-- readme:generated:end -->
