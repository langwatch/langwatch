# staff-access

Staff access lets a platform operator's coding agent reach production for one hour at a time. The agent asks with a requester key, the operator approves each request with a passkey on a page that shows exactly what the signature approves, and the agent redeems once for a key pinned to its address. Every request that key makes is recorded before it runs. See [ADR-202](../../dev/docs/adr/202-ops-agent-access.md).

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## At a glance

|                |                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Classification | core (`modules/catalogue.json`)                                                                                          |
| Subjects       | staff-access                                                                                                             |
| Halves         | [contract](contract) · [process](process/README.md) · [browser](browser)                                                 |
| Api token      | `StaffAccessApi` = `moduleApi<StaffAccessApi>()("staff-access")`, `contract/src/staff-access.api.ts:171` (26 operations) |
| Installed by   | api, worker, tasks (process); ui (browser)                                                                               |

## What staff-access owns

| Kind            | Name                                                                                                                                                                                                                     | Declared at                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Postgres table  | `StaffAccessChallenge`                                                                                                                                                                                                   | `process/src/repositories/prisma/prisma.staff-access-challenge.repository.ts:17`   |
| Postgres table  | `StaffAccessCopyLedger`                                                                                                                                                                                                  | `process/src/repositories/prisma/prisma.staff-access-copy-ledger.repository.ts:14` |
| Postgres table  | `StaffAccessEvent`                                                                                                                                                                                                       | `process/src/repositories/prisma/prisma.staff-access-event.repository.ts:14`       |
| Postgres table  | `StaffAccessRequest`                                                                                                                                                                                                     | `process/src/repositories/prisma/prisma.staff-access-request.repository.ts:19`     |
| Postgres table  | `StaffAccessRequester`                                                                                                                                                                                                   | `process/src/repositories/prisma/prisma.staff-access-requester.repository.ts:17`   |
| Stores required |                                                                                                                                                                                                                          | `process/src/channels/http/http.staff-access.channels.ts:10`                       |
| Stores required | prisma                                                                                                                                                                                                                   | `process/src/repositories/prisma/prisma.staff-access.repositories.ts:15`           |
| Config          | `publicBaseUrl` (BASE_HOST), `prometheusQueryEndpoint` (PROMETHEUS_QUERY_ENDPOINT), `tempoQueryEndpoint` (TEMPO_QUERY_ENDPOINT), `logReaderEndpoint` (LOG_READER_ENDPOINT), `logReaderTokenFile` (LOG_READER_TOKEN_FILE) | `contract/src/staff-access.config.ts:25`                                           |

Anything else staff-access needs belongs to another module and is reached through its `*Api`.

## Peers (static dependencies)

| Name                 | Token                  | Module                                                                      |
| -------------------- | ---------------------- | --------------------------------------------------------------------------- |
| `accountSuspensions` | `AccountSuspensionApi` | [account-suspension](../account-suspension/README.md)                       |
| `apiKeys`            | `ApiKeyApi`            | [api-key](../api-key/README.md)                                             |
| `auditLog`           | `AuditLogApi`          | [audit-log](../audit-log/README.md)                                         |
| `auth`               | `AuthApi`              | [auth](../auth/README.md)                                                   |
| `automations`        | `AutomationApi`        | [automation](../automation/README.md)                                       |
| `billing`            | `BillingApi`           | [billing](../../enterprise/modules/billing/README.md)                       |
| `codingAgents`       | `CodingAgentApi`       | [coding-agent](../coding-agent/README.md)                                   |
| `dataPrivacy`        | `DataPrivacyApi`       | [data-privacy](../data-privacy/README.md)                                   |
| `dataRetention`      | `DataRetentionApi`     | [data-retention](../data-retention/README.md)                               |
| `datasets`           | `DatasetApi`           | [dataset](../dataset/README.md)                                             |
| `digest`             | `DigestApi`            | [digest](../../enterprise/modules/digest/README.md)                         |
| `enterpriseGateway`  | `EnterpriseGatewayApi` | [enterprise-gateway](../../enterprise/modules/enterprise-gateway/README.md) |
| `entitlements`       | `EntitlementApi`       | [entitlement](../entitlement/README.md)                                     |
| `evaluations`        | `EvaluationApi`        | [evaluation](../evaluation/README.md)                                       |
| `evaluators`         | `EvaluatorApi`         | [evaluator](../evaluator/README.md)                                         |
| `experiments`        | `ExperimentApi`        | [experiment](../experiment/README.md)                                       |
| `featureFlags`       | `FeatureFlagApi`       | [feature-flag](../feature-flag/README.md)                                   |
| `gateway`            | `GatewayApi`           | [gateway](../gateway/README.md)                                             |
| `instantEvals`       | `InstantEvalApi`       | [instant-eval](../instant-eval/README.md)                                   |
| `langy`              | `LangyApi`             | [langy](../langy/README.md)                                                 |
| `logs`               | `LogApi`               | [log](../log/README.md)                                                     |
| `metrics`            | `MetricApi`            | [metric](../metric/README.md)                                               |
| `modelProviders`     | `ModelProviderApi`     | [model-provider](../model-provider/README.md)                               |
| `monitors`           | `MonitorApi`           | [monitor](../monitor/README.md)                                             |
| `notifications`      | `NotificationService`  | [notification](../notification/README.md)                                   |
| `ops`                | `OpsApi`               | [ops](../ops/README.md)                                                     |
| `organizations`      | `OrganizationApi`      | [organization](../organization/README.md)                                   |
| `projects`           | `ProjectApi`           | [project](../project/README.md)                                             |
| `prompts`            | `PromptApi`            | [prompt](../prompt/README.md)                                               |
| `scenarios`          | `ScenarioApi`          | [scenario](../scenario/README.md)                                           |
| `topics`             | `TopicApi`             | [topic](../topic/README.md)                                                 |
| `traces`             | `TraceApi`             | [trace](../trace/README.md)                                                 |
| `users`              | `UserApi`              | [user](../user/README.md)                                                   |
| `workflows`          | `WorkflowApi`          | [workflow](../workflow/README.md)                                           |

## Who depends on staff-access

No module names staff-access as a peer.

<!-- readme:generated:end -->
