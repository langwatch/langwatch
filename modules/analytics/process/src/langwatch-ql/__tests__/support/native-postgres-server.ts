/**
 * A PostgreSQL the developer started for these suites alone, in the container's place. They create
 * and drop roles, which are server-wide, so a server holding any other database is refused, and
 * one suite at a time has it.
 */
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";

import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";

/** What the suites ask of their PostgreSQL server, wherever it runs. */
export type PostgresTestServer = Pick<
  StartedPostgreSqlContainer,
  | "exec"
  | "copyContentToContainer"
  | "getConnectionUri"
  | "getDatabase"
  | "getIpAddress"
  | "getPort"
  | "logs"
> & { stop(): Promise<unknown> };

/** `postgresql://test:<password>@127.0.0.1:<port>/postgres`, where `test` is its superuser. */
const DISPOSABLE_POSTGRES_URL = "LANGWATCH_TEST_DISPOSABLE_POSTGRES_URL";
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

type ExecResult = Awaited<ReturnType<PostgresTestServer["exec"]>>;

function run({
  command,
  env,
}: {
  command: readonly string[];
  env: Record<string, string>;
}): Promise<ExecResult> {
  const [file = "", ...args] = command;
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { env: { ...process.env, ...env }, maxBuffer: MAX_OUTPUT_BYTES },
      (error, stdout, stderr) => {
        const failed = typeof error?.code === "number" ? error.code : 1;
        const exitCode = error ? failed : 0;
        resolve({ output: stdout + stderr, stdout, stderr, exitCode });
      },
    );
  });
}

/** Any number: the lock that a suite holds on the disposable server while it runs. */
const SUITE_LOCK = 7_291_466;

/** Waits until no other suite has the server, and returns what gives it up again. */
async function claimServer({
  command,
  env,
}: {
  command: readonly string[];
  env: Record<string, string>;
}): Promise<() => Promise<void>> {
  const [file = "", ...args] = command;
  // The lock lasts as long as the session, which ends with its input: also when a worker dies.
  const session = spawn(file, args, { env: { ...process.env, ...env } });
  session.stdin.write(`SELECT 'held' FROM pg_advisory_lock(${SUITE_LOCK});\n`);
  await Promise.race([
    once(session.stdout, "data"),
    once(session, "close").then(() => {
      throw new Error("the disposable PostgreSQL gave this suite no lock");
    }),
  ]);
  return async () => {
    const closed = once(session, "close");
    session.stdin.end();
    await closed;
  };
}

/** The disposable server with an empty `database`, or null where none is configured. */
export async function findNativePostgresServer({
  database,
  admin,
}: {
  database: string;
  /** The superuser the harness signs in as, always on this machine. */
  admin: string;
}): Promise<PostgresTestServer | null> {
  const configured = process.env[DISPOSABLE_POSTGRES_URL];
  if (!configured) return null;
  const url = new URL(configured);
  const env = {
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGPASSWORD: decodeURIComponent(url.password),
  };
  const user = decodeURIComponent(url.username);
  if (user !== admin || url.hostname !== "127.0.0.1") {
    throw new Error(`${DISPOSABLE_POSTGRES_URL} must name the user ${admin} at 127.0.0.1`);
  }
  const psql = ["psql", "-U", user, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA"];
  const asAdmin = async (sql: string): Promise<string> => {
    const result = await run({ command: [...psql, "-c", sql], env });
    if (result.exitCode !== 0) throw new Error(`the disposable PostgreSQL: ${result.stderr}`);
    return result.stdout.trim();
  };

  const release = await claimServer({ command: psql, env });
  const others = await asAdmin(
    `SELECT string_agg(datname, ', ') FROM pg_database ` +
      `WHERE NOT datistemplate AND datname NOT IN ('postgres', '${database}')`,
  );
  if (others !== "") {
    throw new Error(`${DISPOSABLE_POSTGRES_URL} names a server that also holds ${others}`);
  }
  await asAdmin(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  await asAdmin(`CREATE DATABASE "${database}"`);
  await asAdmin(
    `DO $$ DECLARE r text; BEGIN FOR r IN SELECT rolname FROM pg_roles ` +
      `WHERE rolname NOT LIKE 'pg\\_%' AND NOT rolsuper LOOP ` +
      `EXECUTE format('DROP OWNED BY %I', r); EXECUTE format('DROP ROLE %I', r); END LOOP; END $$`,
  );
  url.pathname = `/${database}`;
  return {
    exec: (command, options) =>
      run({
        command: typeof command === "string" ? ["sh", "-c", command] : command,
        env: { ...env, ...options?.env },
      }),
    copyContentToContainer: async (files) => {
      for (const { content, target } of files) {
        if (content instanceof Readable) throw new Error("a stream is not copied to this server");
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
      }
    },
    getConnectionUri: () => url.toString(),
    getDatabase: () => database,
    getIpAddress: () => url.hostname,
    getPort: () => Number(env.PGPORT),
    logs: () =>
      Promise.reject(
        new Error(`a suite that reads PostgreSQL's log runs without ${DISPOSABLE_POSTGRES_URL}`),
      ),
    // Its owner stops it; the next suite empties it.
    stop: release,
  };
}
