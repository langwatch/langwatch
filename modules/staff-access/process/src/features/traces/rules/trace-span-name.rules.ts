/**
 * Which span names and routes are ours to answer (ADR-202, amendment 2026-12-01). A server span
 * is named after its raw path and a page load after its URL, so a segment outside this
 * vocabulary may be caller text: it reads as `*`. A word missing here only withholds more.
 */
const ROUTE_WORDS = new Set(
  `access actions activity admin agent-cache agent-stops agent-testing agents alerts all analytics
  annotation-scores annotations anomaly-rules api api-key api-keys approve ard ard.json attachments
  audit audit-log auth authentication authorize automations backoffice batch batches billed
  billing-events bindings blobs boards bootstrap braids browser-tab budget budget-overview budgets
  bug-reports cache-rules call calls cancel catalog charts chat checkup claim cli clickhouse clone
  cloud coding-agent collector confirmation connect connectors control conversations copies
  cost-centers costs credentials curated custom dashboard dashboard-widgets dashboards data-privacy
  data-retention dataset datasets dead-letters deliveries deny departments device-approval
  device-code directory directory-sync disable docs dspy duplicate edit elevenlabs enable end
  end-users endpoints entries error estimate evaluate evaluations evaluators event-sourcing
  event-types events exchange experiment experiments explain facets feature-flags files fires
  forgot-password foundry frames functions gateway governance grants graphs groups guardrails health
  impersonate imports ingest ingestion ingestion-key ingestion-keys ingestion-sources
  ingestion-templates init insights instant-evals integrations internal inventory invite invites
  join labels langy license licenses list local log_results log_steps logout logs lookup mcp me
  members messages metadata metrics migrations model-costs model-defaults model-providers monitors
  my-queue new ocsf onboarding online-evaluations operators ops optimization organization
  organizations otel ottl-rules people permissions personal-project placement plans platform-health
  poll processes profile project project-key projections projects prompts provider providers
  pull-request-usage pull-requests query queues records redeem reference refresh register registry
  relay reorder replay reports requests reset reset-password restore result results resume retry
  revoke role-bindings roles roll-secret rotate routing-policies rum run run-plans runs sample
  scenario-events scenarios scheduler schedules schema scim scim-tokens search seat-use secrets
  security security-lake session sessions settings settle-settings setup share signals signin signup
  simulation-runs simulations slack slack-connections sources spend spend-events spend-summaries sse
  sso-connections staff-access status stop stored-objects stream stripe studio subscribers
  subscription subscriptions suites suspensions sync tags teams templates test test-fire test-suites
  timeseries toggle tool-catalog topic-clustering topics trace traces track track_event transcript
  trigger triggers trpc turn ui unsubscribe upgrades upload uploads usage user-avatar users v1 v2 v3
  validate verify-email versions virtual-key virtual-keys waits webhook webhooks welcome widgets
  wizard workbench workbench-state workflows workspace`.split(/\s+/),
);

const ROUTE_PARAMETERS = new Set(
  `agentId batchRunId bindingId callId chartId check conversationId dashboardId datasetSlug evaluator
  evaluatorId experiment filename functionName grantId groupId id idOrSlug inviteId label
  modelProviderId name openTab organization organizationId project projectId provider recordId
  reportId requestId resource runId scenarioRunId sessionId slug slugOrId sourceId span subpath tag
  team teamId templateId trace traceId triggerId turnId userId version versionId waitId widgetId
  workflow workflowId`.split(/\s+/),
);

const OPERATIONS = new Set([
  "boot",
  "browser.error",
  "documentLoad",
  "documentFetch",
  "resourceFetch",
  "clickhouse.query",
  "pipeline.process",
  "langy.chat.warm_worker",
  "langy.chat.dispatch_turn",
  "langy.chat.cancel_turn",
  "HTTP GET",
  "HTTP POST",
  "HTTP PUT",
  "HTTP PATCH",
  "HTTP DELETE",
]);

/** Names our own code writes from its identifiers; letters only, so an id or token never fits. */
const OPERATION_SHAPES = [
  /^trpc(\.[a-z][A-Za-z]{1,40}){2,3}$/,
  /^[A-Z][A-Za-z]{2,60}(Service|Repository|Router|Sourcing|Objects|Command|Adapter|V1)\.[a-z][A-Za-z]{1,60}$/,
  /^process [a-z][A-Za-z_]{1,60} (evolve|dispatch [a-z][A-Za-z_]{1,60})$/,
  /^\{[a-z]+(-[a-z]+)*(\/[a-z]+(-[a-z]+)*)*\}\/queue$/,
];

const ROUTE_NAME = /^(\[?(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\]?|navigation) (\/\S*)$/;
const MAX_ROUTE_SEGMENTS = 12;

/** A route with each segment outside the vocabulary as `*`; undefined for anything else. */
export function asKnownRoute(value: string): string | undefined {
  if (!value.startsWith("/")) return undefined;
  const segments = value.split("/").slice(1);
  if (segments.length > MAX_ROUTE_SEGMENTS) return undefined;
  return `/${segments.map(knownSegmentOf).join("/")}`;
}

function knownSegmentOf(segment: string): string {
  if (segment === "" || ROUTE_WORDS.has(segment)) return segment;
  const parameter = /^:([A-Za-z]+)[?*+]?$/.exec(segment)?.[1];
  return parameter !== undefined && ROUTE_PARAMETERS.has(parameter) ? segment : "*";
}

/** A known operation, or a method or navigation over a known route; undefined to withhold. */
export function asKnownSpanName(name: string): string | undefined {
  if (OPERATIONS.has(name)) return name;
  const isOperation = OPERATION_SHAPES.some((shape) => shape.test(name));
  if (isOperation) return name;
  const [, verb, path] = ROUTE_NAME.exec(name) ?? [];
  if (verb === undefined || path === undefined) return undefined;
  const route = asKnownRoute(path);
  return route === undefined ? undefined : `${verb} ${route}`;
}
