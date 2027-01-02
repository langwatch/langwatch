/**
 * The docs site every remediation link points at.
 */
const DOCS_BASE_URL = "https://langwatch.ai/docs";

function docsUrl(path: string): string {
  return `${DOCS_BASE_URL}${path}`;
}

/**
 * Central remediation registry for handled errors; every `tips` / docs link an error class
 * emits lives here, keyed by the error's `code`. Error classes spread `remediation(code)` into
 * their constructor options instead of inlining copy.
 */

interface RemediationEntry {
  readonly tips?: readonly string[];
  /** Tips for a retryable cause where the code has a lasting one too; `tips` holds the lasting. */
  readonly tipsWhenRetryable?: readonly string[];
  /** Leading-slashed Mintlify path, e.g. "/platform/data-retention". */
  readonly docsPath?: string;
}

const registry = {
  // ---- request boundary ----
  validation_error: {
    tips: [
      "Read `reasons`; each entry names the offending field in meta.field and what was expected in meta.expected",
      "Fix those fields and send the request again; retrying it unchanged will fail identically",
    ],
  },
  projects_required: {
    tips: [
      'Send `projects`, a list of the project ids to read, or the string "all" for every project the key can read; the answer\'s `params.dashboard_context_projects` lists what was read',
      "A key that reads exactly one project, such as a project API key, needs none: it defaults to that project",
    ],
  },
  billing_facts_unavailable: {
    tips: [
      "Read billing facts from the LangWatch Cloud deployment that bills the organization",
      "On Cloud, check that the Stripe secret key is configured when the price catalogue is refused",
    ],
  },
  billing_price_catalogue_too_large: {
    tips: [
      "Archive retired prices in the Stripe dashboard to bring the catalogue under the read's cap",
      "Raise the price page cap in billing's ops facts service when the catalogue has really grown",
    ],
  },
  credit_amount_below_minimum: {
    tips: ["Send an `amountUsd` of at least `meta.minimumUsd` (10)"],
  },
  credit_amount_above_maximum: {
    tips: ["Send an `amountUsd` of at most `meta.maximumUsd` (5000); buy again for more"],
  },
  auto_top_up_threshold_out_of_range: {
    tips: ["Send an `autoTopUp.thresholdUsd` from `meta.minimumUsd` (5) up to the purchase amount"],
  },
  auto_top_up_limit_out_of_range: {
    tips: [
      "Send an `autoTopUp.monthlyLimitUsd` from the purchase amount up to `meta.maximumUsd` (50000)",
    ],
  },
  auto_top_up_unavailable: {
    tips: [
      "Auto top-up is offered on LangWatch Cloud with the release_credits_auto_topup flag on for the organization",
      "Buy without `autoTopUp`, or turn the flag on through an operator rule in /ops/feature-flags",
    ],
  },
  credits_unavailable: {
    tips: [
      "Credits are sold on LangWatch Cloud with the release_strict_credits or release_model_credits flag on for the organization",
      "On Cloud, turn either flag on for the organization through an operator rule in /ops/feature-flags",
    ],
  },
  billing_only_keeps_billing: {
    tips: [
      "To stop a Billing-only member paying, remove them from the organization",
      "To keep them in the organization without Billing, change their organization role to a seat role first, then turn Billing off",
    ],
  },
  billing_only_no_team_access: {
    tips: [
      "Send the Billing-only invite with no `teams` and no `teamIds`",
      "For someone not yet in the organization who needs a team, invite them with a seat role instead, which uses a seat",
      "For a current Billing-only member, change their organization role to a seat role first, then add them to the team",
    ],
  },
  projects_unreadable: {
    tips: [
      "Ask an admin to grant the key's owner `analytics:view` on a project, or use a key that has it",
    ],
  },
  malformed_request: {
    tips: [
      "The body could not be parsed at all; check for truncated JSON, a trailing comma, or a Content-Type that does not match what was sent",
    ],
  },
  unsupported_media_type: {
    tips: [
      "Send the body with the Content-Type in meta.expected; meta.received names the one that was sent",
    ],
  },
  request_body_unreadable: {
    tips: [
      "This usually means the connection closed before the body finished uploading. Send the request again.",
    ],
  },

  // ---- identity ----
  passkey_assertion_refused: {
    tips: [
      "meta.reason names the refusal: unknown_credential, wrong_user, user_verification_missing or bad_signature",
      "Sign with a passkey registered to your own account and unlock it with a fingerprint, face or PIN; a fresh request gets a fresh challenge",
    ],
  },
  email_confirmation_required: {
    tips: [
      "Open the confirmation link sent to your email address, or send a new one from Settings > Security (/settings/security), then retry",
      "Reading stays open; models, evaluators, keys and outbound URLs wait for a confirmed address",
    ],
  },
  identity_password_reset_required: {
    tips: [
      "This password may no longer be used; request a reset link from the forgot-password screen and choose a new password",
      "Signing in through single sign-on, a social provider or a passkey is not affected",
    ],
  },
  auth_human_check_failed: {
    tips: [
      "If this page was open a long while, reload it so the check starts again",
      "If the check never finishes, let your browser load challenges.cloudflare.com or try another browser",
    ],
  },
  auth_human_check_unavailable: {
    tips: ["Wait a minute, then press the button again"],
  },
  auth_sign_up_challenge_failed: {
    tips: [
      "Each check works once: wait for the new check to finish, then press the button again",
      "If the check never finishes, let your browser load challenges.cloudflare.com or try another browser",
    ],
  },
  auth_sign_up_challenge_unavailable: {
    tips: [
      "Wait a minute, then complete the check and press the button again",
      "Signing in to an account you already have is not affected",
    ],
  },

  // ---- dataset storage ----
  stored_object_write_conflict: {
    tips: [
      "Another change to the same file landed while this one was written; send the request again",
    ],
  },
  private_dataplane_unavailable: {
    tips: [
      "Set the variable this error names (CLICKHOUSE_URL__<label>__<orgId> or DATAPLANE_S3__<label>__<orgId>) and restart the api and worker",
      "If it is set, check its value parses: a ClickHouse URL, or S3 JSON with endpoint, bucket, accessKeyId and secretAccessKey",
    ],
  },

  storage_not_writable: {
    tips: [
      "Set S3_BUCKET_NAME (with its credentials) so datasets are stored in object storage",
      "Or point LANGWATCH_LOCAL_STORAGE_PATH at a writable, persistent directory and restart the service",
      "The server log line next to this failure names the directory that was refused",
    ],
  },

  storage_credentials_refused: {
    tips: [
      "On Azure Blob with a shared key, check AZURE_BLOB_ACCOUNT_NAME and AZURE_BLOB_ACCOUNT_KEY name the same account, then restart the api and worker",
      "Under a token mode, check the identity's client id, tenant and secret or federated token; a role grant does not fix a credential Azure rejects",
    ],
    docsPath: "/self-hosting/configuration/environment-variables",
  },

  storage_permission_denied: {
    tips: [
      'Grant the identity "Storage Blob Data Contributor" on the storage account or the container',
      'The control-plane "Contributor" role does not grant data access',
    ],
    docsPath: "/self-hosting/configuration/environment-variables",
  },

  dataset_invalid_column: {
    tips: [
      "Add the column to the dataset, or remove it from the row, and send it again; retrying unchanged will fail identically",
      "The message names the dataset's valid columns",
    ],
  },

  // ---- data retention ----
  data_retention_billed_through_billing: {
    tips: [
      "Ask someone with subscription:manage in the organization to set this length; it adds a storage line to the subscription",
      "Or pick 90 days or less, which the plan includes",
    ],
    docsPath: "/platform/data-retention",
  },
  data_retention_length_above_plan_maximum: {
    tips: [
      "Pick 1 year or less, the longest length a paid cloud plan below Enterprise keeps",
      "Contact us about Enterprise to keep data longer",
    ],
    docsPath: "/platform/data-retention",
  },

  // ---- automations ----
  automation_dataset_unavailable: {
    tips: [
      "Open the automation and pick a dataset that exists, or restore the archived one",
      "Check the column mapping still names columns the dataset has; retrying unchanged will fail identically",
    ],
  },

  // ---- traces ----
  trace_not_found: {
    tips: [
      "If you just sent this trace, retry in a few seconds; ingestion is asynchronous",
      "The id was looked up as a trace id, a trace id prefix, a span id and a scenario run id, in this project and every project of the organisation you can read",
      'Find it by what it contained instead: `langwatch trace search -q "<text>" --since 30d`',
      "Traces are deleted after the project's retention window",
    ],
    docsPath: "/platform/data-retention",
  },
  scenario_run_has_many_traces: {
    tips: [
      "Open one of the listed traces: `langwatch trace get <traceId>`",
      'List them all: `langwatch trace search --filter "scenarioRun:<scenarioRunId>" --since 30d`',
    ],
  },
  trace_withheld_over_plan: {
    tips: [
      "Upgrade the plan on Settings > Subscription to show every held trace again",
      "Or remove members on Settings > Members until they fit the plan",
    ],
  },
  span_not_found: {
    tips: ["Check the span id; spans are deleted with their trace after the retention window"],
    docsPath: "/platform/data-retention",
  },
  query_timeout: {
    tips: ["Narrow the time range", "Add filters to reduce the amount of data scanned"],
  },
  query_memory_exceeded: {
    tips: [
      "In LWQL, query trace_metrics instead of traces, and evaluation_metrics instead of evaluations",
      "On spans or logs, leave out wide columns such as attributes, input, output or log bodies",
      "On spans or logs, add a filter or aggregate rather than reading raw rows",
    ],
  },
  query_scan_limit_exceeded: {
    tips: [
      "If the query reads captured input or output, leave those columns out until the rows are narrowed",
      "Narrow the time range so fewer partitions are read",
      "Add filters to reduce the amount of data scanned",
      "Aggregate in the query rather than reading raw rows",
    ],
  },
  filter_too_complex: {
    tips: [
      "Split the filter into two searches, or drop the clauses that narrow it least; the limit counts every AND, OR and NOT",
    ],
  },
  filter_parse_error: {
    tips: [
      "Check the filter syntax near the indicated position; filters are field:value pairs combined with AND/OR",
    ],
  },
  filter_field_unknown: {
    tips: [
      "Use one of the fields listed in meta.knownFields; meta.hint names the likely one",
      "Field names are case-sensitive",
      "Text in the trace input or output has no field: search it with a quoted phrase and no field, or -q",
      "`label:<name>` matches the trace's metadata labels",
    ],
  },
  filter_value_refused: {
    tips: [
      "meta.field names the field whose value the shorthand filter cannot answer exactly",
      "Ask for that value with a LangWatchQL statement instead",
    ],
  },
  lwql_unparseable: {
    tips: [
      "Read `meta.violations`; each entry carries the line and column the parser stopped at",
      "The endpoint accepts native ClickHouse SQL; check for an unclosed quote, bracket, or parenthesis first",
    ],
  },
  lwql_not_permitted: {
    tips: [
      "Read `meta.violations`; each entry names the rule (`code`) and the clause (`clause`) that was refused",
      "Submit one read-only SELECT; writes, DDL, SETTINGS, FORMAT, INTO OUTFILE and table functions are all refused",
      "Read only the datasets the schema endpoint lists for this key, and select fields by name rather than with `*`",
    ],
  },
  lwql_parameter_invalid: {
    tips: [
      "Read `meta.parameter`; it names the placeholder whose value could not be read as its declared type",
      "A `DateTime` or `DateTime64` placeholder takes `YYYY-MM-DD HH:MM:SS[.fff]` with no `T` or `Z`; send UTC in that form",
    ],
  },
  lwql_parameter_missing: {
    tips: [
      "Read `meta.parameters`; it lists every parameter the SQL declares that the request left unset",
      "Send a value for each under `parameters`, keyed by the name inside the braces: `{since:DateTime}` reads `parameters.since`",
      "`dashboard_context_period_start` and `dashboard_context_period_end` are the exception; send them as `timeWindow: { start, end }`, never under `parameters`",
      "`dashboard_context_granularity_seconds` is also an exception; send it as the request's own `granularitySeconds` field, never under `parameters`",
    ],
  },
  lwql_pass_column_missing: {
    tips: [
      "Read `meta.column`; it names the column the read restricts and the query does not output",
      "Select it by name, for example `SELECT TraceId, ConversationId, ... FROM conversations`",
    ],
  },
  lwql_reserved_parameter_supplied: {
    tips: [
      "Read `meta.parameters`; it lists the reserved names the request set for itself",
      "`dashboard_context_period_start` and `dashboard_context_period_end` are supplied by the surface showing the chart; send `timeWindow: { start, end }` instead and drop them from `parameters`",
      "`dashboard_context_granularity_seconds` is likewise supplied by the surface; drop it from `parameters` and send it as the request's own `granularitySeconds` field instead",
      "`dashboard_context_sources` and `dashboard_context_projects` are likewise supplied; drop them from `parameters` and send the request's own `sources` and `projects` fields instead",
      "`dashboard_context_timezone` is likewise supplied; drop it from `parameters` and send the request's own `timeZone` field, an IANA name such as `America/Los_Angeles`",
    ],
  },
  lwql_reserved_parameter_type: {
    tips: [
      "Read `meta.parameters`; it lists the reserved names declared with the wrong type",
      "Declare each time-window name as `DateTime` or `DateTime64`, for example `{dashboard_context_period_start:DateTime}`; the interval they describe is half-open, `>= {dashboard_context_period_start:DateTime} AND < {dashboard_context_period_end:DateTime}`",
      "Declare `dashboard_context_sources` and `dashboard_context_projects` as `Array(String)`, for example `{dashboard_context_sources:Array(String)}`",
      "Declare `dashboard_context_timezone` as `String`, for example `toStartOfDay(OccurredAt, {dashboard_context_timezone:String})`",
    ],
  },
  lwql_result_too_large: {
    tips: [
      "Read `meta.maxResultBytes`; the response exceeded that byte ceiling",
      "Select fewer columns, or a smaller LIMIT, so the result fits under the cap",
    ],
  },
  lwql_granularity_parameter_type: {
    tips: [
      "Read `meta.parameters`; it lists the parameter whose declaration was refused",
      "Declare dashboard_context_granularity_seconds as UInt32, for example {dashboard_context_granularity_seconds:UInt32}",
      "When the surface supplies the step itself, it must be one of the offered steps: 1 second, 1 minute, or 1 hour",
    ],
  },
  lwql_granularity_too_fine: {
    tips: [
      "The requested bucket size would produce more datapoints than one query may return for this period",
      "Use a bucket size that fits the range from the offered steps -- 1 second, 1 minute or 1 hour -- or narrow the date range",
    ],
  },
  lwql_granularity_requires_window: {
    tips: [
      "A chart declaring dashboard_context_granularity_seconds must also declare {dashboard_context_period_start:DateTime} and {dashboard_context_period_end:DateTime}",
      "The bucket budget is computed against the period those two bounds describe",
    ],
  },
  lwql_not_enabled: {
    tips: [
      "The LangWatchQL feature is not enabled for this project; retrying will not help",
      "Ask an administrator to enable the SQL workbench for this project",
    ],
  },
  lwql_not_provisioned: {
    tips: [
      "This organisation's data is on a server LangWatchQL is not provisioned on; retrying will not help",
      "On a self-hosted install, let the deploy provision the LangWatchQL access model, then retry",
    ],
  },
  custom_chart_playground_not_enabled: {
    tips: [
      "Dashboard widgets need both Dashboards and LangWatchQL enabled for this project; retrying will not help",
      "Use the lwql-charts skill / `langwatch chart` commands for a saved dashboard chart instead",
    ],
  },
  saved_workbench_chart_already_exists: {
    tips: [
      "A saved chart with this id already exists in this project",
      "Retry with a different id, or omit the id to have the server mint one",
    ],
  },
  saved_workbench_chart_not_found: {
    tips: [
      "Check the chart id; a chart saved in another project is not readable from this one",
      "List the project's saved charts to see which ids exist",
    ],
  },
  saved_workbench_chart_dashboard_not_found: {
    tips: [
      "Check the dashboard id; a dashboard from another project cannot be used for placement in this project",
      "List the project's dashboards to see which ids exist",
    ],
  },
  saved_workbench_chart_specification_refused: {
    tips: [
      "Read `meta.errors`; each entry names the rule (`rule`) and the JSON path (`path`) that was refused",
      "A specification may only read the datasets the workbench registers, and may not load anything over the network",
      "The same specification is refused when rendering, so saving it unchanged will not help",
    ],
  },
  saved_workbench_chart_definition_invalid: {
    tips: [
      "This is a defect on our side; the stored chart cannot be read back and retrying will not help",
      "Save the chart again from the workbench to replace the unreadable definition",
    ],
  },
  saved_workbench_charts_disabled_for_playground: {
    tips: [
      "The custom-chart-playground is enabled for this project, which turns off saved workbench charts; retrying will not help",
      "Use the dashboard-widgets skill / `langwatch dashboard widget` commands instead",
    ],
  },
  lwql_unknown_identifier: {
    tips: [
      "Check the column name against the dataset's columns; a typo is the usual cause",
      "Column existence is only known when the query runs, so a saved chart can carry this until it is run",
    ],
  },
  lwql_invalid_query: {
    tips: [
      "Check the aggregates, types and function arguments in the SQL; the database refused it as written",
      "Aggregate functions such as count() or any() belong in SELECT, HAVING or a subquery, not in WHERE",
    ],
  },
  lwql_unavailable: {
    // Split by `retryable`: lasting (not set up, a key map conflict or unreadable
    // mode) gets the setup step and no retry wording; passing (a key map filling
    // in, a server not answering) gets the retry. Each tip is one sentence of the
    // presentation description, so the app does not show it twice.
    tips: [
      "Analytics SQL isn't set up on the server that holds this workspace's data, or its set-up needs a fix only an administrator can make",
      "Ask your workspace administrator to check how analytics SQL is set up, or contact LangWatch support",
    ],
    tipsWhenRetryable: [
      "This usually clears within a few minutes, so try again shortly",
      "If your organisation uses its own ClickHouse, its key map may still be filling in or the server may not be answering",
      "If it keeps happening, ask your workspace administrator or contact support",
    ],
  },
  lwql_provisioning_incomplete: {
    tips: [
      "The deployment's LangWatchQL access is provisioned, but the identity's grants on one dataset this query needs are incomplete",
      "This is a platform-side gap, not a per-workspace setting; retry shortly, and contact support if it persists",
    ],
  },
  page_too_deep: {
    tips: [
      "Narrow the time range or filters so the page falls inside the window",
      "Walk forward page by page, which has no depth limit",
    ],
  },
  clickhouse_unavailable: {
    tips: [
      "This is a temporary platform issue; retry in a few seconds",
      "If it persists, check the LangWatch status page or contact support",
    ],
  },
  upgrade_in_progress: {
    tips: [
      "Wait the Retry-After seconds and send the call again; the upgrade finishes on its own",
      "If it lasts, an operator can follow the upgrade on Ops > Upgrades",
    ],
  },
  clickhouse_overloaded: {
    tips: [
      "Too many queries were running at once; retry in a few seconds",
      "Narrow the time range or add filters so the query costs less to run",
    ],
  },
  clickhouse_system_identity_absent: {
    tips: [
      "Give this process the ClickHouse system credential, or send the statement from the worker (ADR-272)",
      "An insert needs CLICKHOUSE_URL or the insert-only CLICKHOUSE_WRITER_URL on this process (ADR-272 Decided 12)",
    ],
  },

  // ---- api keys ----
  api_key_not_found: {
    tips: [
      "Check the API key id; the key may have been deleted or never created",
      "List the keys on the organization to find the right id",
    ],
    docsPath: "/api-reference/api-keys/overview",
  },
  api_key_not_owned: {
    tips: ["Ask the key's owner or an organization admin to make this change"],
    docsPath: "/api-reference/api-keys/overview",
  },
  api_key_already_revoked: {
    tips: ["Revoked keys cannot be reactivated — create a new API key if you need one"],
    docsPath: "/api-reference/api-keys/create-api-key",
  },
  api_key_expired: {
    tips: ["An expired key cannot be rotated. Create a new API key instead"],
    docsPath: "/api-reference/api-keys/create-api-key",
  },
  api_key_permission_denied: {
    tips: [
      "Check that the key has this permission. A person's key also reaches only the projects its owner can open, so re-creating it does not widen that",
    ],
    docsPath: "/api-reference/api-keys/create-api-key",
  },
  impersonation_cannot_mint_credential: {
    tips: [
      "No role or grant changes this; leave impersonation, and ask the member to create or rotate the key themselves",
    ],
  },
  legacy_project_key_ingestion_only: {
    tips: [
      "On a personal project, only a personal key made by the project's owner works; a service key is refused there",
    ],
    docsPath: "/platform/api-keys",
  },
  api_key_permission_not_delegable: {
    tips: [
      "A wider key or a higher role does not change this; make the change in LangWatch instead",
    ],
    docsPath: "/api-reference/api-keys/create-api-key",
  },
  api_key_scope_violation: {
    tips: [
      "A key cannot be granted a scope you do not hold yourself; lower the requested scope or ask an admin to create the key",
    ],
    docsPath: "/api-reference/api-keys/create-api-key",
  },
  project_visibility_too_wide: {
    tips: ["Bind the key to the teams or projects it works with instead of the whole organization"],
    docsPath: "/api-reference/api-keys/create-api-key",
  },
  docs_origin_not_registered: {
    tips: [
      "Open the playground from a documentation site this installation registers, or paste an API key instead",
      "A self-hosted installation registers more documentation sites in its configuration",
    ],
  },
  docs_playground_sessions_disabled: {
    tips: [
      "Paste an API key into the playground instead",
      "An organisation admin can turn docs playground sessions back on under Settings, Authentication",
    ],
  },
  api_key_reserved_name: {
    tips: [
      "This name is reserved for keys LangWatch manages on your behalf; pick a different name",
    ],
    docsPath: "/api-reference/api-keys/create-api-key",
  },

  // ---- ingestion sources ----
  ingestion_source_disabled: {
    tips: [
      "Stop the exporter, or ask an organization admin to set the source back to active",
      "Events refused while the source was disabled are not kept; resend them after re-enabling if you need them",
    ],
    docsPath: "/ai-governance/ingestion-sources/index",
  },
  // ---- ingestion keys ----
  ingestion_key_not_found: {
    tips: [
      "Check the key id against your own ingestion keys; another person's key and a key outside this organization both read as not found",
      "List your ingestion keys to find the right id",
    ],
  },
  ingestion_key_revoke_incomplete: {
    tips: [
      "Retry the rotation; keys already revoked stay revoked and only the survivors named in meta.survivors are attempted again",
      "No new key was minted, so the tokens in use are unchanged",
    ],
  },
  ingestion_key_session_revoked: {
    tips: [
      "Run `langwatch login --device` on this machine to start a new session, then mint again",
    ],
  },
  ingestion_key_source_not_allowed: {
    tips: [
      "A tool the CLI wraps gets its key from `langwatch instrument <tool>` on the machine that runs it",
      "Any other source needs a published ingestion template that names it; pass that template's id",
    ],
  },
  ingestion_key_workspace_missing: {
    tips: [
      "Sign in to the organization once so your personal workspace is created, then mint again",
    ],
  },

  // ---- management API (organization, members, roles, role bindings) ----
  pii_checks_price_admin_only: {
    tips: [
      "Ask an organization admin to accept the price of PII checks: signed in to the app, they switch on a PII check and confirm its price",
      "An API key cannot accept it; once it is accepted, API keys can switch PII checks on",
    ],
    docsPath: "/evaluations/evaluators/built-in-evaluators",
  },
  pii_model_plan_required: {
    tips: [
      "The PII evaluator and guardrail run on the LangWatch PII model, billed per character on a paid plan",
      "Upgrade the organization's plan, or on a self-hosted deployment add an Enterprise licence",
    ],
    docsPath: "/pricing",
  },
  pii_text_too_long: {
    tips: [
      "PII detection takes at most 1,000,000 characters per text",
      "Split the text into shorter parts and check each one",
    ],
  },
  enterprise_plan_required: {
    tips: [
      "This part of the API is available on the Enterprise plan; meta.feature names which capability was refused",
      "Talk to your account team or visit the pricing page to upgrade the organization's plan",
    ],
    docsPath: "/pricing",
  },
  insufficient_permissions: {
    tips: [
      "The credential lacks the permission named in meta.required_permission",
      "Ask an organization admin to grant that permission, or use an API key whose bindings include it",
    ],
    docsPath: "/platform/rbac",
  },
  grant_expiry_in_past: {
    tips: [
      "expiresAt must be strictly in the future at the moment of the write; an instant equal to now is already over",
      "Send an ISO-8601 timestamp, e.g. 2026-12-31T23:59:59Z; meta.expiresAtMs carries the value that was rejected",
    ],
    docsPath: "/platform/rbac",
  },
  role_binding_already_exists: {
    tips: [
      "An identical binding (same principal, role, and scope) already exists; treat this as already done",
      "List the role bindings to find the existing one if you need its id",
    ],
    docsPath: "/platform/rbac",
  },
  custom_role_in_use: {
    tips: [
      "Remove or reassign the role's assignments and bindings first; meta.userCount and meta.bindingCount say how many there are",
    ],
    docsPath: "/platform/rbac",
  },
  custom_role_name_taken: {
    tips: [
      "Role names are unique per organization; pick a different name, or update the existing role instead",
    ],
    docsPath: "/platform/rbac",
  },
  organization_slug_taken: {
    tips: [
      "Organization slugs are unique across the instance; pick a different slug, or omit it to derive one from the name",
    ],
  },
  organization_suspended: {
    tips: [
      "Re-enable a member, or reactivate a member's account, then create the credential again",
      "Keys and virtual keys made before stay as they are; revoke the ones you no longer need",
    ],
  },
  workflow_result_too_large: {
    tips: [
      "The workflow ran, but its result is over the 6 MB one synchronous answer can carry",
      "Return less from the end node: fewer rows, shorter text, or a reference to stored data instead of the data itself",
    ],
    docsPath: "/workflows/overview",
  },
  duplicate_invite: {
    tips: [
      "A pending invite for this email already exists; resend it, revoke it first, or treat this as already done",
    ],
  },
  scim_token_not_found: {
    tips: [
      "Check the token id; the token may already be revoked",
      "List the organization's SCIM tokens to find the right id",
    ],
    docsPath: "/platform/scim",
  },

  braids_not_enabled: {
    tips: [
      "Braid management is not switched on for this organisation yet; retrying will not help",
      "Removing a braid and revoking a signing key still work; ask LangWatch to switch braids on to create or change them",
    ],
  },
  braids_turned_off: {
    tips: [
      "On the Enterprise plan, an organisation admin can turn Braids on in the organisation's Braids settings",
      "While Braids is off, existing braids are paused and kept; removing a braid and revoking a signing key still work",
    ],
    docsPath: "/features/braids",
  },

  // ---- personal workspace reads ----
  // Both are hit almost entirely by agents and CLIs, which have no UI to fall
  // back on, so the tips have to name the key to swap in rather than restate
  // the refusal.
  personal_project_key_required: {
    tips: [
      "Send the API key from your own personal workspace; a shared or team workspace key names no single owner to report for",
      "Every personal workspace carries its own API key on its settings page",
    ],
  },
  personal_usage_key_mismatch: {
    tips: [
      "Send a key scoped to your own personal workspace; being allowed to view a workspace is not the same as it being yours",
    ],
  },
  personal_usage_service_key_unsupported: {
    tips: [
      "Send an API key issued to a person; a service key stands for a job rather than for anyone, so there is nobody to report for",
    ],
  },

  // ---- agent cache ----
  // Read by agent code inside a run, so the tips name the next call rather
  // than a page to open.
  cache_entry_not_found: {
    tips: [
      "Store the entry before you read it; a read never creates one",
      "Check the name, which is case sensitive",
      "An entry is gone once its lifetime passes; store it again with a longer one if the run needs it for longer",
    ],
    docsPath: "/agent-testing/authenticated-agents",
  },

  // ---- connected agents ----
  agent_register_only: {
    tips: [
      "A connected agent is created and updated by the SDK when the decorated function's process starts; change the code and start the process again",
      "This API can archive the agent; every other field is the SDK's to write",
    ],
    docsPath: "/agent-testing/connect-your-agent",
  },
  agent_test_refused: {
    tips: [
      "A test run sends the agent one message and waits for its answer; it needs an HTTP, code, workflow or connected agent whose configuration is complete",
      "Open the agent, fix what the message names, save it and test again",
    ],
    docsPath: "/agent-testing/connect-your-agent",
  },
  scenario_parameter_values_too_large: {
    tips: [
      "Every value a run reads counts toward the cap, a scenario's defaults as well as the values supplied for the run",
      "Keep object and list values to what the agent needs, and let setup create the rest",
    ],
    docsPath: "/agent-testing/run-parameters",
  },
  scenario_parameter_option_invalid: {
    tips: [
      "A parameter with options accepts only the values it lists; pick one of them for this run",
      "To accept another value, widen the options on the scenario, or on the decorated function of a connected agent",
    ],
    docsPath: "/agent-testing/run-parameters",
  },
  agent_environment_unresolved: {
    tips: [
      "connected:<name> runs the agent in development, or in the one other environment it is online in; when more than one is online, name it as connected:<name>@<environment>",
      "Start the process that runs the decorated function; the agent shows Online in the agents list once it connects",
      "An agent started in development with a personal key is visible only to its owner, so other keys never find it online; set LANGWATCH_AGENT_ENVIRONMENT to a shared name such as dev-shared and start it again",
    ],
    docsPath: "/agent-testing/connect-your-agent",
  },
  agent_not_found: {
    tips: [
      "List the project's agents with `langwatch agent list` and use an id from that list",
      "An archived agent is not found; a connected agent that registers again restores its row",
    ],
    docsPath: "/agent-testing/connect-your-agent",
  },
  agent_registry_entry_not_found: {
    tips: [
      "List the registry with GET /api/governance/registry/agents and use an `id` from that list",
      "Registry ids start with agentreg_; a LangWatch agent id is a different id",
    ],
    docsPath: "/governance/agent-registry",
  },
  agent_stop_already_open: {
    tips: [
      "Read the open stop with GET /api/governance/agents/{agentId}/stop",
      "Approve, deny or restore it before requesting a new stop",
    ],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_not_found: {
    tips: ["List stops with GET /api/governance/agent-stops and use an `id` from that list"],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_not_pending: {
    tips: ["Only a stop whose status is `pending_approval` takes an approval or a denial"],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_not_restorable: {
    tips: ["Restore a stop whose status is `quarantined`, `stop_failed` or `restore_failed`"],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_not_retryable: {
    tips: ["Retry a stop whose status is `quarantined`, `stop_failed` or `restore_failed`"],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_plan_changed: {
    tips: [
      "Read the plan again with GET /api/governance/agents/{agentId}/stop-plan and confirm its targets",
    ],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_plan_conflict: {
    tips: [
      "Read the plan again with GET /api/governance/agents/{agentId}/stop-plan, apply your change to it and send its `version` as `expectedVersion`",
    ],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_plan_empty: {
    tips: ["Set the agent's targets with PUT /api/governance/agents/{agentId}/stop-plan"],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_self_approval: {
    tips: ["Approve with a different API key, or have a person approve it in the Agents page"],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_target_invalid: {
    tips: [
      "A serving endpoint target names a Databricks Genie governance source of this organisation",
      "A Bedrock target names an AWS connection of this organisation",
      "A virtual key target names a virtual key of this organisation",
    ],
    docsPath: "/governance/kill-switch",
  },
  agent_stop_target_not_found: {
    tips: [
      "A Bedrock target names the alias's region, agent id and alias id as the AWS console shows them",
      "A serving endpoint target names an endpoint of the source's Databricks workspace",
    ],
    docsPath: "/governance/kill-switch",
  },
  governance_aws_connection_in_use: {
    tips: [
      "Remove the Bedrock targets that use it from every stop plan, and restore the stops that still hold it",
    ],
    docsPath: "/governance/kill-switch",
  },
  governance_aws_connection_not_found: {
    tips: [
      "Create the AWS connection on the Agents page before naming it in a stop plan or an AWS agent source",
    ],
    docsPath: "/governance/kill-switch",
  },
  agent_offline: {
    tips: [
      "Start the process that runs the decorated function; the agent shows Online in the agents list once it connects",
      "Check that the process connects with the same project and environment as the agent you are running against",
    ],
    docsPath: "/agent-testing/connect-your-agent",
  },
  agent_owner_only: {
    tips: [
      "Run it with the same key that connected the agent; a project or service key names no person, so it never reaches a personal agent, even the caller's own",
      "A development agent registered with a personal key belongs to that person; connect your own process to get your own copy",
      "To share one development agent with the team, register it with a project key or name its environment, for example dev-shared",
    ],
    docsPath: "/agent-testing/connect-your-agent",
  },
  // ---- Langy local control (ADR-129) ----
  langy_local_workspace_offline: {
    tips: [
      "Run `npx langwatch@latest langy --share-control` in the folder Langy should work in, then approve the request in the terminal",
      "A folder is shared with one conversation; a folder connected to another chat does not answer here",
    ],
  },
  langy_local_request_invalid: {
    tips: [
      "Only the person Langy asked can approve a request; ask Langy for the code change again to get your own",
      "A request is single use, so a second approval of the same one is refused",
    ],
  },
  langy_session_key_invalid: {
    tips: [
      "Send the key that approving the request printed, as a bearer token, with the project it was made for",
      "Run `npx langwatch@latest langy --share-control` again to get a new key",
    ],
  },
  langy_session_key_wrong_type: {
    tips: [
      "Run `npx langwatch@latest langy --share-control` and approve the request; the key it prints is the only one that can share a folder",
    ],
  },
  langy_session_key_unbound: {
    tips: [
      "Ask Langy for the code change again, then approve the new request to share your folder",
    ],
  },
  langy_local_request_expired: {
    tips: [
      "A request to share a folder lasts thirty minutes; ask Langy for the code change again to get a new one",
    ],
  },
  langy_local_permission_timeout: {
    tips: [
      "Answer the permission card in the LangWatch panel while Langy is working",
      "To stop the cards for a whole session, choose to skip permission checks on the card, where the model allows it",
    ],
  },
  langy_local_skip_model_not_allowed: {
    tips: [
      "Add the model to the provider's allowed models list in the model provider settings",
      "Answer each permission card instead; the folder boundary and the privilege rule hold either way",
    ],
  },
  langy_confirmation_required: {
    tips: [
      "Wait for the person to choose Yes on the confirmation card in the Langy conversation, then run the same command again",
    ],
  },
  langy_wait_expired: {
    tips: [
      "Send your answer to Langy as a message; it reads a late answer as the next thing you said",
    ],
  },
  agent_call_timeout: {
    tips: [
      "Raise the agent's timeout, up to the platform cap of 300 seconds",
      "Check the agent logs for the turn that did not finish",
    ],
  },
  agent_call_failed: {
    tips: ["Fix the error the function raised, then test again; the process logs carry the stack"],
  },
  agent_call_foreign_project: {
    tips: [
      "The instance name in the register frame is shared with another project's instance; let the SDK mint it, or give this process its own instance name",
    ],
  },
  agent_disconnected: {
    tips: [
      "The turn is never sent again once the call reached the process, since the function may have side effects; start the process again and run again",
    ],
  },
  agent_instance_lost: {
    tips: [
      "A sticky agent pins each conversation to one instance; when that instance is gone the conversation fails rather than moving to another one",
      "Set `sticky` to false if the agent keeps no local state per conversation",
    ],
  },
  agent_busy: {
    tips: [
      "Wait `meta.retryAfterMs` milliseconds and send the call again",
      "Raise `concurrency` on the decorated function, or connect more instances",
    ],
  },
  agent_parameter_invalid: {
    tips: [
      "Parameter names start with a letter or underscore and hold only letters, digits and underscores",
      "Declare at most 20 parameters and at most 50 options per parameter",
      "A secret is declared on the scenario, never on the agent",
    ],
    docsPath: "/agent-testing/run-parameters",
  },
  agent_register_refused: {
    tips: [
      "Read `meta.reason`: api_key_invalid, project_required, permission_denied, key_type_not_allowed, replica_count_unsupported, parameters_invalid or environment_invalid",
      "The key needs `scenarios:manage`; an ingestion key or a Langy session key can never connect",
    ],
    docsPath: "/agent-testing/connect-your-agent",
  },
  agent_session_unknown: {
    tips: [
      "Post a new register frame to /api/v1/agents/connect/register and use the instance token it answers with",
      "A session expires five minutes after its last poll",
    ],
    docsPath: "/agent-testing/connect-your-agent",
  },
  agent_payload_too_large: {
    tips: [
      "Read `meta.what` and `meta.limitBytes`, and `meta.sizeBytes` when the payload was measured",
      "On a self-hosted deployment raise the cap with LANGWATCH_AGENT_RELAY_MAX_PAYLOAD_MB",
    ],
  },

  // ---- agent dev tunnel ----
  agent_dev_tunnel_unreachable: {
    tips: [
      "Run `langwatch agent dev` again on the machine that started the tunnel; a new session repoints the agent automatically",
      "If you are done developing locally, restore the agent's URL in its settings",
    ],
  },

  // ---- scenario runs ----
  scenario_red_team_config_mismatch: {
    tips: [
      "Send kind red_team together with a redTeam config holding attackGoal and owaspIds",
      "For a standard scenario, leave redTeam out",
    ],
  },
  scenario_reserved_set_id: {
    tips: [
      "Send the run without a setId; it is then recorded in the project's own one-off bucket",
      "To group runs of your own, send a setId of your own choosing; any name outside the `__internal__` namespace is free",
      "A `__internal__<suiteId>__suite` address belongs to a run plan; start a run on that plan instead of writing into its address",
    ],
  },

  // ---- evaluations ----
  evaluation_not_found: {
    tips: [
      "Check the evaluation id; it may belong to a different project",
      "If the evaluation was just started, retry in a few seconds; evaluations run asynchronously",
    ],
    docsPath: "/evaluations/overview",
  },
  trace_label_invalid: {
    tips: ["Send labels of 1 to 200 characters, at most 50 to add and 50 to remove per write"],
  },
  automation_dataset_row_source_missing: {
    tips: [
      "Send `actionParams.datasetMapping` to map trace fields to the dataset columns",
      "Or send a `query` that selects rows (`SELECT TraceId, ... FROM traces`): each selected column lands in the column of the same name",
    ],
  },
  automation_label_query_required: {
    tips: [
      "Send a `query` that selects rows (`SELECT TraceId FROM evaluations WHERE ...`) with the `ADD_LABEL` action",
      "Clearing the query of a label automation is refused: delete the automation instead",
      "To take the label off on a pass, name one evaluation with `EvaluatorId = '<id>'`, or send `removeOnPass: false`",
    ],
  },
  trace_not_evaluatable: {
    tips: [
      "Check that the trace contains the inputs/outputs the evaluator expects",
      "If the trace was just ingested, retry in a few seconds; ingestion is asynchronous",
    ],
    docsPath: "/evaluations/overview",
  },
  evaluator_config_error: {
    tips: [
      "Fix the evaluator config named in the message; check the evaluator's expected settings schema",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  evaluator_execution_error: {
    tips: [
      "Retry in a few seconds; the evaluator backend failed to execute this run",
      "If it persists, check the LangWatch status page or contact support",
    ],
  },
  engine_not_realtime: {
    tips: [
      "Use an LLM judge, a decision, code or a specialised evaluator as the guardrail; Deterministic and batch evaluations read stored traces",
      "Keep this evaluation as an online evaluation, where it reads the traces you already send",
    ],
    docsPath: "/evaluations/guardrails/overview",
  },
  evaluation_response_timeout: {
    tips: [
      "Send the header `Accept: text/event-stream`: the answer then stays open with a keepalive every 25 seconds until the judge finishes",
      "To grade traces you already send to LangWatch, set the evaluator up as an online evaluation instead of calling it inline",
    ],
    docsPath: "/evaluations/online-evaluation/overview",
  },
  evaluator_input_too_large: {
    tips: [
      "Shorten the input sent to this evaluator; the payload exceeded the evaluator's size limit",
      "Map the evaluator to a specific field rather than the whole trace, so only what it scores is sent",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  evaluator_missing_field: {
    tips: [
      "Provide the missing field in the request (see meta.field)",
      "Check the evaluator's expected input schema for the fields it requires",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  evaluator_no_verdict: {
    tips: [
      "Run the evaluator on the same content and check that it answers pass, fail, a score or a category",
      "If it is an LLM judge, pick a model that supports tool calls or simplify its prompt",
    ],
    docsPath: "/evaluations/guardrails/overview",
  },
  evaluator_skipped: {
    tips: [
      "Read details in the answer for why the evaluator skipped, then send the fields it reads",
      "Check the evaluator's settings; it skips content its settings leave out",
    ],
    docsPath: "/evaluations/guardrails/overview",
  },
  evaluator_not_found: {
    tips: ["Check the evaluator type against the list of available evaluators"],
    docsPath: "/evaluations/evaluators/list",
  },
  evaluator_workflow_not_published: {
    tips: [
      "Publish the evaluator's workflow in the workflow editor, then update the evaluator to the published version",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  evaluator_workflow_changed: {
    tips: ["Reopen the evaluator to see the workflow it uses now, then choose its version again"],
    docsPath: "/evaluations/evaluators/list",
  },
  evaluator_workflow_version_not_published: {
    tips: [
      "Reopen the evaluator to see the version its workflow publishes now, then update to that version",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  monitor_evaluator_inputs_unmapped: {
    tips: [
      'meta.fields lists the evaluator inputs with no mapping; add one under mappings.mapping for each, for example { "user_question": { "source": "input" } }',
      "Or rename the evaluator's inputs to input, output or contexts and map those",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  monitor_evaluator_required: {
    tips: [
      "Create an evaluator first: langwatch evaluator create <name> --type <type>, then pass its id via evaluatorId",
      "Or pick an existing one: langwatch evaluator list",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  monitor_parameters_unused: {
    tips: [
      "Change the settings on the evaluator named in meta.evaluatorId: PUT /api/evaluators/{evaluatorId}",
      "Or send parameters as {}; the evaluator's settings are what run, and a move to another evaluator re-checks the stored parameters",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  monitor_changed: {
    tips: [
      "Read the online evaluation in meta.monitorId again, then send the change with the updatedAt it has now",
    ],
    docsPath: "/evaluations/online-evaluation/overview",
  },
  monitor_not_found: {
    tips: [
      "List what this project has: langwatch monitor list",
      "The identifier in meta.monitorId names no online evaluation here; it may have been deleted, or it may belong to another project",
    ],
    docsPath: "/evaluations/online-evaluation/overview",
  },
  monitor_check_type_unknown: {
    tips: [
      "The value in meta.checkType is not an evaluator this platform runs; pick one from langwatch evaluator list",
      "A saved draft from an older release can carry a check that has since been withdrawn",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  monitor_check_settings_invalid: {
    tips: [
      "meta.fields names each setting the evaluator rejected; correct those and send the request again",
      "Read the evaluator's own settings schema for what each field expects",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  evaluator_template_not_found: {
    tips: ["List the templates with GET /api/evaluators/templates and send one of their ids"],
    docsPath: "/evaluations/evaluators/list",
  },
  evaluator_templates_not_enabled: {
    tips: ["Proposals come with the online evaluation editor; ask LangWatch to turn it on"],
    docsPath: "/evaluations/evaluators/list",
  },
  monitor_template_needs_span: {
    tips: [
      "The template named in meta.templateId reads one span: send its name in templates[].span",
      "List the tool span names the project sent lately and pick one",
    ],
    docsPath: "/evaluations/evaluators/list",
  },
  monitor_templates_not_enabled: {
    tips: ["Templates come with the online evaluation editor; ask LangWatch to turn it on"],
    docsPath: "/evaluations/evaluators/list",
  },
  monitor_source_project_forbidden: {
    tips: [
      "Copying an online evaluation needs permission to manage evaluations in the project named by meta.sourceProjectId",
      "Ask an administrator of that project for access, then try the copy again",
    ],
    docsPath: "/platform/rbac",
  },

  // ---- default models ----
  model_not_configured: {
    // The write is almost always organization scoped: providers are org rows,
    // and the onboarding seed lands the default config at ORGANIZATION so the
    // whole organization inherits. Naming the page AND the scope is what makes
    // this recoverable without a support round trip.
    tips: [
      "Open Settings, then Default Models, and set a model for the role in meta.role",
      "Set it at the organization scope so every team and project inherits it; a project scope covers that project only",
      "Enabling a provider is not enough on its own: the role still needs a model chosen for it",
    ],
    docsPath: "/platform/model-providers",
  },

  model_shut_down: {
    tips: [
      "meta.replacement is a model to use instead, by the id a save takes; it is absent when no single model fits",
      "Only a new model is refused: a save that keeps the model an item already has goes through",
      "If your own endpoint still serves the model, set that endpoint's address on the provider or add the model as a custom model, then save again",
    ],
    docsPath: "/platform/model-providers",
  },

  model_input_unsupported: {
    tips: [
      "meta.kinds names the media the message carried (image, audio) that the model in meta.model does not read",
      "meta.mediaTypes, when present, lists audio types that cannot be sent at all; convert the clip to wav or mp3",
      "Pick a model that reads that media for the evaluator, or judge the transcript or caption text instead",
      "Retrying with the same model fails the same way",
    ],
    docsPath: "/platform/model-providers",
  },
  ai_content_filtered: {
    tips: [
      "The provider's own content filter refused the input; on Azure OpenAI the answer is 400 content_filter, often a jailbreak (Prompt Shields) match on instruction-like text",
      "Relax or adjust the content filter on the deployment the feature's model points at, or try other text",
      "Retrying the same text fails the same way",
    ],
    docsPath: "/platform/model-providers",
  },

  provider_endpoint_refused: {
    tips: [
      "The outbound policy refused the base URL, so nothing was sent to it; a policy refusal reads the same whatever the reason, and the reason is in the server log",
      "A base URL that is not a full http or https address is named as such (meta.refusal is invalid_url); correct the address",
      "On a self-hosted instance, a private, .internal or .local host is lifted by naming the exact host in ALLOWED_PROXY_HOSTS",
      "A cloud provider's own domain (amazonaws.com, compute.internal) is never lifted; point a DNS name of your own at the endpoint instead",
      "A cloud metadata endpoint is never lifted, whatever name points at it; use the address the provider serves",
    ],
    docsPath: "/self-hosting/configuration/environment-variables",
  },

  model_provider_credentials_required: {
    tips: [
      "Send the provider's credential in customKeys with the save, for example OPENAI_API_KEY for openai",
      "A provider whose endpoint needs no key can be saved with its base URL instead, for example OPENAI_BASE_URL",
      "Saving the provider with enabled false stores it without credentials; switch it on once they are added",
    ],
    docsPath: "/platform/model-providers",
  },

  model_provider_key_required_for_new_endpoint: {
    tips: [
      "Send the API key again in customKeys with the new endpoint, for example AZURE_OPENAI_API_KEY with AZURE_OPENAI_ENDPOINT",
      "For vertex_ai, send GOOGLE_APPLICATION_CREDENTIALS again with a new VERTEXAI_LOCATION or VERTEXAI_PROJECT",
      "Send each extra header with its value again; a stored header value is not carried to a new endpoint",
      "Name a stored key in clearedSecrets, or leave a header out of extraHeaders, to remove it instead",
      "Leave the endpoint as it was to keep the stored key without retyping it",
    ],
    docsPath: "/platform/model-providers",
  },

  model_provider_header_value_required: {
    tips: [
      "Send the header with its value, for example { key: 'api-key', value: '...' }",
      "To keep a stored value under a new name, send { key: 'new-name', storedKey: 'old-name' }",
    ],
    docsPath: "/platform/model-providers",
  },

  model_call_incomplete: {
    tips: [
      "usage.cost_usd in the answer is what the call was charged",
      "The status is 422 so clients do not retry it on their own; a retry is charged again",
    ],
  },

  hosted_models_disabled: {
    tips: [
      "Pick a model of your own for this evaluator, scenario or call",
      "Write to support@langwatch.ai to have LangWatch's hosted models switched on for your organization",
      "Nothing was charged; the same call is refused until then",
    ],
  },

  hosted_model_restricted: {
    tips: [
      "Call langwatch/instant-preview with yes or no, score or category questions, or use a model of your own",
      "Write to support@langwatch.ai if langwatch/instant-preview is refused too, or to have the other hosted models switched on for your organization",
      "Nothing was charged; the same call is refused until then",
    ],
  },

  credits_required: {
    tips: [
      "An organization admin or billing member buys credits in Settings, then Plan & billing",
      "Nothing was charged; send the same call again once credits are bought",
    ],
  },

  credits_exhausted: {
    tips: [
      "An organization admin or billing member buys more credits in Settings, then Plan & billing",
      "If Auto top-up is on, check it in Plan & billing: it stops at its monthly limit and turns off when the card is declined",
      "Nothing was charged; send the same call again once credits are added",
    ],
  },

  pii_checks_not_paid: {
    tips: [
      "An organization admin accepts the price in Settings, then Data privacy (/settings/data-privacy)",
      "At the monthly maximum, checks run again next month (UTC); write to support@langwatch.ai to raise it",
      "If the page says we cannot charge for it on this plan yet, write to support@langwatch.ai",
      "Nothing was charged",
    ],
  },

  models_playground_not_enabled: {
    tips: [
      "The Playground runs on LangWatch cloud once LangWatch models and prepaid credits are on for the organisation",
      "Nothing was charged; the LangWatch models API reaches the same models from code",
    ],
    docsPath: "/ai-gateway/langwatch-models",
  },

  pii_credits_required: {
    tips: [
      "An organization admin or billing member adds credits in Settings, then Plan & billing",
      "Nothing was charged; send the same call again once credits are added",
    ],
  },

  pii_financing_acceptance_required: {
    tips: [
      "An organization admin makes the change in Settings, then Data privacy, and accepts the monthly price there",
      "The PII settings were not changed and still apply",
    ],
  },

  pii_financing_not_chargeable: {
    tips: [
      "Your PII settings were not changed and still apply",
      "We will contact you to set it up, or write to support@langwatch.ai",
    ],
  },

  pii_names_payment_required: {
    tips: [
      "Rules that already hide names keep working and can still be edited",
      "With `meta.reason` `no_credits`, an organization admin adds credits or moves to a paid plan in Settings, then Plan & billing",
      "With `free_plan`, only a paid plan helps",
    ],
  },

  pii_names_price_not_accepted: {
    tips: [
      "Rules that already hide names keep working and can still be edited",
      "An organization admin accepts the price of the LangWatch PII Redaction Model in Settings, then Data privacy; an API key cannot",
      "The PII rule was not changed; send it again once the price is accepted",
    ],
  },

  pii_price_not_accepted: {
    tips: [
      "An organization admin accepts the PII Redaction 1 price in Settings, then Data privacy",
      "Nothing was charged; send the same call again once the price is accepted",
    ],
  },

  model_provider_unavailable: {
    tips: [
      "meta.reason is not_configured when the project has no row for the provider, disabled when the row is switched off",
      "Add or enable the provider in Settings, then Model Providers, or name a model from a provider that is enabled",
      "Retrying without changing the settings fails the same way",
    ],
    docsPath: "/platform/model-providers",
  },

  // ---- langy ----
  langy_conversation_not_found: {
    tips: [
      "Check the conversation id; it may be archived or belong to another project",
      "Start a new conversation to keep going",
    ],
  },
  langy_conversation_not_owned: {
    tips: [
      "Shared conversations can be viewed but only the owner can continue them; start a new conversation instead",
    ],
  },
  langy_conversation_id_unadoptable: {
    tips: [
      "Retry with a different conversation id, or omit `conversationId` to let the server generate one",
    ],
  },
  langy_conversation_visibility_mismatch: {
    tips: [
      "Private words never go into a team conversation; start a new private conversation and send them there",
    ],
  },
  langy_model_not_configured: {
    tips: ["Pick a model in the project's model settings, then retry"],
  },
  langy_skill_not_available: {
    tips: [
      "This skill is gated by a feature flag that is off for this project — use an available alternative instead of retrying",
    ],
  },
  langy_model_not_allowed: {
    tips: ["Choose one of the models configured for this project and retry"],
  },
  langy_egress_misconfigured: {
    tips: [
      "Ask a workspace admin to review the project's outbound network policy; Langy refuses to run rather than leak",
    ],
  },
  langy_insufficient_scope: {
    tips: ["Ask a workspace admin to grant Langy permissions in this project"],
  },
  langy_turn_in_progress: {
    tips: ["Wait for the current response to finish before sending another message"],
  },
  langy_ui_turn_inactive: {
    tips: [
      "UI actions only work while your own turn is running; this command must be run by the agent during a conversation, not standalone",
    ],
  },
  langy_ui_action_unknown: {
    tips: ["Run `langwatch ui actions` to list the actions the current page accepts"],
  },
  langy_ui_payload_invalid: {
    tips: [
      "Read meta.issues; each entry names the offending payload field and what was expected",
      "Run `langwatch ui actions` to see the action's payload schema",
    ],
  },
  langy_ui_no_browser: {
    tips: [
      "The user has no page open that can run this action; tell them what you wanted to do, or use the equivalent API command instead",
    ],
  },
  langy_ui_experiment_required: {
    tips: [
      "Pass --experiment <slug> so the backend knows which experiment to apply the action to; the slug is on the experiment context chip and in `langwatch experiment list`",
    ],
  },
  langy_ui_page_out_of_date: {
    tips: [
      "The open page holds an older version and cannot save. Pass --experiment <slug> so the change is applied to the saved evaluation instead, and tell the user their page needs a reload",
    ],
  },
  langy_ui_save_failed: {
    tips: [
      "The page applied the change but could not write it to the server, so the saved evaluation does not have it. Do not build the next step on it: pass --experiment <slug> to apply the change to the saved evaluation instead",
    ],
  },
  langy_ui_timeout: {
    tips: [
      "The page may have applied part of the action; read the current state (for example `langwatch workbench get-state`) before retrying",
    ],
  },
  langy_ui_handler_failed: {
    tips: [
      "Read meta.errorCode for the page's own failure reason, re-read the current state, and adjust the payload before retrying",
    ],
  },
  langy_rate_limited: {
    tips: ["Wait a few seconds before sending another message"],
  },
  langy_turn_not_stoppable: {
    tips: [
      "Read the conversation to find the turn it currently has in flight, and stop that one",
      "A turn that already finished needs no stopping; its answer is on the conversation",
    ],
  },
  langy_idempotency_mismatch: {
    tips: [
      "The same idempotency key was reused with different content; mint a fresh key for every new send",
    ],
  },
  langy_attachment_refused: {
    tips: ["Attach a PNG, JPEG, GIF or WebP image of 5 MB or less, at most four per message"],
  },
  langy_empty_message: {
    tips: ["Send a message with actual text content"],
  },
  langy_dispatch_rejected: {
    tips: [
      "The agent rejected this turn's request as invalid, it will not be retried; send a new message",
    ],
  },
  langy_agent_not_configured: {
    tips: [
      "Self-hosted: enable the Langy agent in your deployment, then reload",
      "Local development: run `haven up +langy` and reload the api",
    ],
  },
  langy_agent_unavailable: {
    tips: ["Retry in a few seconds — the agent is down, mid-deploy, or restarting"],
  },
  langy_agent_at_capacity: {
    tips: ["Too many conversations are running at once — wait a few seconds and retry"],
  },
  langy_agent_session_lost: {
    tips: [
      "The agent dropped this conversation before finishing; resend the message to pick it back up",
    ],
  },
  langy_github_not_connected: {
    tips: [
      "Install the LangWatch GitHub App (Settings → Integrations) to let the agent open pull requests",
    ],
  },
  langy_api_credential_missing: {
    tips: [
      "Send the project API key as X-Auth-Token, Authorization: Bearer <token>, or Authorization: Basic base64(projectId:token)",
    ],
    docsPath: "/api-reference/api-keys/overview",
  },
  langy_api_credential_invalid: {
    tips: [
      "The token did not resolve to a project; check it was copied whole and has not been revoked",
    ],
    docsPath: "/api-reference/api-keys/overview",
  },
  langy_api_key_unowned: {
    tips: [
      "This key has no owning user, so there is no one for the turn to act as; mint a personal API key and use that instead",
    ],
    docsPath: "/api-reference/api-keys/create-api-key",
  },
  langy_api_key_no_langy_access: {
    tips: [
      "The user who owns this key cannot use Langy in this project; ask a workspace admin to grant Langy access, then retry",
    ],
  },
  langy_api_actor_missing: {
    tips: ["The user who owns this key no longer exists; mint a new key under a current user"],
  },
  langy_api_request_invalid: {
    tips: ["Read the `issues` array in `meta` — it names the field that failed and why"],
  },
  langy_github_repo_not_accessible: {
    tips: [
      "Grant the LangWatch GitHub App access to that repository (Settings → Integrations → Configure), then retry",
    ],
  },
  langy_worker_spawn_failed: {
    tips: ["The agent failed to start for this turn; nothing was lost, retry in a moment"],
  },
  langy_worker_stopped: {
    tips: [
      "The worker died mid-reply and the server already exhausted its recovery; the message is on record, retry manually",
    ],
  },
  langy_agent_errored: {
    tips: [
      "The reply failed before it finished; when meta/reasons name a cause, fix that first, then retry",
    ],
  },
  langy_turn_timeout: {
    tips: [
      "The reply hit its time limit; what it said and ran before the limit is kept, send a follow-up to continue",
    ],
  },
  langy_turn_idle: {
    tips: [
      "The reply produced nothing for too long and was stopped; what it said and ran before that is kept, send a follow-up to continue",
    ],
  },
  langy_worker_restarting: {
    tips: ["An update interrupted this reply; resend the message"],
  },
  langy_turn_result_undelivered: {
    tips: [
      "The agent finished but its answer could not be saved while LangWatch was unreachable; resend the message",
    ],
  },

  // ---- billing ----
  seat_payment_unavailable: {
    tips: [
      "Stripe held the seat change for payment but answered no hosted invoice page; the invoice was voided",
    ],
  },
  seat_payment_waiting: {
    tips: [
      "One seat payment waits per organization: pay or let the waiting seat invoice lapse first",
    ],
  },
  seat_request_full_member: {
    tips: [
      "A seat request is for Lite Members: a full member refused an action is missing a permission instead",
    ],
  },
  seat_request_no_email: {
    tips: [
      "A seat request is filed and answered by email: the account needs an email address, or an admin changes the role directly",
    ],
  },
  seat_change_needs_support: {
    tips: [
      "The organization's active subscription is ENTERPRISE or carries limits an operator set, so no card checkout is offered",
      "Change the seats in Ops on that subscription; billing does not adopt or close such a row on its own",
    ],
  },
  seat_checkout_required: {
    tips: [
      "Open a seat checkout with subscription.createSeatCheckout; its completion links the existing row",
      "The organization's only active subscription has no Stripe subscription id, usually an Ops-added row",
    ],
  },
  subscription_ambiguous: {
    tips: [
      "Ops are alerted with the organization and both subscription ids; nothing was charged",
      "In Ops, cancel the subscription that is not the live Stripe one, then retry the seat change",
    ],
  },

  // ---- ops Cloud admin ----
  ops_subscription_already_active: {
    tips: [
      "Keep the row linked to the live Stripe subscription; seat changes refuse while two are active",
    ],
  },

  // ---- licensing ----
  license_in_use: {
    tips: [
      "Reload the license: it now shows the install, and the new license waits for its next sync",
    ],
  },
  license_signing_key_not_pem: {
    tips: [
      "Provide the whole private key, including its BEGIN and END lines (PRIVATE KEY, RSA PRIVATE KEY and EC PRIVATE KEY are all accepted)",
      "A public key cannot sign; check that this is the private half of the license signing pair",
    ],
  },
  license_signing_key_encrypted: {
    tips: [
      "Provide an unencrypted private key; a passphrase-protected key cannot be used for signing",
    ],
  },
  license_signing_failed: {
    tips: ["Check that this is the license signing key and that it was copied in full"],
  },
  instant_eval_already_finished: {
    tips: ["Read `meta.status`; the run reached that state before the cancel arrived"],
  },
  instant_eval_classifier_not_configured: {
    tips: [
      "Instant Evals are on for this project, but the installation has no judge configured for its organization",
      "Connect the installation with a license that includes Instant Evals, and keep hosted judging switched on for the organization",
    ],
    docsPath: "/self-hosting/connect",
  },
  instant_eval_classifier_unavailable: {
    tips: [
      "The query itself was accepted and ran; judging the text it projected is what failed",
      "Retry shortly; if it persists, the judgements can be made later by running the same statement as a job",
    ],
  },
  instant_eval_decision_model_key_invalid: {
    tips: [
      "Every row of the run was refused for the key of the project's own Instant Evals model",
      "Check the key, and that the provider row is switched on, in Settings > Model Providers",
    ],
  },
  instant_eval_decision_model_not_found: {
    tips: [
      "Every row of the run was answered that the project's own Instant Evals model or deployment does not exist",
      "Check the model or deployment name in Settings > Model Providers",
    ],
  },
  instant_eval_estimate_unavailable: {
    tips: [
      "The statement was accepted; working out how many rows it matches is what failed",
      "Retry shortly, or start the run without an estimate and read its total once it is planned",
    ],
  },
  instant_eval_free_budget_exhausted: {
    tips: [
      "Read `meta.spentUsd` against `meta.budgetUsd`; the organization has spent its free Instant Evals allowance across every project",
      "Upgrade the organization to a paid plan under Settings, Plan & billing; judged queries and runs are then billed per input token",
    ],
  },
  instant_eval_gateway_budget_exceeded: {
    tips: [
      "Read `meta.scope` and `meta.budgetId`; that gateway budget is set to block, and Instant Evals count against it like gateway traffic",
      "Compare `meta.spentUsd` with `meta.limitUsd`, then raise or remove the budget under AI Gateway, Budgets, or wait for its `meta.window` to reset",
    ],
    docsPath: "/features/instant-evals/limits-and-cost",
  },
  instant_eval_not_enabled: {
    tips: [
      "Instant Evals are off for this organization; a self-serve organization on the hosted service is switched on by an organization admin from the search bar, and any other organization or install asks LangWatch to",
    ],
    docsPath: "/features/instant-evals/limits-and-cost",
  },
  instant_eval_opt_in_not_offered: {
    tips: [
      "Read `meta.deployment`; an enterprise organization is switched on by LangWatch rather than from the search bar, and a self-hosted install gets Instant Evals from a license that names them, or from its operator's RELEASE_INSTANT_EVALS flag when it judges with its own JEV_API_KEY",
      "When `meta.deployment` is `hosted_off`, LangWatch's hosted model is off for the organization; set an own decision model as the INSTANT_EVALS default model instead",
      "Contact support@langwatch.ai to switch them on, or to add them to the license",
    ],
    docsPath: "/features/instant-evals/limits-and-cost",
  },
  instant_eval_not_found: {
    tips: [
      "Read `meta.runId`; no run of the authenticated project carries that id",
      "List the project's runs to find the id you meant",
    ],
  },
  instant_eval_query_budget_exceeded: {
    tips: [
      "Read `meta.estimatedTokens` against `meta.budget`; that is the text the whole query would send to be judged, summed across its rows",
      "Lower the query's LIMIT, or extract less text per row by passing a smaller token budget to the extraction function inside the eval call",
      "To judge the whole selection rather than a sample, run the same statement as a job instead of on this endpoint",
    ],
  },
  instant_eval_query_invalid: {
    tips: [
      "Read `meta.parameters`; those names are set by whichever surface shows a chart, and a job has no surface to fill them",
      "Write the period into the statement's own WHERE clause instead of declaring the dashboard parameters",
    ],
  },
  instant_eval_query_missing_columns: {
    tips: [
      "Read `meta.missing`; a run needs TraceId so every judgement can be tied back to its trace",
      "Project at least one eval function, such as `eval(llm_readable_thread(ConversationId, 8000), '…') AS annoyed`",
      "ThreadId, SpanId and OccurredAt are optional and are carried onto the judgements when the statement projects them",
    ],
  },
  instant_eval_questions_too_long: {
    tips: [
      "Read `meta.questionTokens` against `meta.stateTokens`; the questions alone fill the judge's state, so no text could be sent beside them",
      "Shorten the question texts, or split them across several eval calls run as separate queries",
    ],
  },
  instant_eval_row_cap_exceeded: {
    tips: [
      "Read `meta.cap` against `meta.maxCap`; the first is what this plan judges in one run and the second is the ceiling any plan offers",
      "Lower the requested limit, or split the selection across more than one run with a keyset predicate on (TraceId, SpanId) where the statement projects SpanId, and on TraceId alone where it does not",
    ],
  },
  instant_eval_spend_not_recorded: {
    tips: [
      "The judgement was made but its charge could not be recorded, so no verdict was returned",
      "Retry shortly; a queued online evaluation retries on its own under the same charge, so it is billed once",
    ],
  },
  lwql_app_function_key_cap: {
    tips: [
      "Read `meta.cap` and `meta.distinct`; the query needs more distinct keys than one run may read",
      "Lower the query's LIMIT, or group more coarsely so fewer conversations, traces or spans are projected",
      "To read them all, page with a keyset predicate on the dataset's time column and trace id and run the query once per page",
      "`meta.keyKind` says which cap it was, and `meta.functions` which calls count against it; the schema endpoint publishes every cap",
    ],
  },
  lwql_app_function_read_budget: {
    tips: [
      "Read `meta.budgetBytes` and `meta.readBytes`; the traces the query names weigh more than one run may read",
      "Lower the query's LIMIT so each run names fewer traces, and page with a keyset predicate on the dataset's time column and trace id",
      "The budget counts the traces' stored content, so a query over long conversations needs smaller pages than one over short ones",
    ],
  },
  lwql_app_function_hydration_failed: {
    tips: [
      "The query itself was accepted and ran; loading the conversation or trace content it projected is what failed",
      "This is a platform-side failure, not a query to rewrite; retry shortly, and contact support if it persists",
    ],
  },
  lwql_app_function_unavailable: {
    tips: [
      "The app functions are not provisioned on this deployment, so retrying the same query will not help",
      "They are created at deploy time; a redeploy converges them, and the query works unchanged afterwards",
    ],
  },
  upgrade_diagnostics_license_required: {
    tips: [
      "Paste or activate a LangWatch licence in Settings, then send the diagnostics again",
      "Without a licence, download the diagnostics from the step page and email them to support@langwatch.ai",
    ],
    docsPath: "/self-hosting/data-and-telemetry",
  },
  upgrade_diagnostics_rate_limited: {
    tips: [
      "The allowance resets within a day; the step's diagnostics stay on the step page meanwhile",
      "Download the diagnostics from the step page and email them to support@langwatch.ai if it cannot wait",
    ],
    docsPath: "/self-hosting/data-and-telemetry",
  },
  upgrade_diagnostics_not_found: {
    tips: [
      "The report expired or was never stored; ask the install to send the step's diagnostics again",
    ],
  },
  staff_copy_source_invalid: {
    tips: ["Request the source access again and pass its ops token"],
  },
  staff_copy_scope_missing: {
    tips: [
      "Request copy:source on the source and copy:target on the target, each naming the other organization",
    ],
  },
  staff_copy_same_organization: {
    tips: ["Copy into a different organization"],
  },
  staff_copy_approvals_mismatch: {
    tips: ["Request both approvals from the same agent and approve them as the same operator"],
  },
  staff_copy_direction_mismatch: {
    tips: ["Request both approvals again with langwatch ops copy, which names both organizations"],
  },
  staff_copy_window_closed: {
    tips: ["Request both approvals again, so both are live together"],
  },
  staff_access_unavailable: {
    tips: ["Staff access is off on this deployment; ask a platform operator"],
  },
  staff_access_revoked: {
    tips: ["Ask an operator to approve a new request"],
  },
  staff_access_expired: {
    tips: ["Ask an operator to approve a new request"],
  },
  staff_access_ip_mismatch: {
    tips: ["Use the key from the machine that redeemed it, or request access again"],
  },
  staff_access_operator_lost: {
    tips: ["Ask a current operator to approve a new request"],
  },
  staff_spend_not_approved: {
    tips: ["Request support access again and ask the operator to allow runs"],
  },
  staff_content_not_approved: {
    tips: ["Request access again with the org:content scope"],
  },
  staff_function_unknown: {
    tips: ["Run langwatch ops functions to list every function"],
  },
  staff_function_not_approved: {
    tips: ["Request access again naming this function with --function"],
  },
  staff_function_scope_mismatch: {
    tips: ["Ask ops:read for lookup and platform functions, an org scope for org functions"],
  },
  staff_function_bad_input: {
    tips: ["Check the input against the schema langwatch ops functions prints"],
  },
  staff_function_bad_cursor: {
    tips: ["Start again without a cursor"],
  },
  staff_function_not_found: {
    tips: ["Check the id against the organization's projects"],
  },
  staff_observability_busy: {
    tips: [
      "Wait for a read of yours that still runs, or a few seconds, then call the function again",
    ],
  },
  staff_observability_not_configured: {
    tips: [
      "For counters, set PROMETHEUS_QUERY_ENDPOINT on the api",
      "For logs, deploy the log reader and set LOG_READER_ENDPOINT and LOG_READER_TOKEN_FILE",
    ],
  },
  staff_observability_store_unavailable: {
    tips: ["Ask for a shorter window or a longer step, or try again in a moment"],
  },
  staff_trace_busy: {
    tips: ["Wait for the running query to answer, then call the function again"],
  },
  staff_trace_too_large: {
    tips: [
      'Search inside the trace with a narrower query, such as { trace:id = "..." && status = error }',
    ],
  },
  staff_trace_query_refused: {
    tips: ["Change the part of the query the error names and call the function again"],
  },
  staff_traces_not_configured: {
    tips: ["Set TEMPO_QUERY_ENDPOINT on the api to the trace store's query address"],
  },
  staff_trace_store_unavailable: {
    tips: ["Ask for a shorter window or fewer spans, or try again in a moment"],
  },
  staff_write_not_allowed: {
    tips: ["Ask a member of the organization to make this change"],
  },
  staff_webhook_not_allowed: {
    tips: [
      "Use an email or Slack destination, or ask a member of the organization to add the webhook",
    ],
  },
  staff_access_audit_unavailable: {
    tips: ["Try again in a moment"],
  },
  already_redeemed: {
    tips: ["Request access again from the agent"],
  },
  staff_access_not_configured: {
    tips: ["Set the public base URL (BASE_HOST) on this deployment"],
  },
  staff_access_already_ended: {
    tips: ["Refresh the page to see the session's current state"],
  },
  staff_access_confirmation_mismatch: {
    tips: ['Type "revoke all" exactly'],
  },
  invalid_code_verifier: {
    tips: ["Redeem from the same agent run that made the request"],
  },
  organization_ambiguous: {
    tips: ["Request access again naming the organization by its id"],
  },
  organization_name_mismatch: {
    tips: ["Type the organization name exactly as the page shows it"],
  },
  passkey_required: {
    tips: ["Add a passkey in your account settings, then try again"],
  },
  staff_access_rate_limited: {
    tips: ["Wait an hour, or approve one of the pending requests"],
  },
  request_not_pending: {
    tips: ["Ask the agent to request access again if it still needs it"],
  },
  request_expired: {
    tips: ["Ask the agent to request access again"],
  },
  request_not_approved: {
    tips: ["Wait for an operator to approve it, or request again"],
  },
  account_not_suspended: {
    tips: ["Check the account in Ops: suspensions"],
  },
  account_suspension_decision_changed: {
    tips: [
      "Reload Ops: suspensions, check the account and sign again",
      "An agent asks again with a new request for its operator to approve",
    ],
  },
  account_suspension_decision_expired: {
    tips: ["Start the suspension again and sign with your passkey"],
  },
  account_suspension_lift_unfinished: {
    tips: ["Lift the account again on Ops: suspensions, then suspend it"],
  },
  account_suspension_operator_refused: {
    tips: ["Remove the operator grant on Ops: operators first"],
  },
  account_suspension_self_refused: {
    tips: ["Ask another platform operator"],
  },
  account_suspension_user_not_found: {
    tips: ["Copy the user id from Ops: users"],
  },
  account_under_review: {
    tips: [
      "Models, API keys, provider credentials and outbound URLs unlock once the account is accepted",
      "Wait for the review to finish, then try again; reading and setting up keep working meanwhile",
    ],
  },
  banned_email_domain_invalid: {
    tips: ["Enter only the domain, such as spam-domain.example"],
  },
  banned_email_domain_mail_provider: {
    tips: [
      "Consumer mail providers such as gmail.com cannot be banned; ban the throwaway domain instead",
    ],
  },
  banned_email_domain_bare_suffix: {
    tips: [
      "Enter a registrable domain below the suffix, such as spam-domain.example or spam.co.uk",
    ],
  },
  banned_email_domain_duplicate: {
    tips: ["The domain and its subdomains are already refused at sign-up"],
  },
  banned_email_domain_not_found: {
    tips: ["Reload Ops: banned email domains to see the current list"],
  },
  staff_ban_domain_mismatch: {
    tips: ["Request a new approval naming these domains"],
  },
  staff_feature_flag_mismatch: {
    tips: ["Request a new approval naming this flag, value and these organizations"],
  },
  staff_feature_flag_organization_unknown: {
    tips: [
      "Check the organization ids with the orgs.find ops function",
      "Request a new approval without the unknown organizations; a signed rule cannot change",
    ],
  },
  staff_feature_flag_rules_full: {
    tips: [
      "Clean up the flag's rules on Ops: feature flags, then request a new approval",
      "Or request a new approval naming fewer organizations; a signed rule cannot change",
    ],
  },
  staff_feature_flag_unknown: {
    tips: ["Check the flag key against Ops: feature flags"],
  },
  staff_plus_domain_mismatch: {
    tips: ["Request a new approval naming this change and these domains"],
  },
  plus_address_domain_invalid: {
    tips: ["Enter only the domain, such as your-domain.example"],
  },
  plus_address_domain_mail_provider: {
    tips: ["Consumer mail providers such as gmail.com cannot be listed"],
  },
  plus_address_domain_bare_suffix: {
    tips: ["Enter a registrable domain below the suffix, such as your-domain.example"],
  },
  plus_address_domain_duplicate: {
    tips: ["The domain and its subdomains are already listed"],
  },
  plus_address_domain_not_found: {
    tips: ["Reload Ops: banned email domains to see the current list"],
  },
  plus_address_domain_decision_used: {
    tips: ["Make the change again and sign it with your passkey"],
  },
  plus_address_domain_decision_expired: {
    tips: ["Make the change again and sign it within five minutes"],
  },
  auth_sign_up_inbox_taken: {
    tips: ["Sign in with the address you first used, or use another inbox"],
  },
  staff_lease_account_domain_in_use: {
    tips: ["Suspend this account from Ops: suspensions, after a person checks it"],
  },
  staff_lease_account_not_recent: {
    tips: ["Suspend this account from Ops: suspensions, after a person checks it"],
  },
  staff_lease_account_paying: {
    tips: ["Suspend this account from Ops: suspensions, after a person checks it"],
  },
  staff_lease_account_shared: {
    tips: ["Suspend this account from Ops: suspensions, after a person checks it"],
  },
  staff_lease_account_suspended_before: {
    tips: ["Suspend this account from Ops: suspensions, after a person checks it"],
  },
  staff_lease_batch_too_large: {
    tips: ["Split the call into calls of at most 10"],
  },
  staff_lease_cap_reached: {
    tips: ["Wait for the hour to pass, or ask a person to act in Ops"],
  },
  staff_lease_domain_established: {
    tips: ["Ban this domain from Ops: banned email domains, after a person checks it"],
  },
  staff_lease_domain_in_use: {
    tips: ["Ban this domain from Ops: banned email domains, after a person checks it"],
  },
  staff_lease_target_failed: {
    tips: [
      "Check whether the account is suspended or the domain banned before naming it again",
      "The other targets in the call were answered",
    ],
  },
  staff_suspend_subject_mismatch: {
    tips: ["Request a new approval naming this account"],
  },
  staff_suspend_subject_without_email: {
    tips: ["Suspend this account from Ops: suspensions, where no email is asked for"],
  },
  user_suspended: {
    tips: ["Lift the suspension on Ops: suspensions"],
  },
  account_email_mismatch: {
    tips: ["Type every email shown on the approval page, one per line"],
  },
  // ---- automation queries ----
  trigger_query_invalid: {
    tips: [
      "Read meta.issue for the parser's code and fix the statement where the message points",
      "Run the statement in the LangWatchQL playground first; a trigger saves what runs there",
    ],
  },
  trigger_query_unavailable: {
    tips: ["Send the condition as filterQuery or filters instead"],
  },
  trigger_query_unsupported: {
    tips: [
      "Read meta.reason: view, shape and limit name the rule the statement breaks",
      "window: a value statement binds {dashboard_context_period_start:DateTime64(3)} and {dashboard_context_period_end:DateTime64(3)}",
      "group: every GROUP BY expression is also selected, by its alias or its text",
      "trace_id: a condition only ClickHouse can check is matched by TraceId, so select TraceId",
    ],
  },
  trigger_microbatch_limit: {
    tips: [
      "Delete an automation whose query only ClickHouse can check, or rewrite one so the trace filter can say every condition",
    ],
  },
  trigger_value_alert_limit: {
    tips: ["Read meta.limit; delete or pause-and-delete an existing value alert to make room"],
  },
  trigger_value_alert_action_unsupported: {
    tips: ["Use SEND_EMAIL, SEND_SLACK_MESSAGE or SEND_WEBHOOK for a query that selects AS value"],
  },
  trigger_value_alert_rule_invalid: {
    tips: [
      "Read meta.reason: missing means send valueAlert { operator, threshold, timePeriod }",
      "not_a_value_query means drop valueAlert or select a value AS value",
      "batch_without_evaluation means send monitorId naming the online evaluation, with no graph",
    ],
  },
  trigger_query_changed: {
    tips: ["Read the automation again, check its query, then switch it on"],
  },
  trigger_query_conflict: {
    tips: ["Drop the field named in meta.conflictsWith, or drop query and keep the old condition"],
  },
  trigger_monitor_not_found: {
    tips: ["List the project's online evaluations and send one of their ids as monitorId"],
  },
  trigger_monitor_mismatch: {
    tips: [
      "Write the query FROM evaluations with EvaluatorId = '<monitorId>', or leave monitorId out",
    ],
  },
} as const satisfies Record<string, RemediationEntry>;

export type RemediationCode = keyof typeof registry;

/** All registered codes; used by the registry test to catch typos. */
export const REMEDIATION_CODES = Object.keys(registry) as RemediationCode[];

/** Every docsPath in the registry; consumed by the docs-existence CI test. */
export const REMEDIATION_DOC_PATHS: readonly string[] = Object.values(
  registry as Record<string, RemediationEntry>,
)
  .map((entry) => entry.docsPath)
  .filter((p): p is string => p !== undefined);

/**
 * The remediation fields for a handled-error code, ready to spread into a HandledError
 * constructor's options: `{ tips, docsUrl }`, omitting either when the registry has none.
 * `retryable` picks `tipsWhenRetryable` where the code registers them.
 */
export function remediation(
  code: RemediationCode,
  { retryable = false }: { retryable?: boolean } = {},
): {
  tips?: readonly string[];
  docsUrl?: string;
} {
  const entry = registry[code] as RemediationEntry;
  const tips = (retryable ? entry.tipsWhenRetryable : undefined) ?? entry.tips;
  return {
    ...(tips ? { tips } : {}),
    ...(entry.docsPath ? { docsUrl: docsUrl(entry.docsPath) } : {}),
  };
}

/**
 * The tips for a code that is only known at runtime. One error can carry another's code: the
 * UI-action channel wraps whatever the page reported, and its own advice is "read
 * meta.errorCode for the page's own reason".
 */
export function remediationFor(code: string | undefined): {
  tips?: readonly string[];
  docsUrl?: string;
} {
  if (!code || !(code in registry)) return {};
  return remediation(code as RemediationCode);
}
