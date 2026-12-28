/**
 * Which ClickHouse a LangWatchQL statement runs on, and as whom. The executors are the real ones
 * over a recorded driver, so the claim covers what the driver is handed.
 * @see specs/lwql/api.feature
 * @see specs/lwql/isolation.feature
 */
import {
  PrivateRouteUnavailableError,
  ServerKindUnreadableError,
  type TenantRoute,
  TenantScopeError,
} from "@langwatch/clickhouse-client";
import { HandledError } from "@langwatch/handled-error";
import { privateRouteNameOf } from "@langwatch/process-stores";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  parsePrivateReaderPasswords,
  privateReaderLookupOf,
  privateReaderNameOf,
  privateReaderOf,
} from "../../../rules/lwql-private-reader.rules.ts";
import {
  type LangWatchQLConnection,
  type LangWatchQLExecutionResult,
  LangWatchQLExecutorRepository,
} from "../../langwatch-ql-executor.repository.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../clickhouse.langwatch-ql-executor.repository.ts";
import { RoutedLangWatchQLExecutorRepository } from "../clickhouse.langwatch-ql-routed-executor.repository.ts";

/** The rules' parse with the private families' own name split, as every caller passes. */
const readerPasswordsOf = (source: Record<string, string | undefined>) =>
  parsePrivateReaderPasswords({ source, nameOf: privateRouteNameOf });

const TEST_READER = ({ organizationId }: { organizationId: string }) =>
  privateReaderOf({ keyPepper: "test-pepper", organizationId });

type DriverConfig = Readonly<Record<string, unknown>>;
type Driver = {
  config: DriverConfig;
  query: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};

const { drivers } = vi.hoisted(() => ({ drivers: [] as Driver[] }));

vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createClient: (config: DriverConfig) => {
    const driver: Driver = {
      config,
      query: vi.fn(async () => ({
        json: async () => ({ data: [{ n: 1 }], meta: [], statistics: { elapsed: 0 } }),
      })),
      close: vi.fn(async () => undefined),
    };
    drivers.push(driver);
    return driver;
  },
}));

const SHARED: LangWatchQLConnection = {
  url: "http://shared.invalid:8123",
  username: "langwatch_lwql",
  password: "lwql-secret",
  database: "langwatch",
  tenantSetting: "custom_lwql_key_hash",
};

const PRIVATE_ROUTE: TenantRoute = {
  kind: "private",
  organizationId: "org-private",
  url: "https://route-user:route-password@private.invalid:8443/acme_db",
};

const PRIVATE_URL = PRIVATE_ROUTE.kind === "private" ? PRIVATE_ROUTE.url : "";

const privateRoute = (): TenantRoute => PRIVATE_ROUTE;

/** Each project's route; one function per organization, so a set of two is two organizations. */
const ROUTES: Readonly<Record<string, () => TenantRoute>> = {
  "project-shared": () => ({ kind: "shared" }),
  "project-private": privateRoute,
  "project-private-2": privateRoute,
  "project-second-private": () => ({
    kind: "private",
    organizationId: "org-second",
    url: "http://route-user:route-password@second.invalid:8123/second_db",
  }),
  "project-no-database": () => ({
    kind: "private",
    organizationId: "org-no-database",
    url: "http://route-user:route-password@nodb.invalid:8123",
  }),
  "project-labelled": () => {
    throw new PrivateRouteUnavailableError({
      organizationId: "org-labelled",
      variable: "CLICKHOUSE_URL__globex__org-labelled",
      problem: "missing",
    });
  },
};

/** Routes as the service does, then runs on the executor the route names. */
const runOn = ({
  executor,
  tenantIds,
}: {
  executor: RoutedLangWatchQLExecutorRepository;
  tenantIds: readonly string[];
}) =>
  executor.resolveRoute({ tenantIds }).then((route) =>
    route.executor.execute({
      sql: "SELECT 1",
      tenantCapability: "ab12",
      projectIds: tenantIds,
    }),
  );

function routeOf({ tenantIds }: { tenantIds: readonly string[] }): Promise<TenantRoute> {
  const routes = new Set(tenantIds.map((tenantId) => ROUTES[tenantId]));
  if (routes.size !== 1) {
    return Promise.reject(
      new TenantScopeError(
        { kind: "tenant-set-spans-organizations", organizations: [] },
        tenantIds[0] ?? "",
      ),
    );
  }
  return Promise.resolve().then(() => [...routes][0]!());
}

function fixture() {
  const createExecutor = vi.fn(
    (input: Parameters<typeof ClickHouseLangWatchQLExecutorRepository.create>[0]) =>
      ClickHouseLangWatchQLExecutorRepository.create(input),
  );
  const executor = RoutedLangWatchQLExecutorRepository.create({
    privateReader: TEST_READER,
    connection: SHARED,
    route: routeOf,
    createExecutor,
  });
  const [shared] = drivers;
  const run = (tenantIds: readonly string[]) => runOn({ executor, tenantIds });
  return { executor, createExecutor, shared: shared!, run };
}

const privateDrivers = () => drivers.filter((driver) => driver.config.url !== SHARED.url);

beforeEach(() => {
  drivers.length = 0;
});

describe("given a statement over projects on the shared ClickHouse", () => {
  it("runs on the shared executor, as before", async () => {
    const { shared, run } = fixture();

    await run(["project-shared"]);

    expect(shared.config).toMatchObject({
      url: SHARED.url,
      username: SHARED.username,
      password: SHARED.password,
      database: SHARED.database,
    });
    expect(shared.query).toHaveBeenCalledTimes(1);
    expect(privateDrivers()).toEqual([]);
  });
});

describe("given a statement over no projects", () => {
  it("runs on the shared executor and never asks for a route", async () => {
    const route = vi.fn(routeOf);
    const executor = RoutedLangWatchQLExecutorRepository.create({
      privateReader: TEST_READER,
      connection: SHARED,
      route,
      createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
    });
    const [shared] = drivers;

    await runOn({ executor, tenantIds: [] });

    expect(shared?.query).toHaveBeenCalledTimes(1);
    expect(route).not.toHaveBeenCalled();
    expect(privateDrivers()).toEqual([]);
  });
});

describe("given a statement over an organization with a private ClickHouse", () => {
  /** @scenario "A LangWatchQL query for an organization with a private ClickHouse runs on that ClickHouse as the organization's derived reader" */
  it("builds the private client from the derived reader, never the route URL's or the shared login", async () => {
    const { shared, run } = fixture();

    await run(["project-private"]);

    const reader = TEST_READER({ organizationId: "org-private" });
    const [isolated] = privateDrivers();
    expect(isolated?.config).toMatchObject({
      url: "https://private.invalid:8443",
      username: reader.username,
      password: reader.password,
      database: "acme_db",
    });
    expect(isolated?.config.username).not.toBe("route-user");
    expect(isolated?.config.password).not.toBe("route-password");
    expect(isolated?.config.username).not.toBe(SHARED.username);
    expect(JSON.stringify(isolated?.config)).not.toContain("route-password");
    expect(JSON.stringify(isolated?.config)).not.toContain(SHARED.password);
    expect(shared.config).toMatchObject({
      username: SHARED.username,
      password: SHARED.password,
    });
    expect(isolated?.query).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.stringContaining("SETTINGS custom_lwql_key_hash = 'ab12'"),
      }),
    );
    expect(shared.query).not.toHaveBeenCalled();
  });

  /** @scenario "A private route whose database is not a plain ClickHouse name is refused" */
  it("refuses a route that names no database, never adopting the shared one", async () => {
    const { shared, run } = fixture();

    const refusal = (await run(["project-no-database"]).catch(
      (error: unknown) => error,
    )) as HandledError;

    expect(refusal).toMatchObject({ code: "lwql_unavailable", retryable: false });
    expect(refusal.reasons.map((r) => r.message)).toEqual(["no database"]);
    expect(shared.query).not.toHaveBeenCalled();
    expect(privateDrivers()).toEqual([]);
  });

  it("builds one executor per organization and reuses it", async () => {
    const { createExecutor, run } = fixture();

    await run(["project-private"]);
    await run(["project-private", "project-private-2"]);

    expect(createExecutor).toHaveBeenCalledTimes(2);
    expect(createExecutor.mock.calls.map(([input]) => input.target)).toEqual(["shared", "private"]);
    expect(privateDrivers()).toHaveLength(1);
    expect(privateDrivers()[0]?.query).toHaveBeenCalledTimes(2);
  });
});

describe("given more private organizations than the executor keeps open", () => {
  it("closes the least recently used private executor and keeps the rest", async () => {
    const executor = RoutedLangWatchQLExecutorRepository.create({
      privateReader: TEST_READER,
      connection: SHARED,
      route: routeOf,
      createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
      maxPrivateExecutors: 1,
    });
    const run = (tenantIds: readonly string[]) => runOn({ executor, tenantIds });

    await run(["project-private"]);
    await run(["project-second-private"]);

    const [, first, second] = drivers;
    expect(first?.close).toHaveBeenCalledTimes(1);
    expect(second?.close).not.toHaveBeenCalled();

    await executor.close();
    expect(second?.close).toHaveBeenCalledTimes(1);
    expect(first?.close).toHaveBeenCalledTimes(1);
  });
});

describe("given a private executor evicted while a statement runs on it", () => {
  /** Answers once the gate opens, so a statement can be held mid-run. */
  class GatedExecutor extends LangWatchQLExecutorRepository {
    readonly closed = vi.fn(async () => undefined);

    constructor(private readonly gate: Promise<void>) {
      super();
    }

    async execute(): Promise<LangWatchQLExecutionResult> {
      await this.gate;
      return {
        columns: [{ name: "n", type: "UInt64" }],
        rows: [{ n: 1 }],
        statistics: { elapsedMs: 1, rowsRead: 0, bytesRead: 0, rowsReturned: 1 },
      };
    }

    override close(): Promise<void> {
      return this.closed();
    }
  }

  it("lets the statement finish, and closes the executor only afterwards", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const built: GatedExecutor[] = [];
    const executor = RoutedLangWatchQLExecutorRepository.create({
      privateReader: TEST_READER,
      connection: SHARED,
      route: routeOf,
      createExecutor: () => {
        const gated = new GatedExecutor(gate);
        built.push(gated);
        return gated;
      },
      maxPrivateExecutors: 1,
    });

    const running = runOn({ executor, tenantIds: ["project-private"] });
    await vi.waitFor(() => expect(built).toHaveLength(2));
    const evicting = runOn({ executor, tenantIds: ["project-second-private"] });
    await vi.waitFor(() => expect(built).toHaveLength(3));
    const [, evicted, kept] = built;
    expect(evicted?.closed).not.toHaveBeenCalled();

    release();

    await expect(running).resolves.toMatchObject({ rows: [{ n: 1 }] });
    expect(evicted?.closed).toHaveBeenCalledTimes(1);
    await evicting;
    expect(kept?.closed).not.toHaveBeenCalled();
  });
});

describe("given an organization recorded as private whose route is missing", () => {
  /** @scenario "A LangWatchQL query for an organization whose private route is missing is refused, never answered from the shared ClickHouse" */
  it("refuses with lwql_unavailable and runs nothing on the shared ClickHouse", async () => {
    const { shared, run } = fixture();

    await expect(run(["project-labelled"])).rejects.toMatchObject({
      code: "lwql_unavailable",
      message: "LangWatchQL is not available for this organization's ClickHouse.",
      retryable: false,
    });
    expect(shared.query).not.toHaveBeenCalled();
    expect(privateDrivers()).toEqual([]);
  });
});

describe("given a statement over projects of two organizations", () => {
  /** @scenario "A LangWatchQL query spanning organizations is refused" */
  it("refuses with lwql_unavailable before any statement runs", async () => {
    const { shared, run } = fixture();

    await expect(run(["project-private", "project-shared"])).rejects.toMatchObject({
      code: "lwql_unavailable",
      message: "LangWatchQL is not available for this organization's ClickHouse.",
      retryable: false,
    });
    expect(shared.query).not.toHaveBeenCalled();
    expect(privateDrivers()).toEqual([]);
  });
});

describe("given a private ClickHouse where LangWatchQL is not set up", () => {
  const serverError = (code: string, type: string) =>
    Object.assign(new Error(`Code: ${code}. DB::Exception: refused. (${type})`), { code, type });

  /** @scenario "A LangWatchQL query on a private ClickHouse without LangWatchQL set up is refused" */
  it.each([
    ["516", "AUTHENTICATION_FAILED"],
    ["192", "UNKNOWN_USER"],
    ["81", "UNKNOWN_DATABASE"],
    ["60", "UNKNOWN_TABLE"],
  ])("refuses a %s %s as not set up, naming no URL or credential", async (code, type) => {
    const { executor, run } = fixture();
    await run(["project-private"]);
    privateDrivers()[0]?.query.mockRejectedValueOnce(serverError(code, type));

    const refusal = await run(["project-private"]).catch((error: unknown) => error);

    expect(refusal).toMatchObject({
      code: "lwql_unavailable",
      message: "LangWatchQL is not set up on this organization's ClickHouse yet.",
      retryable: false,
    });
    expect((refusal as Error).message).not.toMatch(/private\.invalid|route-user|route-password/);
    await executor.close();
  });

  /** @scenario "A private ClickHouse whose rendered reader is not loaded yet stays refused as not provisioned" */
  it("refuses the derived reader's login as not set up while the server does not know it", async () => {
    const { executor, run } = fixture();
    await run(["project-private"]);
    privateDrivers()[0]?.query.mockRejectedValueOnce(serverError("192", "UNKNOWN_USER"));

    await expect(run(["project-private"])).rejects.toMatchObject({
      code: "lwql_unavailable",
      message: "LangWatchQL is not set up on this organization's ClickHouse yet.",
    });
    await executor.close();
  });

  it("keeps the shared ClickHouse's own refusal for the same failure there", async () => {
    const { shared, run } = fixture();
    shared.query.mockRejectedValueOnce(serverError("60", "UNKNOWN_TABLE"));

    await expect(run(["project-shared"])).rejects.toMatchObject({
      code: "lwql_unavailable",
      message: "The LangWatchQL analytics SQL API is not available on this deployment.",
    });
  });
});

describe("when the executor closes", () => {
  it("closes the shared executor and every private one", async () => {
    const { executor, run } = fixture();
    await run(["project-private"]);
    await run(["project-second-private"]);

    await executor.close();

    expect(drivers).toHaveLength(3);
    for (const driver of drivers) expect(driver.close).toHaveBeenCalledTimes(1);
  });
});

describe("given the router refuses an organization with private_dataplane_unavailable", () => {
  class RouteMissingError extends HandledError {
    constructor() {
      super(
        "private_dataplane_unavailable",
        "This organization keeps its data on its own ClickHouse, which this deployment cannot reach",
        {
          httpStatus: 503,
          fault: "platform",
          retryable: false,
          meta: {
            organizationId: "org-labelled",
            kind: "clickhouse",
            variable: "CLICKHOUSE_URL__globex__org-labelled",
            problem: "missing",
          },
        },
      );
    }
  }

  /** @scenario "A LangWatchQL query for an organization whose private route is missing is refused, never answered from the shared ClickHouse" */
  it("rethrows that refusal unchanged and runs nothing on the shared ClickHouse", async () => {
    const refusal = new RouteMissingError();
    const executor = RoutedLangWatchQLExecutorRepository.create({
      privateReader: TEST_READER,
      connection: SHARED,
      route: () => Promise.reject(refusal),
      createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
    });
    const [shared] = drivers;

    const thrown = await runOn({ executor, tenantIds: ["project-x"] }).catch(
      (error: unknown) => error,
    );

    expect(thrown).toBe(refusal);
    expect(thrown).toMatchObject({
      code: "private_dataplane_unavailable",
      httpStatus: 503,
      meta: { variable: "CLICKHOUSE_URL__globex__org-labelled", problem: "missing" },
    });
    expect(shared?.query).not.toHaveBeenCalled();
    expect(privateDrivers()).toEqual([]);
  });
});

describe("given a deployment with no key pepper to derive a private reader from", () => {
  /** @scenario "A private route with no key pepper to derive a reader from is refused" */
  it("refuses a private route and builds no private client, whatever login the URL carries", async () => {
    const built: string[] = [];
    const executor = RoutedLangWatchQLExecutorRepository.create({
      privateReader: null,
      connection: SHARED,
      route: () => Promise.resolve({ kind: "private", organizationId: "org-x", url: PRIVATE_URL }),
      createExecutor: (input) => {
        built.push(input.target);
        return ClickHouseLangWatchQLExecutorRepository.create(input);
      },
    });
    const [shared] = drivers;

    const refusal = (await runOn({ executor, tenantIds: ["project-x"] }).catch(
      (error: unknown) => error,
    )) as HandledError;

    expect(refusal).toMatchObject({ code: "lwql_unavailable" });
    expect(refusal.reasons.map((r) => r.message)).toEqual(["no private reader"]);
    expect(built).toEqual(["shared"]);
    expect(privateDrivers()).toEqual([]);
    expect(shared?.query).not.toHaveBeenCalled();
  });
});

describe("given an organization with its own reader password and no key pepper", () => {
  const OWN_PASSWORD = "fake-own-reader-password-0123456789";
  const lookup = () =>
    privateReaderLookupOf({
      passwords: readerPasswordsOf({
        "LWQL_PRIVATE_READER_PASSWORD__acme__org-private": OWN_PASSWORD,
      }),
      keyPepper: undefined,
      onFallback: () => undefined,
    });

  /** @scenario "A private ClickHouse's reader signs in with the instance's own password where one is set" */
  it("signs in to the private ClickHouse as the organization's reader with that password", async () => {
    const executor = RoutedLangWatchQLExecutorRepository.create({
      privateReader: lookup(),
      connection: SHARED,
      route: routeOf,
      createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
    });

    await runOn({ executor, tenantIds: ["project-private"] });

    const [isolated] = privateDrivers();
    expect(isolated?.config).toMatchObject({
      url: "https://private.invalid:8443",
      username: privateReaderNameOf({ organizationId: "org-private" }).username,
      password: OWN_PASSWORD,
    });
  });

  /** @scenario "A private route with no key pepper to derive a reader from is refused" */
  it("refuses another private organization without a password of its own", async () => {
    const executor = RoutedLangWatchQLExecutorRepository.create({
      privateReader: lookup(),
      connection: SHARED,
      route: routeOf,
      createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
    });

    const refusal = (await runOn({ executor, tenantIds: ["project-second-private"] }).catch(
      (error: unknown) => error,
    )) as HandledError;

    expect(refusal).toMatchObject({ code: "lwql_unavailable" });
    expect(refusal.reasons.map((r) => r.message)).toEqual(["no private reader"]);
    expect(privateDrivers()).toEqual([]);
  });
});

describe("given two organizations with private ClickHouses", () => {
  /** @scenario "Two organizations never share a derived reader" */
  it("derives a different reader for each and the same one for the same organization", () => {
    const first = TEST_READER({ organizationId: "org-one" });
    const second = TEST_READER({ organizationId: "org-two" });

    expect(first.username).toMatch(/^langwatch_lwql_[0-9a-f]{12}$/);
    expect(second.username).not.toBe(first.username);
    expect(second.password).not.toBe(first.password);
    expect(TEST_READER({ organizationId: "org-one" })).toEqual(first);
  });
});

// A route URL with no usable origin is refused, never dialled as "null".
describe("given a private route whose URL has no usable origin", () => {
  it("refuses with lwql_unavailable, names no URL or credential, and builds no executor", async () => {
    const createExecutor = vi.fn(
      (input: Parameters<typeof ClickHouseLangWatchQLExecutorRepository.create>[0]) =>
        ClickHouseLangWatchQLExecutorRepository.create(input),
    );
    const executor = RoutedLangWatchQLExecutorRepository.create({
      privateReader: TEST_READER,
      connection: SHARED,
      route: () =>
        Promise.resolve({
          kind: "private",
          organizationId: "org-opaque",
          url: "clickhouse://u:p@host:9000/db",
        }),
      createExecutor,
    });

    const refusal = await runOn({ executor, tenantIds: ["project-x"] }).catch(
      (error: unknown) => error,
    );

    expect(refusal).toMatchObject({
      code: "lwql_unavailable",
      message: "LangWatchQL is not available for this organization's ClickHouse.",
    });
    expect((refusal as Error).message).not.toMatch(/clickhouse:\/\/|u:p|host:9000/);
    expect(createExecutor).toHaveBeenCalledTimes(1);
    expect(createExecutor.mock.calls[0]?.[0].target).toBe("shared");
    expect(drivers).toHaveLength(1);
  });
});

describe("given a private route whose path is not a plain ClickHouse database name", () => {
  const withPath = (path: string): TenantRoute => ({
    kind: "private",
    organizationId: "org-shape",
    url: `https://route-user:route-password@private.invalid:8443${path}`,
  });
  const attempt = (route: TenantRoute) => {
    const createExecutor = vi.fn(
      (input: Parameters<typeof ClickHouseLangWatchQLExecutorRepository.create>[0]) =>
        ClickHouseLangWatchQLExecutorRepository.create(input),
    );
    const executor = RoutedLangWatchQLExecutorRepository.create({
      privateReader: TEST_READER,
      connection: SHARED,
      route: () => Promise.resolve(route),
      createExecutor,
    });
    const run = () =>
      runOn({ executor, tenantIds: ["project-x"] }).catch((error: unknown) => error);

    return { createExecutor, run };
  };

  /** @scenario "A private route whose database is not a plain ClickHouse name is refused" */
  it.each([
    ["a hyphenated name", "/acme-db", /acme-db/],
    ["a path carrying SQL once decoded", "/x%3B%20DROP%20TABLE%20t", /DROP|x;|%3B/],
    ["a path with a second segment", "/acme_db/extra", /extra/],
    ["a name starting with a digit", "/1acme", /1acme/],
    ["a trailing slash", "/acme_db/", /acme_db/],
    ["a reserved database", "/system", /system/i],
    ["the other reserved database", "/information_schema", /information_schema/i],
    ["a reserved database in capitals", "/SYSTEM", /system/i],
    ["a name with capitals", "/AcmeDB", /acmedb/i],
  ])(
    "refuses %s, naming no part of the URL, and builds no private executor",
    async (_, path, leak) => {
      const { createExecutor, run } = attempt(withPath(path));

      const refusal = await run();

      expect(refusal).toMatchObject({
        code: "lwql_unavailable",
        message: "LangWatchQL is not available for this organization's ClickHouse.",
      });
      expect((refusal as Error).message).not.toMatch(leak);
      expect((refusal as Error).message).not.toMatch(/route-user|route-password|private\.invalid/);
      expect(createExecutor.mock.calls.map(([input]) => input.target)).toEqual(["shared"]);
      expect(privateDrivers()).toEqual([]);
    },
  );

  /** @scenario "A private route whose database is not a plain ClickHouse name is refused" */
  it.each([
    [
      "an unparsable URL",
      "http://route-user:route-secret-pw@[bad/x",
      "unparsable route URL",
      /bad\/x/,
    ],
    [
      "a malformed escape",
      "https://route-user:route-secret-pw@private.invalid:8443/%E0%A4%A",
      "unparsable route URL",
      /%E0|A4/,
    ],
    [
      "a non-http scheme",
      "ftp://route-user:route-secret-pw@private.invalid:8443/acme_db",
      "bad scheme",
      /ftp|acme_db/,
    ],
    [
      "a bad name shape",
      "https://route-user:route-secret-pw@private.invalid:8443/acme-db",
      "bad name shape",
      /acme-db/,
    ],
    [
      "a reserved database",
      "https://route-user:route-secret-pw@private.invalid:8443/system",
      "reserved database",
      /system/,
    ],
  ])("keeps no part of the URL in the reasons of %s", async (_, url, reason, pathLeak) => {
    const { run } = attempt({ kind: "private", organizationId: "org-shape", url });

    const refusal = (await run()) as HandledError;

    expect(refusal.reasons.map((r) => r.message)).toEqual([reason]);
    const dump = JSON.stringify([
      refusal.message,
      refusal.serialize(),
      refusal.meta,
      ...[refusal, ...refusal.reasons].map((error) =>
        Object.getOwnPropertyNames(error)
          .filter((name) => name !== "stack")
          .map((name) => String(Reflect.get(error, name))),
      ),
    ]);
    expect(dump).not.toMatch(/route-user|route-secret-pw|private\.invalid/);
    expect(dump).not.toMatch(pathLeak);
  });

  /** @scenario "A private route whose database is not a plain ClickHouse name is refused" */
  it("accepts a plain name and dials it", async () => {
    const { run } = attempt(withPath("/acme_db"));

    await run();

    expect(privateDrivers()[0]?.config).toMatchObject({ database: "acme_db" });
  });
});

describe("given an organisation whose own server holds a pushed key map", () => {
  const routedWith = (mode: "pushed" | "postgres") =>
    RoutedLangWatchQLExecutorRepository.create({
      privateReader: TEST_READER,
      connection: SHARED,
      route: routeOf,
      createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
      keyMapModeOf: () => ({ kind: "mode", mode }),
    });

  describe("when a statement over its projects is routed and run", () => {
    /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
    it("names the organisation's capability domain and hands the driver the cross-joined check", async () => {
      const executor = routedWith("pushed");

      const route = await executor.resolveRoute({ tenantIds: ["project-private"] });
      await route.executor.execute({
        sql: "SELECT 1",
        tenantCapability: "ab12",
        projectIds: ["project-private"],
      });

      expect(route.capabilityDomain).toEqual({
        kind: "organisation",
        organizationId: "org-private",
      });
      const [isolated] = privateDrivers();
      if (isolated === undefined) throw new Error("no private driver was built");
      const [request] = isolated.query.mock.calls[0] as [
        { query: string; query_params?: Record<string, unknown> },
      ];
      expect(request.query).toContain("CROSS JOIN (");
      expect(request.query).toContain("FROM acme_db.lwql_project_keys");
      expect(request.query_params).toEqual({
        lwql_guard_projects: ["project-private"],
        lwql_guard_count: 1,
      });
    });
  });

  describe("when the same organisation is in postgres mode, or the run is on the shared server", () => {
    /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
    /** @scenario "Shared and postgres-mode runs are unchanged" */
    it("names the plain domain and hands no driver the check", async () => {
      const postgres = routedWith("postgres");
      const pushed = routedWith("pushed");

      const privateRun = await postgres.resolveRoute({ tenantIds: ["project-private"] });
      await privateRun.executor.execute({
        sql: "SELECT 1",
        tenantCapability: "ab12",
        projectIds: ["project-private"],
      });
      const sharedRun = await pushed.resolveRoute({ tenantIds: ["project-shared"] });
      await sharedRun.executor.execute({
        sql: "SELECT 1",
        tenantCapability: "ab12",
        projectIds: ["project-shared"],
      });

      expect(privateRun.capabilityDomain).toEqual({ kind: "plain" });
      expect(sharedRun.capabilityDomain).toEqual({ kind: "plain" });
      const sent = drivers.flatMap((driver) =>
        driver.query.mock.calls.map(([request]) => (request as { query: string }).query),
      );
      expect(sent).toHaveLength(2);
      for (const query of sent) expect(query).not.toContain("CROSS JOIN");
    });
  });

  describe("when it has a local key map", () => {
    const localWith = (
      serverKind: "managed" | "self-run",
      localKeyMap?: Parameters<typeof RoutedLangWatchQLExecutorRepository.create>[0]["localKeyMap"],
    ) =>
      RoutedLangWatchQLExecutorRepository.create({
        privateReader: TEST_READER,
        connection: SHARED,
        route: routeOf,
        createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
        keyMapModeOf: () => ({ kind: "mode", mode: "local" }),
        serverKindOf: () => serverKind,
        localKeyMap,
      });

    /** @scenario "A run on a local key map carries the plain hashes and the key-map check" */
    it("names the plain domain, checks the local copy with FINAL, and hands the run over", async () => {
      const handed: string[][] = [];
      const executor = localWith("managed", {
        run: (input) => {
          handed.push([input.organizationId, input.database, ...input.projectIds]);
          return input.send();
        },
      });

      const route = await executor.resolveRoute({ tenantIds: ["project-private"] });
      await route.executor.execute({
        sql: "SELECT 1",
        tenantCapability: "ab12",
        projectIds: ["project-private"],
      });

      expect(route.capabilityDomain).toEqual({ kind: "plain" });
      expect(handed).toEqual([["org-private", "acme_db", "project-private"]]);
      const [sent] = privateDrivers().flatMap(({ query }) => query.mock.calls);
      expect(JSON.stringify(sent)).toContain("FROM acme_db.lwql_project_keys_local FINAL");
    });

    /** @scenario "A local key map is for a managed server only" */
    it("refuses the route lwql_unavailable on a self-run server", async () => {
      await expect(
        localWith("self-run").resolveRoute({ tenantIds: ["project-private"] }),
      ).rejects.toMatchObject({ code: "lwql_unavailable", retryable: false });
      expect(privateDrivers()).toEqual([]);
    });
  });

  describe("when its key map mode is unreadable", () => {
    it("refuses the route lwql_unavailable before any driver is built for it", async () => {
      const executor = RoutedLangWatchQLExecutorRepository.create({
        privateReader: TEST_READER,
        connection: SHARED,
        route: routeOf,
        createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
        keyMapModeOf: () => ({ kind: "refused", variables: ["LWQL_PRIVATE_KEY_MAP__a__org"] }),
      });

      await expect(executor.resolveRoute({ tenantIds: ["project-private"] })).rejects.toMatchObject(
        { code: "lwql_unavailable", retryable: false },
      );
      expect(privateDrivers()).toEqual([]);
    });
  });
});

describe("given an organisation whose own server is managed", () => {
  const routedWith = (
    serverKindOf: Parameters<typeof RoutedLangWatchQLExecutorRepository.create>[0]["serverKindOf"],
  ) =>
    RoutedLangWatchQLExecutorRepository.create({
      privateReader: TEST_READER,
      connection: SHARED,
      route: routeOf,
      createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
      serverKindOf,
    });
  const sentBy = (driver: Driver | undefined) =>
    driver?.query.mock.calls.map(([request]) => (request as { query: string }).query);

  describe("when statements run on it, on another private server and on the shared one", () => {
    /** @scenario "The tenant setting is named per server" */
    it("names the managed setting there and the shared one everywhere else", async () => {
      const executor = routedWith(({ organizationId }) =>
        organizationId === "org-private" ? "managed" : "self-run",
      );

      await runOn({ executor, tenantIds: ["project-private"] });
      await runOn({ executor, tenantIds: ["project-second-private"] });
      await runOn({ executor, tenantIds: ["project-shared"] });

      const [managed, selfRun] = privateDrivers();
      const [shared] = drivers;
      expect(sentBy(managed)).toEqual([
        expect.stringContaining("SETTINGS SQL_api_key_hash = 'ab12'"),
      ]);
      for (const driver of [selfRun, shared]) {
        expect(sentBy(driver)).toEqual([
          expect.stringContaining("SETTINGS custom_lwql_key_hash = 'ab12'"),
        ]);
      }
    });
  });

  describe("when its server kind is unreadable", () => {
    /** @scenario "A query to a server whose kind cannot be read is refused" */
    it("refuses the route before any driver is built for it", async () => {
      const executor = routedWith(({ organizationId }) => {
        throw new ServerKindUnreadableError(organizationId, ["CLICKHOUSE_SERVER_KIND__a__org"]);
      });

      await expect(executor.resolveRoute({ tenantIds: ["project-private"] })).rejects.toMatchObject(
        { code: "lwql_unavailable", retryable: false },
      );
      expect(privateDrivers()).toEqual([]);
    });
  });
});
