# ADR-259: ClickHouse access is provisioned over SQL into Keeper

**Date:** 2026-12-18

**Status:** Accepted

**Supersedes in part:** [ADR-198](./198-clickhouse-serverless-access-tiers-rolling-passwords-and-token-logins.md) section 4 (access users as rendered files instead of `<replicated>` SQL storage) and [ADR-159](./159-the-app-owns-the-lwql-access-model.md) (the standing rejection of `<replicated>` access storage, and rendered delivery as the chart-managed target).

> Users, roles, settings profiles, grants, row policies and named collections are created over SQL by one admin user, on our own ClickHouse and on a managed one. On a replicated `clickhouse-serverless` server they live in Keeper, so one statement reaches every replica, including one started later. Password rotation adds a method and removes the old one later, so no writer replaces another's set.

## Context

LangWatch's ClickHouse access setup lives in mounted files: the LangWatchQL user, its settings profile, grants and row policies, the `lwql_postgres` named collection, the Grafana and ops users and the tier roles. `ch-config` renders part of it, the umbrella chart's render Job mounts the LangWatchQL model, and rotation rewrites files. The app already has a second path: `lwql-provision` with `LWQL_ACCESS_MODEL_MODE=sql` emits the same model as `CREATE ... OR REPLACE` and `ALTER NAMED COLLECTION`.

A managed ClickHouse (Aiven, ClickHouse Cloud) has no config directory we can write. Only SQL from an admin user works there. Keeping files for our servers and SQL for managed ones is two paths for one model, the drift ADR-159 exists to end.

ADR-198 section 4 and ADR-159 rejected `<replicated>` access storage for two reasons:

1. Rotation race. Kubernetes updates a Secret volume on each pod at a different moment. If every pod applied its mounted password files to shared SQL storage, a pod with the old files would overwrite a newer pod's write on every sync.
2. Topology cost. `<replicated>` storage needs Keeper, which chart-managed and SaaS deployments were said not to carry (langwatch/langwatch#7331).

Neither holds now. Replicated `clickhouse-serverless` already runs Keeper and keeps the app's SQL functions there (`user_defined_zookeeper_path`, ADR-136). The race came from many pods each writing the whole credential set from their own mount; it goes away when one writer issues additive SQL statements.

## Decision

### 1. One path: SQL from an admin user

Every access entity and named collection is created over SQL by a dedicated admin user, on every distribution. The `default` user runs no access DDL. Rendered files remain only for what ClickHouse cannot take over SQL: the server settings (`custom_settings_prefixes`, `access_control_improvements`), the storage layout below, and the admin user itself. We prove it on our own production first, then point the same code at a managed ClickHouse.

### 2. Server: `CLICKHOUSE_SQL_ACCESS_STORAGE`, off by default

With the setting on, `ch-config` renders three files and removes them when it is turned off again:

- `config.d/user-directories.yaml` replaces `user_directories` with `users_xml`, then `replicated` at Keeper path `/clickhouse/access` (replicated mode only), then `local_directory`. ClickHouse writes a new entity to the first writable storage, so new entities go to Keeper. The local directory stays readable, so a user created there before the switch still logs in. The app's `sql`-mode cluster guard (ADR-159, AC9) already accepts a server with a `replicated` user directory.
- `config.d/named-collections-storage.yaml` sets `keeper_encrypted` at `/clickhouse/named_collections` (`local_encrypted` on a standalone server), AES-128-CTR, key from `CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE`. Every replica must hold the same key.
- `users.d/sql-access-admin.yaml` renders `CLICKHOUSE_ADMIN_USER` (default `langwatch_admin`) with the SHA-256 of `CLICKHOUSE_ADMIN_PASSWORD_FILE`, `access_management`, `named_collection_control` and `show_named_collections`. It never gets `show_named_collections_secrets`, so it cannot read the PostgreSQL password back.

The `default` user gets the grants list it already gets in rendered mode: every right except access management and named collection admin, plus use of the `lwql_postgres*` collections. `DEFAULT_USER_ACCESS_MANAGEMENT=true` still restores the flags. Validation refuses the setting without both files, with a key that is not 32 hex characters, with `default` or a user from the access file or the LangWatchQL model as the admin user, with the admin sharing default's password, and with dynamic-only mode.

### 3. Rotation is additive

A rotation never rewrites a user's credential set:

1. `ALTER USER u ADD IDENTIFIED WITH sha256_password BY '<new>' VALID UNTIL '<end>'`
2. Clients move to the new password.
3. `ALTER USER u RESET AUTHENTICATION METHODS TO NEW`, or drop the expired method.

One writer (the rotation job) issues these statements, not every pod from its own mount. A pod that has not seen the new Secret yet does not write credentials at all, so it cannot undo a newer write. ClickHouse also enforces `VALID UNTIL` itself, which ADR-198 accepted losing with files.

The rotation job is the only owner of a user's authentication methods. The app's `sql`-mode provisioner creates a missing user and manages its roles, profile, grants and row policies, but never issues `IDENTIFIED` or `RESET AUTHENTICATION METHODS` for a user that exists. A full provision or a retry during the overlap therefore cannot drop the new method, and one after the reset cannot bring the retired password back.

### 4. Rollout

1. This change: the server storage, the admin user and the flag, off everywhere.
2. SaaS wiring in `langwatch-saas`: the admin password and named collections key as secrets, the flag on in our production first.
3. Rotation job (`chrotate`) switches to the additive statements above.
4. The app provisions LangWatchQL in `sql` mode as the admin user, under new user names, so the rendered model and the SQL one can run side by side until the rendered one is removed. Before it provisions, it checks every serving replica: each lists the `replicated` user directory and can read a probe named collection. A write that succeeded through one replica proves neither for the others.
5. The chart turns the flag on by default; the rendered LangWatchQL delivery is deleted.

## Consequences

- Keeper now holds access state. Losing Keeper loses SQL users and named collections. Keeper snapshots cover both. The `ch-config` backup job runs `BACKUP DATABASE langwatch`, which carries no access entities; a SQL backup of them names the access tables (`system.users`, `system.roles`, `system.settings_profiles`, `system.row_policies`, `system.quotas`). A named collection restored from a Keeper snapshot is readable only with the key it was written with, so the key is backed up with the snapshot.
- Losing the named collections key makes every SQL named collection unreadable. The key is a deployment secret like the cluster secret, the same on all replicas, with no rotation support in this step.
- With the flag off nothing changes: no new file, the same `default` grants.
- Turning the flag off detaches the Keeper stores without moving their contents. Before step 4 nothing depends on them. After it, the flag stays on until the dependent users and collections have another source, or they are recovered from intact Keeper state with the original key.
- A standalone server keeps the local access directory and only gains encrypted named collections and the admin user.
- An entity name that exists in the local directory and is created again over SQL conflicts; operators move old local users before reusing their names.
- Verified on ClickHouse 26.8.36.3, the version the image ships and CI runs (`make e2e-sql-access-image`), with two native replicas and one Keeper: a user and a named collection created on one replica work on the other and on a replica started later, the additive rotation keeps both passwords valid until the reset, and no password reaches `query_log`, `text_log`, the server log, Keeper or the data directory. A local run on ClickHouse 26.9.4.3 (`make e2e-sql-access`) passed the same test. Concurrent rotations from two writers are not tested.

## References

- `infra/clickhouse-serverless/internal/render/sqlaccess.go`, `infra/clickhouse-serverless/tests/sqlaccesse2e/`
- Spec: `specs/clickhouse/sql-access-storage.feature`
- App SQL emitter: `modules/analytics/process/src/tasks/lwql-provision.task.ts`
- Related ADRs: ADR-136 (SQL functions in Keeper), ADR-159, ADR-198
