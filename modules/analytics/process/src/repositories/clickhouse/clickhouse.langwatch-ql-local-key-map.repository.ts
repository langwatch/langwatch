import { sentWithinConnectionLimit } from "../../rules/lwql-connection-limit.rules.ts";
import {
  copyLocalKeysStatement,
  fillLocalKeyMapStatement,
  goneFromLocalKeyMapSql,
  LWQL_LOCAL_KEY_MAP_PAGE_SIZE,
  removeLocalKeysStatement,
} from "../../rules/lwql-local-key-map.rules.ts";
import { LwqlLocalKeyMapRepository } from "../langwatch-ql-local-key-map.repository.ts";
import type { ClickHouseAdminStatements } from "../langwatch-ql-provisioning.repository.ts";
import { isClickHousePostgresConnectionLimitError } from "./clickhouse.query-error-translation.mapper.ts";

function pagesOf(ids: readonly string[]): string[][] {
  const pages: string[][] = [];
  for (let start = 0; start < ids.length; start += LWQL_LOCAL_KEY_MAP_PAGE_SIZE) {
    pages.push(ids.slice(start, start + LWQL_LOCAL_KEY_MAP_PAGE_SIZE));
  }
  return pages;
}

/** Copies through the server itself: one PostgreSQL connection a statement, as its own login. */
export class LwqlLocalKeyMapClickHouseRepository extends LwqlLocalKeyMapRepository {
  private constructor(
    private readonly statements: Pick<ClickHouseAdminStatements, "command" | "rows">,
    private readonly sleep: (ms: number) => Promise<void>,
  ) {
    super();
  }

  static create({
    statements,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: {
    statements: Pick<ClickHouseAdminStatements, "command" | "rows">;
    sleep?: (ms: number) => Promise<void>;
  }): LwqlLocalKeyMapClickHouseRepository {
    return new LwqlLocalKeyMapClickHouseRepository(statements, sleep);
  }

  async copyProjects({
    database,
    projectIds,
  }: {
    database: string;
    projectIds: readonly string[];
  }): Promise<void> {
    for (const page of pagesOf(projectIds)) {
      const statement = copyLocalKeysStatement({ database, projectIds: page });
      await this.#withConnection(() => this.statements.command(statement));
    }
  }

  async reconcile({ database }: { database: string }): Promise<{ removed: number }> {
    const fill = fillLocalKeyMapStatement({ database });
    await this.#withConnection(() => this.statements.command(fill));
    const gone = await this.#withConnection(() =>
      this.statements.rows(goneFromLocalKeyMapSql({ database })),
    );
    const projectIds = gone.map((row) => String(row.TenantId));
    for (const page of pagesOf(projectIds)) {
      await this.statements.command(removeLocalKeysStatement({ database, projectIds: page }));
    }
    return { removed: projectIds.length };
  }

  /** The login's connections may all be in use for a moment. */
  #withConnection<T>(send: () => Promise<T>): Promise<T> {
    return sentWithinConnectionLimit({
      send,
      isLimit: isClickHousePostgresConnectionLimitError,
      sleep: this.sleep,
    });
  }
}
