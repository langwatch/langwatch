# @langwatch/automation-process

The server half of [automation](../README.md). Automations: triggers and their fire history, report schedules, delivery policy and project email suppression, and the pipeline that evaluates and delivers them.

<!-- readme:generated:start (tools/readmegen; edit the code, then `pnpm generate:readmes`) -->

## Installation

`defineProcessModule("automation").withRepositories(automationRepositories).withChannels(automationChannels).withApi(AutomationModule).withTransports(…, automationTrpcTransport, emailSuppressionTrpcTransport, slackAutomationRest, unsubscribeRest).provideMiddlewareContext(…).withTasks(…).withMigrations(…).withEventing(automationsEventing).withEventing(automationMicrobatchEventing).withEventing(automationTraceErasureEventing)`, `src/automation.module.ts:31`.

Installed by api, worker, tasks, from each app's generated module list (`pnpm generate:modules`).

## Module API (`AutomationApi`)

Callable automation capability shared by transports and process peers.

Peers call these through the token, declared at `../contract/src/automation.api.ts:96`; nothing else in this package is public.

#### `getAllForProject`

```typescript
getAllForProject(input: { projectId: string }): Promise<Trigger[]>;
```

#### `listAutomations`

Every automation the list renders: redacted, with its monitors and graph.

```typescript
listAutomations(input: { projectId: string }): Promise<AutomationListRow[]>;
```

#### `findPausedWithEvaluation`

The ids, of the triggers given, whose online evaluation is paused or capped right now.

```typescript
findPausedWithEvaluation(input: { projectId: string; triggers: readonly { id: string; monitorId?: string | null }[]; }): Promise<string[]>;
```

#### `findById`

```typescript
findById(input: { triggerId: string; projectId: string }): Promise<Trigger | null>;
```

#### `findRedactedById`

One automation with every secret stripped, for a browser to read.

```typescript
findRedactedById(input: { triggerId: string; projectId: string }): Promise<Trigger | null>;
```

#### `findLiveById`

```typescript
findLiveById(input: { triggerId: string; projectId: string }): Promise<Trigger | null>;
```

#### `getById`

```typescript
getById(input: { triggerId: string; projectId: string }): Promise<Trigger>;
```

#### `findByCustomGraphId`

```typescript
findByCustomGraphId(input: { projectId: string; customGraphId: string }): Promise<Trigger | null>;
```

#### `getByCustomGraphIds`

```typescript
getByCustomGraphIds(input: { projectId: string; customGraphIds: string[] }): Promise<Trigger[]>;
```

#### `assertCustomGraphInProject`

```typescript
assertCustomGraphInProject(input: { customGraphId: string; projectId: string }): Promise<void>;
```

#### `customGraphExistsInProject`

```typescript
customGraphExistsInProject(input: { customGraphId: string; projectId: string }): Promise<boolean>;
```

#### `getCustomGraphNamesByIds`

```typescript
getCustomGraphNamesByIds(input: { customGraphIds: string[]; projectId: string; }): Promise<CustomGraphNameRef[]>;
```

#### `getMonitorsByIds`

```typescript
getMonitorsByIds(input: { monitorIds: string[]; projectId: string }): Promise<Monitor[]>;
```

#### `countFollowUpActions`

How many undeleted automations follow up on this online evaluation, for its delete prompt.

```typescript
countFollowUpActions(input: { projectId: string; monitorId: string }): Promise<number>;
```

#### `resolvePersistDailyCap`

```typescript
resolvePersistDailyCap(projectId: string): Promise<number>;
```

#### `readPersistCapCounts`

```typescript
readPersistCapCounts(input: { projectId: string; triggerIds: readonly string[]; now: Instant; cap: number; }): Promise<Record<string, AutomationPersistCapCount>>;
```

#### `readDailyCapStatus`

The ceiling and what each automation has spent of it today.

```typescript
readDailyCapStatus(input: { projectId: string }): Promise<AutomationPersistCapStatus>;
```

#### `getFireStats`

```typescript
getFireStats(input: { projectId: string }): Promise<TriggerFireStats[]>;
```

#### `getRecentFires`

```typescript
getRecentFires(input: { projectId: string; triggerId?: string; limit: number; }): Promise<TriggerFire[]>;
```

#### `getRecentWebhookDeliveries`

```typescript
getRecentWebhookDeliveries(input: { projectId: string; triggerId: string; limit: number; }): Promise<WebhookDeliveryRow[]>;
```

#### `getReportSchedules`

```typescript
getReportSchedules(input: { projectId: string }): Promise<ReportSchedule[]>;
```

#### `listSlackChannels`

The Slack conversations a connection's bot can see, for the channel picker.

```typescript
listSlackChannels(input: AutomationApiListSlackChannelsInput): Promise<SlackChannelListing>;
```

#### `create`

```typescript
create(input: CreateTriggerCommand): Promise<Trigger>;
```

#### `createTraceAutomation`

```typescript
createTraceAutomation(input: CreateTriggerCommand): Promise<Trigger>;
```

#### `createAutomation`

The authoring surface's legacy create, with its per-action refusals.

```typescript
createAutomation(input: AutomationApiCreateInput, author: AutomationAuthor): Promise<Trigger>;
```

#### `saveAutomation`

The authoring drawer's save: one row, whichever of the three kinds it is.

```typescript
saveAutomation(input: AutomationApiUpsertInput, author: AutomationAuthor): Promise<Trigger>;
```

#### `describeTriggerQuery`

Parse only: the plan a save of this query would store, or why it would be refused.

```typescript
describeTriggerQuery(input: AutomationApiDescribeQueryInput, author: AutomationAuthor): Promise<TriggerQueryDescription>;
```

#### `previewTriggerQueryMatches`

Runs the query as the member over the last 7 days: at most 5 trace ids, never their text.

```typescript
previewTriggerQueryMatches(input: AutomationApiPreviewQueryMatchesInput, member: AutomationAuthor): Promise<TriggerMatchPreview>;
```

#### `checkTriggerQueryForKey`

A query checked and run as an API key: why a save refuses it, or what it recently matched.

```typescript
checkTriggerQueryForKey(request: TriggerQueryCheckRequest): Promise<TriggerQueryCheck>;
```

#### `findFollowUpActions`

An online evaluation's live follow-up actions, redacted, oldest first.

```typescript
findFollowUpActions(input: { projectId: string; monitorId: string }): Promise<Trigger[]>;
```

#### `saveFollowUpActions`

Replaces an evaluation's follow-up actions; one refused action writes nothing.

```typescript
saveFollowUpActions(input: AutomationApiSaveFollowUpActionsInput, author: AutomationAuthor): Promise<Trigger[]>;
```

#### `copyFollowUpActions`

A replicated evaluation's copy of its source's follow-up actions.

```typescript
copyFollowUpActions(input: AutomationApiCopyFollowUpActionsInput): Promise<{ copied: number; skipped: number }>;
```

#### `setAutomationActive`

Pausing and resuming, a report's calendar entry included; a resume checks the query too.

```typescript
setAutomationActive(input: AutomationApiToggleTriggerInput, author: AutomationAuthor): Promise<Trigger>;
```

#### `deactivateProjectTriggers`

Suspension (ADR-209): pauses every active trigger of the projects through `setAutomationActive`'s path. Answers how many were active; a rerun, 0.

```typescript
deactivateProjectTriggers(input: AutomationApiDeactivateProjectTriggersInput): Promise<{ deactivated: number }>;
```

#### `replaceAutomationFilters`

Replaces one automation's condition, keeping it from matching everything.

```typescript
replaceAutomationFilters(input: AutomationApiUpdateTriggerFiltersInput, author: AutomationAuthor): Promise<Trigger>;
```

#### `update`

```typescript
update(input: UpdateTriggerCommand): Promise<Trigger>;
```

#### `getPublicTrigger`

Main's public-API read: one live automation, redacted; `trigger_not_found` on a miss.

```typescript
getPublicTrigger(input: { projectId: string; triggerId: string }): Promise<PublicTrigger>;
```

#### `createPublicTrigger`

Main's public-API create: held to the dashboard's rules, credentials never read back.

```typescript
createPublicTrigger(input: { projectId: string; actorId: string; /** The key the request came on: a query may read only what that key may. */ saver: LangWatchQLStatementSaver; input: AutomationRestCreateInput; }): Promise<PublicTrigger>;
```

#### `updatePublicTrigger`

Main's public-API update: channel and kind fixed, a sent-back placeholder keeps the secret.

```typescript
updatePublicTrigger(input: { projectId: string; triggerId: string; actorId: string; /** The key the request came on: a query may read only what that key may. */ saver: LangWatchQLStatementSaver; input: AutomationRestUpdateInput; }): Promise<PublicTrigger>;
```

#### `setPublicTriggerActive`

Main's public-API pause/resume: `trigger_not_found` on a miss; a resumed report re-syncs.

```typescript
setPublicTriggerActive(input: { projectId: string; triggerId: string; active: boolean; /** Who a stored query is checked for before it is switched on. */ saver: LangWatchQLStatementSaver; }): Promise<PublicTrigger>;
```

#### `deletePublicTrigger`

Main's public-API delete: `trigger_not_found` on a miss; a report's schedule retires too.

```typescript
deletePublicTrigger(input: { projectId: string; triggerId: string }): Promise<void>;
```

#### `getFireHistory`

One keyset page of an automation's fires, newest first; `trigger_not_found` on a miss.

```typescript
getFireHistory(input: AutomationApiFireHistoryInput): Promise<TriggerFirePage>;
```

#### `listFireHistoryPage`

Main's tRPC view read: the same page, but empty rather than refused on a miss.

```typescript
listFireHistoryPage(input: AutomationApiFireHistoryInput): Promise<TriggerFirePage>;
```

#### `findLatestEvaluation`

The alert's latest recorded check: zero rows when it has never been evaluated.

```typescript
findLatestEvaluation(input: AutomationApiTriggerScope): Promise<TriggerLatestEvaluation[]>;
```

#### `getNextFiring`

When the automation acts next; `trigger_not_found` on a miss.

```typescript
getNextFiring(input: AutomationApiTriggerScope): Promise<NextFiring>;
```

#### `testFireStoredTrigger`

Sends a stored automation's message to its own saved destination, capped per project.

```typescript
testFireStoredTrigger(input: { projectId: string; triggerId: string }): Promise<TestFireResult>;
```

#### `delete`

```typescript
delete(input: { triggerId: string; projectId: string }): Promise<void>;
```

#### `softDeleteById`

Deactivates and soft-deletes one automation in a single write.

```typescript
softDeleteById(input: { triggerId: string; projectId: string }): Promise<Trigger>;
```

#### `syncReportSchedule`

```typescript
syncReportSchedule(input: { projectId: string; triggerId: string; cron: string; timezone: string; }): Promise<void>;
```

#### `removeReportSchedule`

```typescript
removeReportSchedule(input: { projectId: string; triggerId: string }): Promise<void>;
```

#### `findAllReportSchedules`

Every live report's schedule across projects, for the operator scheduler.

```typescript
findAllReportSchedules(): Promise<OperatorReportSchedule[]>;
```

#### `setReportScheduleActive`

An operator's pause or resume of one report's schedule; the automation stays as saved.

```typescript
setReportScheduleActive(input: { projectId: string; triggerId: string; active: boolean; }): Promise<void>;
```

#### `requestReportRun`

An operator's run-now: one extra send. Throws `ReportHeldForOwnerError` for a held report.

```typescript
requestReportRun(input: { projectId: string; triggerId: string }): Promise<void>;
```

#### `clearReportRun`

An operator's release of a run held past staleness; only the run it names is released.

```typescript
clearReportRun(input: { projectId: string; triggerId: string; requestId: string }): Promise<void>;
```

#### `invalidate`

```typescript
invalidate(projectId: string): Promise<void>;
```

#### `assertTraceConditionPresent`

```typescript
assertTraceConditionPresent(filters: Record<string, unknown> | undefined): void;
```

#### `assertConditionSurvivesEdit`

```typescript
assertConditionSurvivesEdit(input: { existing: Trigger; filters: Record<string, unknown> | undefined; }): void;
```

#### `validateTemplateDraft`

```typescript
validateTemplateDraft(input: TestFireTemplateDraft): void;
```

#### `getProjectIdentity`

```typescript
getProjectIdentity(projectId: string): Promise<{ name: string; slug: string }>;
```

#### `testFire`

```typescript
testFire(input: TestFireInput): Promise<TestFireResult>;
```

#### `sendTestFire`

The authoring drawer's test-fire button, throttled and self-addressed.

```typescript
sendTestFire(input: AutomationApiTestFireInput, author: AutomationTestFireAuthor): Promise<TestFireResult>;
```

#### `previewTriggerEmail`

Renders the email an authoring draft would send, without delivering it.

```typescript
previewTriggerEmail(input: AutomationApiPreviewMatchedEmailInput): Promise<AutomationEmailPreview>;
```

#### `findUnsubscribeView`

```typescript
findUnsubscribeView(input: { token: string; }): Promise<{ projectName: string; triggerName: string | null; email: string } | null>;
```

#### `resolveUnsubscribeView`

The unsubscribe page's own read, throttled per caller (ADR-031).

```typescript
resolveUnsubscribeView(input: { token: string; callerAddress: string | null; }): Promise<UnsubscribeView>;
```

#### `confirmUnsubscribe`

```typescript
confirmUnsubscribe(input: { token: string; scope: "trigger" | "project" }): Promise<void>;
```

#### `acceptUnsubscribe`

The same confirmation from either affordance, throttled per caller.

```typescript
acceptUnsubscribe(input: { token: string; scope: "trigger" | "project"; callerAddress: string | null; via: UnsubscribeChannel; }): Promise<void>;
```

#### `listSuppressions`

The operator-facing suppression list, audited because it reads addresses.

```typescript
listSuppressions(input: { projectId: string; actorId: string }): Promise<EmailSuppressionRow[]>;
```

#### `listSuppressionsPage`

One audited page of the same list, newest first; `nextCursor` is null on the last page.

```typescript
listSuppressionsPage(input: EmailSuppressionPageInput & { actorId: string }): Promise<EmailSuppressionPage>;
```

#### `removeSuppression`

```typescript
removeSuppression(input: { id: string; projectId: string }): Promise<void>;
```

#### `getAllEnriched`

Every suppression for a project, each carrying the trigger name it names.

```typescript
getAllEnriched(input: { projectId: string; }): Promise<(EmailSuppression & { triggerName: string | null })[]>;
```

#### `platformUrl`

The platform's own address for one automation resource, built from the project's slug and the path the caller resolved. The REST declaration has no request-scoped builder, so the app composes it.

```typescript
platformUrl(input: { projectSlug: string; path: string }): string;
```

#### `countUsage`

The usage report's figures (ADR-156, section 10).

```typescript
countUsage(input: { projectIds: readonly string[]; since?: number; }): Promise<AutomationUsageCount>;
```

#### `getTriggerSentRetention`

Staff investigation read (ADR-202): the TriggerSent prune's last runs and what it has left.

```typescript
getTriggerSentRetention(): Promise<AutomationTriggerSentRetention>;
```

#### `findEvaluationAlertFires`

Staff investigation read (ADR-202): sent alerts of triggers that read evaluations, across every project, fired in `[since, until)`, newest first, at most `limit`.

```typescript
findEvaluationAlertFires(input: AutomationEvaluationAlertFireQuery): Promise<AutomationEvaluationAlertFire[]>;
```

## REST transport

### `createAutomationRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/automation.rest.ts:220`   |
| Base URL    | `/api/triggers`, twin `/api/v1/triggers` |
| Addressing  | dated                                    |
| Credential  | project                                  |
| Versions    | `2026-08-07`                             |

#### `GET /` · `getApiTriggers`

List the project's automations, newest first. Paused automations are included.

Permission `triggers:view`. Declared at `src/transport/automation.rest.ts:224`.

Answers at `/api/triggers`, `/api/v1/triggers`; also, undocumented, `/api/triggers/2026-08-07`, `/api/v1/triggers/2026-08-07`, `/api/triggers/latest`, `/api/v1/triggers/latest`.

```typescript
// Response: z.array(automationRestResponseSchema) (inline, src/transport/automation.rest.ts:226)
```

#### `GET /:triggerId` · `getApiTriggersById`

Get a trigger by its ID

Permission `triggers:view`. Declared at `src/transport/automation.rest.ts:245`.

Answers at `/api/triggers/:triggerId`, `/api/v1/triggers/:triggerId`; also, undocumented, `/api/triggers/2026-08-07/:triggerId`, `/api/v1/triggers/2026-08-07/:triggerId`, `/api/triggers/latest/:triggerId`, `/api/v1/triggers/latest/:triggerId`.

```typescript
// Params: automationRestIdParamsSchema, ../contract/src/automation-rest.schemas.ts:396
interface Params {
  triggerId: string;
}
```

#### `GET /:triggerId/fires` · `getApiTriggersByIdFires`

What this automation has done: its fires, newest first. Metadata only (no trace ids and no trace content). Send `nextCursor` back as `cursor` to read the page after this one.

Permission `triggers:view`. Declared at `src/transport/automation.rest.ts:267`.

Answers at `/api/triggers/:triggerId/fires`, `/api/v1/triggers/:triggerId/fires`; also, undocumented, `/api/triggers/2026-08-07/:triggerId/fires`, `/api/v1/triggers/2026-08-07/:triggerId/fires`, `/api/triggers/latest/:triggerId/fires`, `/api/v1/triggers/latest/:triggerId/fires`.

```typescript
type Params = z.infer<typeof automationRestIdParamsSchema>; // ../contract/src/automation-rest.schemas.ts:396
// Query: automationRestFiresQuerySchema, ../contract/src/automation-rest.schemas.ts:563
interface Query {
  limit?: number;
  cursor?: string;
}
```

#### `POST /` · `postApiTriggers`

Create an automation. Send `customGraphId` + `graphAlert` for an alert on a metric, `report` for a scheduled report, or conditions for a trace automation. The delivery channel is fixed at creation.

Permission `triggers:create`. Declared at `src/transport/automation.rest.ts:292`.

Answers at `/api/triggers`, `/api/v1/triggers`; also, undocumented, `/api/triggers/2026-08-07`, `/api/v1/triggers/2026-08-07`, `/api/triggers/latest`, `/api/v1/triggers/latest`.

```typescript
type Body = z.infer<typeof automationRestCreateInputSchema>; // ../contract/src/automation-rest.schemas.ts:463
type Response = z.infer<typeof automationRestResponseSchema>; // ../contract/src/automation-rest.schemas.ts:388
```

#### `POST /check-query` · `postApiTriggersCheckQuery`

Check an automation's query

Permission `triggers:view and traces:view`. Declared at `src/transport/automation.rest.ts:324`.

Answers at `/api/triggers/check-query`, `/api/v1/triggers/check-query`; also, undocumented, `/api/triggers/2026-08-07/check-query`, `/api/v1/triggers/2026-08-07/check-query`, `/api/triggers/latest/check-query`, `/api/v1/triggers/latest/check-query`.

```typescript
// Body: automationRestQueryCheckInputSchema, ../contract/src/automation-rest.schemas.ts:621
interface Body {
  query: string;
  monitorId?: string;
}
type Response = z.infer<typeof automationRestQueryCheckSchema>; // ../contract/src/automation-rest.schemas.ts:668
```

#### `PATCH /:triggerId` · `patchApiTriggersById`

Update an automation. Every field is optional and what is left out is left alone, except `actionParams`, which replaces the delivery configuration as a whole. The delivery channel and an alert's graph cannot be changed.

Permission `triggers:update`. Declared at `src/transport/automation.rest.ts:353`.

Answers at `/api/triggers/:triggerId`, `/api/v1/triggers/:triggerId`; also, undocumented, `/api/triggers/2026-08-07/:triggerId`, `/api/v1/triggers/2026-08-07/:triggerId`, `/api/triggers/latest/:triggerId`, `/api/v1/triggers/latest/:triggerId`.

```typescript
type Params = z.infer<typeof automationRestIdParamsSchema>; // ../contract/src/automation-rest.schemas.ts:396
type Body = z.infer<typeof automationRestUpdateInputSchema>; // ../contract/src/automation-rest.schemas.ts:513
```

#### `POST /:triggerId/enable` · `postApiTriggersByIdEnable`

Resume a paused automation. A report goes back on its schedule; the pause record is cleared.

Permission `triggers:update`. Declared at `src/transport/automation.rest.ts:394`.

Answers at `/api/triggers/:triggerId/enable`, `/api/v1/triggers/:triggerId/enable`; also, undocumented, `/api/triggers/2026-08-07/:triggerId/enable`, `/api/v1/triggers/2026-08-07/:triggerId/enable`, `/api/triggers/latest/:triggerId/enable`, `/api/v1/triggers/latest/:triggerId/enable`.

```typescript
type Params = z.infer<typeof automationRestIdParamsSchema>; // ../contract/src/automation-rest.schemas.ts:396
// Body: automationRestNoBodySchema, ../contract/src/automation-rest.schemas.ts:677
type Body = Record<string, unknown>;
```

#### `POST /:triggerId/disable` · `postApiTriggersByIdDisable`

Pause an automation. A report stops claiming its schedule.

Permission `triggers:update`. Declared at `src/transport/automation.rest.ts:421`.

Answers at `/api/triggers/:triggerId/disable`, `/api/v1/triggers/:triggerId/disable`; also, undocumented, `/api/triggers/2026-08-07/:triggerId/disable`, `/api/v1/triggers/2026-08-07/:triggerId/disable`, `/api/triggers/latest/:triggerId/disable`, `/api/v1/triggers/latest/:triggerId/disable`.

```typescript
type Params = z.infer<typeof automationRestIdParamsSchema>; // ../contract/src/automation-rest.schemas.ts:396
type Body = z.infer<typeof automationRestNoBodySchema>; // ../contract/src/automation-rest.schemas.ts:677
```

#### `POST /:triggerId/test-fire` · `postApiTriggersByIdTestFire`

Send this automation's message to the destination it is configured with, so you can confirm it arrives. Nothing is recorded as a fire.

Permission `triggers:update`. Declared at `src/transport/automation.rest.ts:449`.

Answers at `/api/triggers/:triggerId/test-fire`, `/api/v1/triggers/:triggerId/test-fire`; also, undocumented, `/api/triggers/2026-08-07/:triggerId/test-fire`, `/api/v1/triggers/2026-08-07/:triggerId/test-fire`, `/api/triggers/latest/:triggerId/test-fire`, `/api/v1/triggers/latest/:triggerId/test-fire`.

```typescript
type Params = z.infer<typeof automationRestIdParamsSchema>; // ../contract/src/automation-rest.schemas.ts:396
type Body = z.infer<typeof automationRestNoBodySchema>; // ../contract/src/automation-rest.schemas.ts:677
```

#### `DELETE /:triggerId` · `deleteApiTriggersById`

Delete (soft-delete) a trigger

Permission `triggers:delete`. Declared at `src/transport/automation.rest.ts:473`.

Answers at `/api/triggers/:triggerId`, `/api/v1/triggers/:triggerId`; also, undocumented, `/api/triggers/2026-08-07/:triggerId`, `/api/v1/triggers/2026-08-07/:triggerId`, `/api/triggers/latest/:triggerId`, `/api/v1/triggers/latest/:triggerId`.

```typescript
type Params = z.infer<typeof automationRestIdParamsSchema>; // ../contract/src/automation-rest.schemas.ts:396
```

### `slackAutomationRest`

|             |                                          |
| ----------- | ---------------------------------------- |
| Declared at | `src/transport/slack-trigger.rest.ts:18` |
| Base URL    | none: each route's path is its address   |
| Addressing  | literal                                  |
| Credential  | project                                  |

#### `POST /api/trigger/slack` · `postApiTriggerSlack`

Create a Slack alert trigger

Permission `triggers:create`. Declared at `src/transport/slack-trigger.rest.ts:23`.

Answers at `/api/trigger/slack`, `/api/v1/trigger/slack`.

```typescript
// Body: slackAutomationRestInputSchema, ../contract/src/automation-rest.schemas.ts:725
interface Body {
  slack_webhook?: string;
  slack_connection_id?: string;
  slack_channel_id?: string;
  name: string;
  message?: string;
  filters?: Record<
    string,
    string[] | Record<string, string[]> | Record<string, Record<string, string[]>>
  >;
  alert_type: "CRITICAL" | "WARNING" | "INFO";
}
// Response: slackAutomationRestCreatedSchema, ../contract/src/automation-rest.schemas.ts:733
interface Response {
  message: string;
}
```

### `unsubscribeRest`

|             |                                        |
| ----------- | -------------------------------------- |
| Declared at | `src/transport/unsubscribe.rest.ts:39` |
| Base URL    | none: each route's path is its address |
| Addressing  | literal                                |
| Credential  | project                                |

#### `POST /api/unsubscribe` · `confirmOneClickUnsubscribe`

RFC 8058 one-click unsubscribe

Public: RFC 8058 one-click unsubscribe; the HMAC token in ?token= is the authorization, no session. Declared at `src/transport/unsubscribe.rest.ts:44`.

Answers at `/api/unsubscribe`, `/api/v1/unsubscribe`.

```typescript
// Query: unsubscribeQuery, src/transport/unsubscribe.rest.ts:29
interface Query {
  token?: string;
}
// Response: unsubscribeRestAcknowledgedSchema, ../contract/src/automation-rest.schemas.ts:741
interface Response {
  ok: boolean;
}
```

## tRPC transport

### `automation`

Contract `../contract/src/automation.trpc.ts:53`, router `src/transport/automation.trpc.ts:31`.

| Procedure                         | Kind     | Gate                                             | Input                                          | Output                           |
| --------------------------------- | -------- | ------------------------------------------------ | ---------------------------------------------- | -------------------------------- |
| `automation.create`               | mutation | Permission `triggers:create`                     | `automationApiCreateInputSchema`               | `triggerSchema`                  |
| `automation.deleteById`           | mutation | Permission `triggers:delete`                     | `automationApiTriggerScopeSchema`              | `automationDeletedSchema`        |
| `automation.getTriggers`          | query    | Permission `triggers:view`                       | `automationApiProjectScopeSchema`              | inline                           |
| `automation.getDailyCap`          | query    | Permission `triggers:view`                       | `automationApiProjectScopeSchema`              | `automationDailyCapSchema`       |
| `automation.getDailyCapStatus`    | query    | Permission `triggers:view`                       | `automationApiProjectScopeSchema`              | `automationDailyCapStatusSchema` |
| `automation.getTriggerStats`      | query    | Permission `triggers:view`                       | `automationApiProjectScopeSchema`              | inline                           |
| `automation.getRecentFires`       | query    | Permission `triggers:view`                       | `automationApiRecentFiresInputSchema`          | inline                           |
| `automation.getWebhookDeliveries` | query    | Permission `triggers:view`                       | `automationApiWebhookDeliveriesInputSchema`    | inline                           |
| `automation.getFireHistory`       | query    | Permission `triggers:view`                       | `automationApiFireHistoryTrpcInputSchema`      | `triggerFirePageSchema`          |
| `automation.getLatestEvaluation`  | query    | Permission `triggers:view`                       | `automationApiTriggerScopeSchema`              | inline                           |
| `automation.getNextFiring`        | query    | Permission `triggers:view`                       | `automationApiTriggerScopeSchema`              | `nextFiringSchema`               |
| `automation.getRecentActivity`    | query    | Permission `triggers:view`                       | `automationApiRecentActivityInputSchema`       | inline                           |
| `automation.getReportSchedules`   | query    | Permission `triggers:view`                       | `automationApiProjectScopeSchema`              | inline                           |
| `automation.toggleTrigger`        | mutation | Permission `triggers:update`                     | `automationApiToggleTriggerInputSchema`        | `triggerSchema`                  |
| `automation.getTriggerById`       | query    | Permission `triggers:view`                       | `automationApiTriggerScopeSchema`              | inline                           |
| `automation.listSlackChannels`    | mutation | Permission `triggers:update`                     | `automationApiListSlackChannelsInputSchema`    | `slackChannelListingSchema`      |
| `automation.updateTriggerFilters` | mutation | Permission `triggers:update`                     | `automationApiUpdateTriggerFiltersInputSchema` | `triggerSchema`                  |
| `automation.testFireTemplate`     | mutation | Permission `triggers:update`                     | `automationApiTestFireInputSchema`             | `testFireResultSchema`           |
| `automation.previewTriggerEmail`  | query    | Permission `triggers:update`                     | `automationApiPreviewEmailInputSchema`         | `automationEmailPreviewSchema`   |
| `automation.previewMatchedEmail`  | mutation | Permission `triggers:update`                     | `automationApiPreviewMatchedEmailInputSchema`  | `automationEmailPreviewSchema`   |
| `automation.upsert`               | mutation | Permission `triggers:update`                     | `automationApiUpsertInputSchema`               | `triggerSchema`                  |
| `automation.describeQuery`        | query    | Permission `triggers:view`                       | `automationApiDescribeQueryInputSchema`        | `triggerQueryDescriptionSchema`  |
| `automation.previewQueryMatches`  | query    | Permission `triggers:view and traces:view`       | `automationApiPreviewQueryMatchesInputSchema`  | `triggerMatchPreviewSchema`      |
| `automation.findFollowUpActions`  | query    | Permission `triggers:view`                       | `automationApiFollowUpScopeSchema`             | inline                           |
| `automation.countFollowUpActions` | query    | Permission `triggers:view`                       | `automationApiFollowUpScopeSchema`             | `automationFollowUpCountSchema`  |
| `automation.saveFollowUpActions`  | mutation | Permission `triggers:update and triggers:delete` | `automationApiSaveFollowUpActionsInputSchema`  | inline                           |

```typescript
// automation.create
type Input = z.infer<typeof automationApiCreateInputSchema>; // ../contract/src/automation.trpc-schemas.ts:159
type Output = z.infer<typeof triggerSchema>; // ../contract/src/trigger.ts:100

// automation.deleteById
// Input: automationApiTriggerScopeSchema, ../contract/src/automation.trpc-schemas.ts:43
interface Input {
  projectId: string;
  triggerId: string;
}
// Output: automationDeletedSchema, ../contract/src/automation.responses.ts:79
interface Output {
  success: boolean;
}

// automation.getTriggers
// Input: automationApiProjectScopeSchema, ../contract/src/automation.trpc-schemas.ts:31
interface Input {
  projectId: string;
}
// Output: automationListRowSchema.array() (inline, ../contract/src/automation.trpc.ts:64)

// automation.getDailyCap
type Input = z.infer<typeof automationApiProjectScopeSchema>; // ../contract/src/automation.trpc-schemas.ts:31
// Output: automationDailyCapSchema, ../contract/src/automation.responses.ts:62
interface Output {
  cap: number;
}

// automation.getDailyCapStatus
type Input = z.infer<typeof automationApiProjectScopeSchema>; // ../contract/src/automation.trpc-schemas.ts:31
// Output: automationDailyCapStatusSchema, ../contract/src/automation.responses.ts:73
interface Output {
  cap: number;
  counts: Record<
    string,
    {
      count: number;
      skipped: number;
    }
  >;
}

// automation.getTriggerStats
type Input = z.infer<typeof automationApiProjectScopeSchema>; // ../contract/src/automation.trpc-schemas.ts:31
// Output: inline, ../contract/src/automation.trpc.ts:81
type Output = {
  triggerId: string;
  lastFiredAt: unknown | null;
  recentFireCount: number;
  currentlyFiring: boolean;
}[];

// automation.getRecentFires
// Input: automationApiRecentFiresInputSchema, ../contract/src/automation.trpc-schemas.ts:171
interface Input {
  projectId: string;
  triggerId: string;
  limit?: number;
}
// Output: inline, ../contract/src/automation.trpc.ts:85
type Output = {
  id: string;
  triggerId: string;
  customGraphId: string | null;
  createdAt: unknown;
  resolvedAt: unknown | null;
}[];

// automation.getWebhookDeliveries
// Input: automationApiWebhookDeliveriesInputSchema, ../contract/src/automation.trpc-schemas.ts:183
interface Input {
  projectId: string;
  triggerId: string;
  limit?: number;
}
// Output: webhookDeliveryRowSchema.array() (inline, ../contract/src/automation.trpc.ts:90)

// automation.getFireHistory
// Input: automationApiFireHistoryTrpcInputSchema, ../contract/src/automation.trpc-schemas.ts:468
interface Input {
  projectId: string;
  triggerId: string;
  limit?: number;
  cursor?: {
    createdAt: unknown;
    id: string;
  } | null;
}
type Output = z.infer<typeof triggerFirePageSchema>; // ../contract/src/automation.trpc-schemas.ts:440

// automation.getLatestEvaluation
type Input = z.infer<typeof automationApiTriggerScopeSchema>; // ../contract/src/automation.trpc-schemas.ts:43
// Output: inline, ../contract/src/automation.trpc.ts:100
type Output = {
  triggerId: string;
  projectId: string;
  evaluatedAt: unknown;
  verdict: string;
  observedValue: number | null;
  threshold: number | null;
  operator: string | null;
  timePeriodMinutes: number | null;
  skipCode: string | null;
} | null;

// automation.getNextFiring
type Input = z.infer<typeof automationApiTriggerScopeSchema>; // ../contract/src/automation.trpc-schemas.ts:43
type Output = z.infer<typeof nextFiringSchema>; // ../contract/src/automation.trpc-schemas.ts:517

// automation.getRecentActivity
// Input: automationApiRecentActivityInputSchema, ../contract/src/automation.trpc-schemas.ts:196
interface Input {
  projectId: string;
  limit?: number;
}
// Output: inline, ../contract/src/automation.trpc.ts:109
type Output = {
  id: string;
  triggerId: string;
  customGraphId: string | null;
  createdAt: unknown;
  resolvedAt: unknown | null;
}[];

// automation.getReportSchedules
type Input = z.infer<typeof automationApiProjectScopeSchema>; // ../contract/src/automation.trpc-schemas.ts:31
// Output: inline, ../contract/src/automation.trpc.ts:117
type Output = {
  triggerId: string;
  nextRunAt: unknown | null;
  lastRunAt: unknown | null;
  active: boolean;
}[];

// automation.toggleTrigger
// Input: automationApiToggleTriggerInputSchema, ../contract/src/automation.trpc-schemas.ts:210
interface Input {
  triggerId: string;
  active: boolean;
  projectId: string;
}
type Output = z.infer<typeof triggerSchema>; // ../contract/src/trigger.ts:100

// automation.getTriggerById
type Input = z.infer<typeof automationApiTriggerScopeSchema>; // ../contract/src/automation.trpc-schemas.ts:43
// Output: triggerSchema.nullable() (inline, ../contract/src/automation.trpc.ts:125)

// automation.listSlackChannels
// Input: automationApiListSlackChannelsInputSchema, ../contract/src/automation.trpc-schemas.ts:235
interface Input {
  projectId: string;
  slackIntegrationId: string;
}
// Output: slackChannelListingSchema, ../contract/src/automation.responses.ts:108
interface Output {
  channels: {
    id: string;
    name: string;
    isPrivate: boolean;
  }[];
  error: string | null;
  gaps: ("page_cap" | "private_channels_hidden")[];
}

// automation.updateTriggerFilters
// Input: automationApiUpdateTriggerFiltersInputSchema, ../contract/src/automation.trpc-schemas.ts:249
interface Input {
  triggerId: string;
  projectId: string;
  filters: Record<
    string,
    string[] | Record<string, string[]> | Record<string, Record<string, string[]>>
  >;
}
type Output = z.infer<typeof triggerSchema>; // ../contract/src/trigger.ts:100

// automation.testFireTemplate
type Input = z.infer<typeof automationApiTestFireInputSchema>; // ../contract/src/automation.trpc-schemas.ts:329
// Output: testFireResultSchema, ../contract/src/test-fire.ts:74
interface Output {
  channel: "email" | "slack" | "webhook";
  recipientCount: number;
  usedDefault: boolean;
  missingVariables: string[];
  errors: string[];
  httpStatus?: number;
}

// automation.previewTriggerEmail
type Input = z.infer<typeof automationApiPreviewEmailInputSchema>; // ../contract/src/automation.trpc-schemas.ts:344
// Output: automationEmailPreviewSchema, ../contract/src/automation.trpc-schemas.ts:387
interface Output {
  subject: string;
  html: string;
  usedDefault: boolean;
  missingVariables: string[];
  errors: string[];
}

// automation.previewMatchedEmail
type Input = z.infer<typeof automationApiPreviewMatchedEmailInputSchema>; // ../contract/src/automation.trpc-schemas.ts:371
type Output = z.infer<typeof automationEmailPreviewSchema>; // ../contract/src/automation.trpc-schemas.ts:387

// automation.upsert
type Input = z.infer<typeof automationApiUpsertInputSchema>; // ../contract/src/automation.trpc-schemas.ts:425
type Output = z.infer<typeof triggerSchema>; // ../contract/src/trigger.ts:100

// automation.describeQuery
// Input: automationApiDescribeQueryInputSchema, ../contract/src/follow-up-actions.ts:55
interface Input {
  projectId: string;
  query: string;
  monitorId?: string | null;
}
type Output = z.infer<typeof triggerQueryDescriptionSchema>; // ../contract/src/follow-up-actions.ts:78

// automation.previewQueryMatches
// Input: automationApiPreviewQueryMatchesInputSchema, ../contract/src/automation.trpc-schemas.ts:528
interface Input {
  projectId: string;
  query: string;
}
type Output = z.infer<typeof triggerMatchPreviewSchema>; // ../contract/src/trigger.queries.ts:129

// automation.findFollowUpActions
// Input: automationApiFollowUpScopeSchema, ../contract/src/follow-up-actions.ts:34
interface Input {
  projectId: string;
  monitorId: string;
}
// Output: triggerSchema.array() (inline, ../contract/src/automation.trpc.ts:167)

// automation.countFollowUpActions
type Input = z.infer<typeof automationApiFollowUpScopeSchema>; // ../contract/src/follow-up-actions.ts:34
// Output: automationFollowUpCountSchema, ../contract/src/follow-up-actions.ts:43
interface Output {
  count: number;
}

// automation.saveFollowUpActions
type Input = z.infer<typeof automationApiSaveFollowUpActionsInputSchema>; // ../contract/src/follow-up-actions.ts:112
// Output: triggerSchema.array() (inline, ../contract/src/automation.trpc.ts:177)
```

### `emailSuppression`

Contract `../contract/src/email-suppression.trpc.ts:32`, router `src/transport/email-suppression.trpc.ts:22`.

| Procedure                                  | Kind     | Gate                                                                                                                                                                            | Input                             | Output                               |
| ------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------ |
| `emailSuppression.resolveUnsubscribeToken` | query    | Public: the unsubscribe link arrives in a mail client where no session exists; the single-purpose token in it, whose HMAC binds it to one recipient, is the whole authorization | `resolveUnsubscribeInputSchema`   | `unsubscribeViewSchema`              |
| `emailSuppression.confirmUnsubscribe`      | mutation | Public: the unsubscribe link arrives in a mail client where no session exists; the single-purpose token in it, whose HMAC binds it to one recipient, is the whole authorization | `confirmUnsubscribeInputSchema`   | `emailSuppressionAcknowledgedSchema` |
| `emailSuppression.getAll`                  | query    | Permission `triggers:view`                                                                                                                                                      | `suppressionProjectScopeSchema`   | inline                               |
| `emailSuppression.getPage`                 | query    | Permission `triggers:view`                                                                                                                                                      | `emailSuppressionPageInputSchema` | `emailSuppressionPageSchema`         |
| `emailSuppression.remove`                  | mutation | Permission `triggers:manage`                                                                                                                                                    | `removeSuppressionInputSchema`    | `emailSuppressionAcknowledgedSchema` |

```typescript
// emailSuppression.resolveUnsubscribeToken
// Input: resolveUnsubscribeInputSchema, ../contract/src/email-suppression.trpc.ts:18
interface Input {
  token: string;
}
// Output: unsubscribeViewSchema, ../contract/src/automation.ts:49
interface Output {
  projectName: string;
  triggerName: string | null;
  email: string;
}

// emailSuppression.confirmUnsubscribe
// Input: confirmUnsubscribeInputSchema, ../contract/src/email-suppression.trpc.ts:21
interface Input {
  token: string;
  scope: "trigger" | "project";
}
// Output: emailSuppressionAcknowledgedSchema, ../contract/src/automation.ts:114
interface Output {
  ok: boolean;
}

// emailSuppression.getAll
// Input: suppressionProjectScopeSchema, ../contract/src/email-suppression.trpc.ts:27
interface Input {
  projectId: string;
}
// Output: inline, ../contract/src/email-suppression.trpc.ts:43
type Output = {
  id: string;
  email: string;
  triggerId: string | null;
  reason: string;
  createdAt: unknown;
  triggerName: string | null;
}[];

// emailSuppression.getPage
// Input: emailSuppressionPageInputSchema, ../contract/src/automation.ts:93
interface Input {
  projectId: string;
  limit?: number;
  cursor?: {
    createdAt: unknown;
    id: string;
  } | null;
}
type Output = z.infer<typeof emailSuppressionPageSchema>; // ../contract/src/automation.ts:105

// emailSuppression.remove
// Input: removeSuppressionInputSchema, ../contract/src/email-suppression.trpc.ts:30
interface Input {
  projectId: string;
  id: string;
}
type Output = z.infer<typeof emailSuppressionAcknowledgedSchema>; // ../contract/src/automation.ts:114
```

## Sockets

None: this module declares no websocket, rawsocket or rawhttp door.

## Workers

### Pipeline `automation_microbatch` (aggregate `global`)

Declared at `src/eventing/automation-microbatch.pipeline.ts:49`.

| Kind            | Name                | Handles                                                                                                          | Declared at                                         |
| --------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| command         | –                   | –                                                                                                                | `src/eventing/automation-microbatch.pipeline.ts:55` |
| process manager | `triggerMicrobatch` | every 1 min (`TRIGGER_MICROBATCH_CLOCK_EVERY_MS = TRIGGER_MICROBATCH_TICK_MS`); intents `prune`, `tick` (outbox) | `src/eventing/automation-microbatch.pipeline.ts:69` |

### Pipeline `automation_trace_erasure` (aggregate `automation_trace_erasure`)

Declared at `src/eventing/automation-trace-erasure.pipeline.ts:165`. Events: `automationTraceRowsErasedEventSchema`, `automationTraceRowsEraseFailedEventSchema`.

| Kind            | Name                         | Handles                                                              | Declared at                                             |
| --------------- | ---------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------- |
| command         | `recordTraceRowsErased`      | –                                                                    | `src/eventing/automation-trace-erasure.pipeline.ts:170` |
| command         | `recordTraceRowsEraseFailed` | –                                                                    | `src/eventing/automation-trace-erasure.pipeline.ts:171` |
| peer subscriber | `eraseTraceRows`             | `lw.trace_erasure.traces_marked` from [trace](../../trace/README.md) | `src/eventing/automation-trace-erasure.pipeline.ts:172` |

### Pipeline `automations` (aggregate `trigger`)

Declared at `src/eventing/automation.pipeline.ts:280`. Events: `triggerMatchRecordedEventSchema`, `...reportScheduleEventSchemas`.

| Kind            | Name                                 | Handles                                                                                                                                       | Declared at                               |
| --------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| command         | `recordTriggerMatch`                 | –                                                                                                                                             | `src/eventing/automation.pipeline.ts:287` |
| command         | `configureReportSchedule`            | –                                                                                                                                             | `src/eventing/automation.pipeline.ts:302` |
| command         | `pauseReportSchedule`                | –                                                                                                                                             | `src/eventing/automation.pipeline.ts:303` |
| command         | `resumeReportSchedule`               | –                                                                                                                                             | `src/eventing/automation.pipeline.ts:304` |
| command         | `requestReportRun`                   | –                                                                                                                                             | `src/eventing/automation.pipeline.ts:305` |
| command         | `settleReportRun`                    | –                                                                                                                                             | `src/eventing/automation.pipeline.ts:306` |
| process manager | `triggerSettlement`                  | intents `logOverflow`, `persistMatch`, `notifyDigest`, `persistMatch`, `notifyDigest`, `logOverflow`, `notifyDigest`, `persistMatch` (outbox) | `src/eventing/automation.pipeline.ts:307` |
| process manager | `reportSchedule`                     | intents `dispatchReport` (outbox)                                                                                                             | `src/eventing/automation.pipeline.ts:412` |
| process manager | `automationAudit`                    | every 1 d (`AUTOMATION_AUDIT_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `pruneAudit`, `recordAudit` (outbox)                          | `src/eventing/automation.pipeline.ts:428` |
| process manager | `triggerSentRetention`               | every 1 d (`TRIGGER_SENT_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000`); intents `pruneTriggerSent` (outbox)                                       | `src/eventing/automation.pipeline.ts:445` |
| process manager | `graphAlertSweep`                    | every 30 s (`GRAPH_ALERT_SWEEP_INTERVAL_MS`); intents `evaluateGraph`                                                                         | `src/eventing/automation.pipeline.ts:460` |
| peer subscriber | `traceSpanTriggerMatch`              | `lw.obs.trace.span_received` from [trace](../../trace/README.md)                                                                              | `src/eventing/automation.pipeline.ts:471` |
| peer subscriber | `traceOriginTriggerMatch`            | `lw.obs.trace.origin_resolved` from [trace](../../trace/README.md)                                                                            | `src/eventing/automation.pipeline.ts:493` |
| peer subscriber | `evaluationCompletedTriggerMatch`    | `lw.evaluation.completed` from [evaluation](../../evaluation/README.md)                                                                       | `src/eventing/automation.pipeline.ts:515` |
| peer subscriber | `evaluationReportedTriggerMatch`     | `lw.evaluation.reported` from [evaluation](../../evaluation/README.md)                                                                        | `src/eventing/automation.pipeline.ts:542` |
| peer subscriber | `traceSpanGraphActivity`             | `lw.obs.trace.span_received` from [trace](../../trace/README.md)                                                                              | `src/eventing/automation.pipeline.ts:576` |
| peer subscriber | `traceOriginGraphActivity`           | `lw.obs.trace.origin_resolved` from [trace](../../trace/README.md)                                                                            | `src/eventing/automation.pipeline.ts:586` |
| peer subscriber | `evaluationCompletedGraphActivity`   | `lw.evaluation.completed` from [evaluation](../../evaluation/README.md)                                                                       | `src/eventing/automation.pipeline.ts:596` |
| peer subscriber | `evaluationReportedGraphActivity`    | `lw.evaluation.reported` from [evaluation](../../evaluation/README.md)                                                                        | `src/eventing/automation.pipeline.ts:606` |
| peer subscriber | `monitorDeletedFollowUps`            | `lw.monitor.deleted` from [monitor](../../monitor/README.md)                                                                                  | `src/eventing/automation.pipeline.ts:620` |
| peer subscriber | `monitorReplicatedFollowUps`         | `lw.monitor.replicated` from [monitor](../../monitor/README.md)                                                                               | `src/eventing/automation.pipeline.ts:627` |
| peer subscriber | `evaluationBatchWindowSettledAlerts` | `lw.evaluation.batch_window_settled` from [evaluation](../../evaluation/README.md)                                                            | `src/eventing/automation.pipeline.ts:641` |
| lane aliases    | `≈ MAIN_TRIGGER_LANE_ALIASES`        | –                                                                                                                                             | `src/eventing/automation.pipeline.ts:647` |
| retention       | `≈ deps.tenantRetention`             | –                                                                                                                                             | `src/eventing/automation.pipeline.ts:648` |

### Tasks

Run by the tasks process, before serve.

| Task          | Class            | Declared at                       |
| ------------- | ---------------- | --------------------------------- |
| `slack-alert` | `SlackAlertTask` | `src/tasks/slack-alert.task.ts:9` |

## Configuration

| Kind   | Leaf                        | Environment variable                   | Declared at                               |
| ------ | --------------------------- | -------------------------------------- | ----------------------------------------- |
| secret | `unsubscribe`               | `NEXTAUTH_SECRET`                      | `src/app/automation.app.ts:515`           |
| config | `emailHourlyCap`            | `TRIGGER_EMAIL_HOURLY_CAP`             | `../contract/src/automation.config.ts:24` |
| config | `tenantDailyCap`            | `TRIGGER_EMAIL_TENANT_DAILY_CAP`       | `../contract/src/automation.config.ts:25` |
| config | `persistDailyCapFree`       | `TRIGGER_PERSIST_DAILY_CAP_FREE`       | `../contract/src/automation.config.ts:26` |
| config | `persistDailyCapPaid`       | `TRIGGER_PERSIST_DAILY_CAP_PAID`       | `../contract/src/automation.config.ts:27` |
| config | `persistDailyCapEnterprise` | `TRIGGER_PERSIST_DAILY_CAP_ENTERPRISE` | `../contract/src/automation.config.ts:28` |
| config | `publicBaseUrl`             | `BASE_HOST`                            | `../contract/src/automation.config.ts:33` |
| config | `slackApiBase`              | `SLACK_API_BASE`                       | `../contract/src/automation.config.ts:35` |
| config | `slackWebhookBase`          | `SLACK_WEBHOOK_BASE`                   | `../contract/src/automation.config.ts:36` |
| config | `allowInsecureLocalUrls`    | `WEBHOOKS_UNSAFE_ALLOW_LOCAL_URLS`     | `../contract/src/automation.config.ts:38` |

<!-- readme:generated:end -->
