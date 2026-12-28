# ADR-200: LangWatchQL answers only where the data and the isolation are

**Status:** Accepted (2026-11-10)
**Spec:** `specs/lwql/isolation.feature`
**Builds on:** ADR-084 (tenant isolation lives in ClickHouse), ADR-159 (the app owns the access model), ADR-198 (access tiers and token logins)

## Context

LangWatchQL isolates tenants inside ClickHouse: one restricted user (`langwatch_lwql`), row policies that compare `TenantId` with a per-query capability (`sha256(Project.lwqlKey)`) looked up in `lwql_api_key_tenant_map`, and PostgreSQL views read through the `lwql_postgres` named collection, whose PostgreSQL role reads every tenant's approved rows. That model is proven against the shared server (`tenant-isolation.integration.test.ts`, `postgres-engine-isolation.integration.test.ts`).

An inventory of every path by which data or a credential could cross a tenant or an instance (2026-11-10) found no cross-tenant read through the API today, and these gaps:

1. **Placement.** An organisation whose data lives on its own ClickHouse (a private instance or a customer's server) is queried on the shared server. Nothing refuses it, so it gets empty or stale answers.
2. **Key map placement.** A new project's key-map row, which carries its capability, is written through the tenant's routed client, which can be a server the customer controls.
3. **Capability in the URL.** The executor sends the capability as an HTTP query parameter, so a proxy log or a trace-level server log holds it.
4. **Users without a row policy read every tenant.** ClickHouse lets a user with no policy on a table read all of it (confirmed on 26.8). Any access-file tier or operator user granted the source or LangWatchQL database therefore reads every tenant, PostgreSQL engine tables included; a write tier can also insert a key-map row binding a new hash to another tenant.
5. **Reserved identity.** An access file may define a user named `langwatch_lwql`, adding a login and a tier to the restricted identity.

Where the capability travels was probed on 25.10 and 26.8 (2026-11-10):

- **URL setting (before this ADR):** in the server log file (the trace `Request URI` line), `system.text_log` and `system.query_log.Settings`, and in any proxy log.
- **Literal `SETTINGS` clause in the body:** in the server log file and `system.text_log` (the debug `executeQuery` line), `system.query_log.query` and `system.query_log.Settings`.
- **`{param}` in the clause:** a syntax error on 25.10; on 26.8 the value is substituted before logging. A setting sent as a multipart form field is ignored.
- **Server `query_masking_rules`:** remove a matching value from the log file, `text_log` and `query_log.query`, never from `query_log.Settings`.
- **`log_query_settings = 0` on the user's profile:** keeps `query_log.Settings` empty for that user. A trailing clause also reaches every branch of a `UNION ALL`, CTEs and joins.

Confirmed safe on 26.8: a named collection's keys cannot be overridden without `SHOW NAMED COLLECTIONS SECRETS`, which no LangWatchQL-facing user holds; the query condition cache does not carry one tenant's filter result into another's query.

Re-run on 26.8.34.13, the version the LangWatchQL server image builds on (2026-11-10):

- **The query condition cache** keeps tenants apart (tenant A reads 0, tenant B reads 2, tenant A again 0). Its `Debug` line from the key-map table's `SelectExecutor` logger still holds the capability: `Query condition cache has dropped 0/2 granules for PREWHERE condition has(_CAST(['<capability>']...), __table1.KeyHash)`. That is the only log line a `name = '...'` rule misses; the image's sha256 hex rule (#9458) hides it, and the integration test runs with the image's rules.
- **A named collection's keys** cannot be redirected by a user granted only `NAMED COLLECTION`.

25.10 differed on both (the cache crossed tenants, the override was allowed); LangWatchQL targets 26.8 only, so the isolation suites pin it.

## Decision

**One gate, fail closed.** Every LangWatchQL request, on every distribution, passes one placement gate before any SQL runs. It answers only when the organisation's data and the provisioned access model are on the same server. Otherwise it refuses by name:

- `lwql_not_enabled`: LangWatchQL is off for this deployment or organisation (existing code).
- `lwql_not_provisioned`: the organisation's data is on a server LangWatchQL is not provisioned on (a routed organisation, or a self-hosted install whose ClickHouse has no access model yet).
- `lwql_unavailable`: the gate cannot decide (route lookup fails, provisioning state unknown). Never a fallback to the shared server.

The gate reads three things:

- **Placement.** The stores' router gives its whole decision: whether the organisation is recorded as private, and the server it resolves to. An organisation recorded private whose route is missing is refused `lwql_unavailable`, never sent to the shared server. Otherwise the gate compares the resolved server's origin with the LangWatchQL target's own, not with "shared", so an `LWQL_CLICKHOUSE_URL` override is judged by where it points. An organisation the router sends to a private route is judged on its own server, as its derived reader, even when that route shares the target's origin; its answer is kept per organisation and origin.
- **Provisioning.** Config decides where it can: with no LangWatchQL server configured, the answer is `lwql_not_provisioned` without I/O. Otherwise the gate probes the server and keeps the answer, yes or no, in the module's Redis for 5 minutes, keyed by the target's origin so a changed target is probed afresh. A Redis failure refuses `lwql_unavailable`.
- **One organisation per private database.** Sharing one is unsupported. Only a within-run claim is checked.
- **Refusal codes.** `lwql_not_provisioned` is a 403; `lwql_unavailable` is a 503.

A self-hosted install queries its own ClickHouse only once LangWatchQL is enabled and provisioned there. A routed organisation is admitted only where its own server is provisioned, probed as the organisation's derived reader (never an admin; it reaches that server as the next paragraph says, and the upgrade signs in as the route URL's admin, which it never alters; the key pepper and the organisation id derive its name and password, so no shared login reaches a customer's server): the reader must log in, be granted `traces`, carry the tenant setting, and see no row with the empty capability. That answer is kept apart from the shared server's, under the private origin. A routed organisation with no usable route or a server that fails the probe stays refused.

**A private server follows the shared run's access-model mode** (amended 2026-11-26). In rendered mode, the default, the reader, its profile, grants and row policies reach a private server as a users.d file that `lwql-render-access-config` writes offline for one organisation (`LWQL_RENDER_PRIVATE_ORGANIZATION_ID`), deriving it from the key pepper the upgrade reads through the same secrets chain, as the shared server's do (ADR-159). The upgrade then creates only the database, the app functions where every replica gets them, the views and the engine tables on the server's own `lwql_postgres`, so an admin without access management can provision it. Those are plain `CREATE` statements, never `ON CLUSTER`: on a server of more than one host they reach every replica only when the source database uses the Replicated engine, so a multi-host server whose database is not Replicated is warned about and left unconverged. A server still holding the reader in a SQL access store, from an earlier sql-mode upgrade, is too, since rendered mode never updates that user; the operator drops it. In sql mode the upgrade creates the access entities by statement, behind the cluster guard. Until the server loads the file, the probe cannot log in as the reader and the organisation stays refused `lwql_not_provisioned`.

**A private instance has its own reader password** (amended 2026-11-27). Deriving the reader's password from the key pepper puts a value computed from a platform secret on a server the platform may not run. So each private organisation can carry its own random password, `LWQL_PRIVATE_READER_PASSWORD__<label>__<organizationId>`, named and split as its `CLICKHOUSE_URL__` route is. The api, the worker and the upgrade sign in and provision with it; its server only ever receives its sha256. The render takes that hash alone (`LWQL_RENDER_PRIVATE_READER_PASSWORD_SHA256`, 64 lower-case hex) and then needs no pepper, so a customer-run ClickHouse is rendered from the fingerprint and never sees the password or anything derived from a platform secret. A given hash wins over the organisation's own password, which wins over the pepper. Without either, the reader falls back to the key pepper's HMAC as before, with a warning naming the organisation. A blank variable, one shorter than 32 characters, a value two organisations share, or two variables naming one organisation, refuses each organisation concerned everywhere rather than falling back; a variable whose organisation id is empty or starts with `_` is ignored. The tasks read the family through the secrets chain, as the api does, so a password in the workspace `.env` reaches the upgrade and the render too. The login name stays derived from the organisation id.

**The shared capability never reaches a customer's server.** On a server the platform runs, key-map rows are written only through the LangWatchQL admin target, never a tenant's routed client; such a server holds none and reads the hashes from Postgres through its own scoped login. A customer-run server holds a pushed key map of organisation-bound hashes, below. The per-query capability setting still reaches that server in each request body, masked in its logs. The executor carries the capability in the request body, never in the URL, as three parts that only together keep it out of every log:

- The executor appends the statement's only `SETTINGS` clause, after checking the value is lowercase hex. The validator still refuses a caller's `SETTINGS`.
- The server masks that setting's value. The image renders three `query_masking_rules` rules per name in `CLICKHOUSE_MASKED_SETTINGS` (default `custom_api_key_hash`): the statement, URL and encoded-URL forms. It adds one rule hiding every 64-character sha256 hex value, which covers the capability wherever ClickHouse logs it folded, such as the query condition cache's debug line. The self-hosting docs give operators of an external ClickHouse the same rules.
- The restricted profile pins `log_query_settings = 0 CONST`, so `system.query_log.Settings`, which masking does not reach, never holds it.

**A customer-run server holds a pushed key map** (amended 2026-12-02). A server the platform does not run cannot read LangWatch's PostgreSQL: the private link is one-way, and LangWatch is always its client. Such an organisation is marked `LWQL_PRIVATE_KEY_MAP__<label>__<organizationId>=pushed`, named and split as its `CLICKHOUSE_URL__` route is. Unset or `postgres` keeps the PostgreSQL-engine key map. Any other value, a blank one, or two variables naming one organisation, refuses that organisation everywhere; a variable whose organisation id is empty or starts with `_`, or that names an organisation with no route, is ignored with a warning. On a pushed server `lwql_project_keys` is a local table under the same name, `ReplicatedMergeTree` where the database is Replicated and `MergeTree` otherwise, since a plain `MergeTree` in a Replicated database is not replicated; the rendered users.d file and its row policies are unchanged, and the upgrade neither proves `lwql_postgres` nor creates PostgreSQL-engine tables or the views over them.

**The key map is pushed, never pruned.** The analytics worker writes it as the route URL's admin, never through a tenant's routed client and never as the reader. Each write inserts the rows the organisation's live projects lack, in one block under a fresh deduplication token, and deletes nothing. A project created, archived or revived asks for a write, and the reconvergence schedule asks for one every 5 minutes. Writes for one organisation may overlap; a duplicate row is harmless. A row naming another organisation's project is never deleted. The organisation being written is refused until an operator clears it, and the other is refused only where the router places it on the same server and database; otherwise it is logged.

**A pushed row holds a project id and an organisation-bound hash.** `TenantId` is the project id; `KeyHash` is `sha256("lwql:org:v1:" + organizationId + ":" + lwqlKey)` in lower-case hex, and the executor sends that set, never the shared server's capability, to that server. `Project.lwqlKey`, API keys and the reader's password never leave LangWatch. A pushed row, a backup holding it, or a captured query unlocks nothing on the shared server or on another organisation's.

**A pushed server answers only when its key map covers the run.** The executor adds one check, where it adds the capability, to every run placed on a pushed server. The check is a one-row subquery joined to the run, so it is evaluated even when the run reads no row: on the server that answers, the reader must see exactly one key-map row for each project the run names, each bound to one of those projects, or the run is refused `lwql_unavailable`. A missing, partial, lagging or altered key map is a named refusal, never an empty answer; on a pushed server this replaces the ruling that a project with no row reads zero rows. The check detects faults on a server the platform does not run; it is not an isolation boundary, since that server's own admin reads every row on it, as the boundary paragraph says. Shared and PostgreSQL-engine runs carry no check.

**A managed server gets the same isolation by other means** (amended 2026-12-24). A managed service takes no `users.d`, no `custom_settings_prefixes` and no `query_masking_rules`, and refuses `system.user_directories` and `system.zookeeper`. The operator declares one with `CLICKHOUSE_SERVER_KIND__<label>__<organizationId>=managed`, beside its route; no variable means self-run, and nothing changes there. The kind is read per server, since one process talks to both kinds:

- The access model is written in sql mode, whatever the shared run's mode is.
- The capability setting is `SQL_api_key_hash`. ClickHouse accepts the `SQL_` prefix without configuration. The row policies and the executor take the name from one function.
- The cluster guard cannot read where users are stored, so it creates a throwaway user that no host may sign in as, sees it on every replica, and drops it. A server that shows fewer refuses provisioning. The app functions are proven the same way, and left out if they do not reach every replica.
- The reader's `max_threads` is lowered to the plan's cap, which refuses a profile naming more.
- A managed service may let a user with no grant read `system.query_log`, where a statement keeps its capability because no masking rule runs. The reader has a policy that shows it no row of each system table holding statements. The server's own admin still reads them, as on any server the platform does not run.

**A managed server reads LangWatch's PostgreSQL as a login of its own** (amended 2026-12-27). A managed service mounts no file with the `lwql_postgres` collection, so in mode `postgres` the upgrade writes it:

- **The login.** `LWQL_PRIVATE_POSTGRES_URL__<label>__<id>` holds `postgresql://user:password@host:port/database`, where `<id>` is an organization or a placement. Only the upgrade and the tasks get it, never the app or the workers. A URL with a missing part or with parameters, or two variables for one server, is refused by the variable's name.
- **The order.** The upgrade first tries the login on every replica, reading the scoped project keys, and writes nothing if that fails. It then writes the named collection `lwql_postgres_<database>`, reads through it until every replica answers, and only then writes the engine tables. Without a variable it keeps the collection that the server holds, and refuses where there is none.
- **Who may use it.** The administrator alone. The reader and the app's user have no right on the collection and cannot read its values.
- **Its rows.** The login reads the row-scoped copies of ADR-159. A row is visible to a direct member of `lwql_org_<md5(organization id)>`, or of `lwql_placement_<md5(placement id)>` where `Organization.privateClickHouseLabel` names that placement. One role therefore covers a placement: an organization that joins or leaves it needs no new grant, and the next query follows the label.
- **Its connections.** Every statement reads the project keys from PostgreSQL. The login has a `CONNECTION LIMIT`, 30 for a placement and 15 for one organization, so a busy server cannot take the app's connections. A statement refused for that limit is sent again, at most 8 times and within 6 seconds, and then refused `lwql_busy` (decision 7 of `modules/analytics/adrs/008-lwql-heavy-reads-and-engine-pools.md`).

**A mode switch is refused, never answered empty, on a release that reads the mode.** The gate keeps its answer per mode. A PostgreSQL-engine server's probe also proves that the reader sees one project's key row, so a customer-run server switched back from pushed is refused `lwql_not_provisioned`. A release that predates the mode cannot honour it. On a managed server the upgrade replaces the key map in both directions; after a change back to `pushed` the collection stays, with nothing that reads it, until the administrator drops it. The mode is set to `pushed` only once every process runs a release that reads it. Before an older release is deployed, the mode is unset and the organisation's reader password variable is removed, so the older release cannot sign in and refuses rather than answering empty.

**Revocation.** Which projects a caller reads is decided from PostgreSQL on every request, so a revoked key, grant or project stops on the next request whatever a key map holds. A pushed server keeps the rows of archived projects; no request carries their hashes, so removing them would be housekeeping, not revocation.

**PostgreSQL-resident datasets are refused by name on a pushed server.** The validator refuses a statement naming one with `lwql_dataset_not_on_server` before any SQL runs.

**The audit trail names the project, not the hash.** The same clause sets `log_comment = 'lwql:project=<id>[,<id>]'` from validated project ids (`lwql:project=` for a run scoped to no project), and the profile lets the restricted user change only that and the capability. `query_log.log_comment` therefore names each run's projects while no column holds the hash or the key. The validator refuses a caller's own `SETTINGS`, and on 26.8 a subquery's `log_comment` does not replace the executor's.

**The restricted identity opts in to what it uses.** Its profile pins `use_query_cache = 0`, `use_query_condition_cache = 0` and `allow_introspection_functions = 0` CONST beside its limits, so no server default turns a cache or introspection on for it. Its grants are exactly the LangWatchQL tables; a test fails on any grant added, and on dictGet, remote(), url(), file() or s3() answering. Deleting a key-map row stops its key on the next query, since no cache holds the old answer.

**Only the restricted identity is granted LangWatchQL data.** The image refuses an access file that names `langwatch_lwql`, or that lists the LangWatchQL database or the source database's key map for a tier. Operators who grant those through their own users.d are outside this guarantee, and the docs say so.

**Every guarantee has a test that fails if it breaks**, at the lowest level that can prove it: unit for decisions, integration against a real ClickHouse 26.8 for policies and grants, image e2e for what the image renders.

## Consequences

- A routed organisation loses LangWatchQL until it is opted in; today it gets wrong answers, so this trades silent error for a named refusal.
- The executor builds `SETTINGS` into the statement; the validator already forbids user-written `SETTINGS`, so the clause is the app's alone. That refusal carries the weight: on 26.8 a statement's own `SETTINGS`, trailing or in a subquery, overrides the clause appended after it. An override reads nothing without another tenant's valid hash, which is the credential (tested).
- An external ClickHouse without the masking rule keeps the capability in its logs. Adding it is the operator's job, and the docs say so; the app cannot check a server's masking rules.
- **Merge order: #9458 lands first.** It brings the 26.8 image and the masking rules this decision relies on; merged alone, this change would run on a server that neither is 26.8 nor masks the capability. The LangWatchQL integration suites pin `clickhouse/clickhouse-server:26.8.34.13` and render #9458's rules.
- Revoking a capability (rotating `lwqlKey`, deleting key-map rows) and restored backups re-adding old rows are not covered here; they need their own decision.
- A pushed server serves the ClickHouse-resident datasets only. A managed server in mode `postgres` serves every dataset.
- ClickHouse copies the whole key map of the placement from PostgreSQL for every statement, so the cost of a query grows with the number of projects on the placement.
- ClickHouse encrypts its connection to a PostgreSQL that requires TLS, and does not verify the certificate: the PostgreSQL engine refuses `sslmode` and `ssl_root_cert`. The network path must be private.
- After a password change, the PostgreSQL datasets and the key map refuse until the upgrade has run with the new login. A second login with the same roles makes the change without a gap.
- Every run on a pushed server carries one cross-joined subquery over its key map, a few milliseconds a run; a PostgreSQL-engine server's probe reads one key row more every 5 minutes.
- A pushed server's query log is clean of capabilities only if it carries the masking rules, as for any external ClickHouse.
- The shared key map still holds every project's row, a routed one's included, and deletes none; rotating `lwqlKey` stays outside this decision.
