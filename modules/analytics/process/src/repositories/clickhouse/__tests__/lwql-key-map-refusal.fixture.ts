/**
 * The real LangWatchQL executor, for a suite whose ClickHouse client double refuses the run the
 * way the server's key-map check does. The suite mocks `@clickhouse/client`'s `createClient`.
 */
import { ClickHouseLangWatchQLExecutorRepository } from "../clickhouse.langwatch-ql-executor.repository.ts";

/** As the driver parses ClickHouse's 395: the `throwIf` message first, then what was executing. */
export function keyMapIncompleteRaised(): Error {
  return Object.assign(
    new Error(
      "lwql_key_map_incomplete: while executing 'FUNCTION throwIf(notEquals(_subquery_3, 2) " +
        ":: 4, 'lwql_key_map_incomplete' :: 5) -> throwIf(...) UInt8 : 6'. ",
    ),
    { code: "395", type: "FUNCTION_THROW_IF_VALUE_IS_NON_ZERO" },
  );
}

/** The shipped executor over whatever client the suite's `createClient` double hands it. */
export function keyMapCheckingExecutor(): ClickHouseLangWatchQLExecutorRepository {
  return ClickHouseLangWatchQLExecutorRepository.create({
    connection: {
      url: "http://clickhouse.invalid:8123",
      username: "lwql_reader",
      password: "unused",
      database: "analytics",
      tenantSetting: "custom_lwql_key_hash",
    },
  });
}
