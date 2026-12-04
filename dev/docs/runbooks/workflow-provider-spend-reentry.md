# Re-entering workflow provider usage the spend ledger never took

> **Why this exists**: before the `workflow_provider_spend` retry pipeline, a studio workflow
> node's token usage that the gateway spend ledger refused or failed on was logged once and
> dropped (`modules/workflow/process/src/services/workflow-provider-spend.service.ts`). The
> provider had already billed the call, so the ledger, the budgets and the provider bill disagree
> until the usage is re-entered. Spec: `modules/workflow/specs/workflow-provider-spend.feature`.

Since the retry pipeline shipped, a write that throws is handed to the worker and retried for
about six hours (21 attempts, 5 seconds doubling to a 30 minute cap); one that still fails ends
**dead** in the process-manager outbox (process `workflowProviderSpend`), where Ops > Process
managers shows it and an operator redrives it.

The hop before the outbox is the `workflow_provider_spend` queue: the hand-off command is
appended and staged to the process manager's inbox, which lives in Postgres. While Postgres is
down, the group queue retries that command (25 attempts, 0.5 seconds doubling, jittered, to a 10 minute
cap) and then **blocks** its group. A usage handed over with no `workflowProviderSpend` message
is therefore waiting in a blocked `workflow_provider_spend` group: unblock or redrive it from
Ops once Postgres is healthy. Do not re-enter it with the task below; its event already exists,
so the task changes nothing.

While a usage waits (in the queue, in retry, or dead), the ledger and every budget it falls under
count less than the provider billed, so a budget can admit spend it would have refused.

Only two kinds of usage still need this runbook:

1. usage dropped before the retry pipeline was deployed, and
2. usage whose hand-off failed too, logged as `workflow provider usage not written to the
ledger` with a `reason` field (the queue was unreachable as well as the ledger).

## 1. Find each dropped entry in the logs

Every dropped entry is one error line from logger `langwatch:workflows:provider-spend` with the
message `workflow provider usage not written to the ledger`. The entry's figures are top-level
fields on that line: `requestId`, `projectId`, `model`, `requestType`, `usage`, `durationMs`,
`occurredAt` (and `modelProviderId` when the run named one). Either `status` or `error` says why.

Re-enter only lines carrying `error` (the ledger threw). A line with `status: "unattributed"` is
a project with no team to bill and one with `status: "unavailable"` a deployment with no spend
pipeline: no retry changes either, and re-entering them only logs them again.

LogQL (Grafana / Loki). Set the stream selector to the deployment's api and worker streams; the
filters after it are what matter:

```logql
{service_name=~"langwatch.*"}
  |= "workflow provider usage not written to the ledger"
  | json
  | name = "langwatch:workflows:provider-spend"
```

Run it over the incident window (a few minutes either side of the drop alerts) and copy each
matching line **whole** as raw JSON.

CloudWatch Logs Insights, over the same window and the api and worker log groups:

```
fields @timestamp, @message
| filter name = "langwatch:workflows:provider-spend"
| filter msg = "workflow provider usage not written to the ledger"
| sort @timestamp asc
```

Check each line's `requestId` starts with `workflow:`. A line holds no secret and no prompt
content, only the figures; it still names a project, so keep it out of tickets and chat.

## 2. Re-enter them

From a shell on the deployed release image (the same image the pre-roll upgrade Job uses), run
the task once with every line as its own argument, single-quoted:

```bash
pnpm task workflow-provider-usage-reenter '<line 1 JSON>' '<line 2 JSON>'
```

The task checks every line before it hands any over, so a malformed line re-enters nothing and
fails with `validation_error`. It logs each request id it handed over; check each one in
step 3, since a request id handed over before is one event and leaves its existing message as it
was. Each valid line is sent as the `requestProviderUsageWrite`
command; a worker writes it to the ledger through the outbox, with the same retries and dead
letter as a live run.

### Why running it twice, or for usage that did land, counts nothing twice

The ledger request id is `workflow:<trace>:<workflow>:<node>:<model>`, carried on the line.

- The command and its event are keyed `provider_usage_write:<request id>`: a second run is one
  event and one outbox write.
- The gateway's `confirmSpend` event is keyed `<project>:<request id>:confirmed`, so the event
  store drops a duplicate; the spend fold writes absolute values per request; and the budget
  debit skips any budget the request has already debited.

A usage that has already been through the retry pipeline (its outbox message is dispatched or
dead) is not re-entered by this task, because its event already exists. Redrive a dead one from
Ops > Process managers > `workflowProviderSpend` instead.

## 3. Check it landed

- Ops > Process managers > `workflowProviderSpend`: the message keyed by the request id is
  `dispatched`. A `dead` one shows its last error; fix the cause and redrive it.
- The project's spend event ledger shows one `workflow` row for each request id.
