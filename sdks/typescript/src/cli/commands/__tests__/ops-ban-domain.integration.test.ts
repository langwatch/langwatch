/**
 * `langwatch ops ban-domain`, `banned-domains` and `unban-domain` end to end against the REAL
 * built CLI and a local HTTP server faking the staff-access routes (ADR-218).
 * @see modules/staff-access/specs/staff-access-ban-domain.feature
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AGENT_MODE_ENV_VARS } from "../../utils/output";

const CLI_PATH = path.resolve(__dirname, "../../../../dist/cli/index.js");
const REQUESTER_KEY = "lwsr_lookup01_requestersecret";
const OPS_TOKEN = "lwsa_banlookup_bansecret";
const READ_TOKEN = "lwsa_readlookup_readsecret";

let server: http.Server;
let endpoint = "";
let stateDir: string;
let workDir: string;
let requests: Record<string, unknown>[] = [];
let banCall: { auth: string; body: Record<string, unknown> } | null = null;
let functionCall: { auth: string; name: string } | null = null;
let calls = 0;
let listTruncated = false;
/** The signed domains the server reports as already banned. */
let listed: string[] = [];

const run = (
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> =>
  new Promise((resolve) => {
    const baseEnv: Record<string, string | undefined> = { ...process.env };
    const unset = ["LANGWATCH_API_KEY", "LANGWATCH_PROJECT_ID", "LANGWATCH_OPS_SESSION"];
    for (const name of [...unset, ...AGENT_MODE_ENV_VARS]) {
      delete baseEnv[name];
    }
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: workDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...baseEnv,
        LANGWATCH_ENDPOINT: endpoint,
        LANGWATCH_CLI_CONFIG: path.join(stateDir, "config.json"),
        LANGWATCH_OPS_REQUESTER_KEY: REQUESTER_KEY,
        LANGWATCH_NO_DAEMON: "1",
        LANGWATCH_DAEMON_NO_SPAWN: "1",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("close", (exitCode) => resolve({ stdout, stderr, exitCode }));
  });

const bannedRow = (domain: string, via: "ops" | "agent") => ({
  domain,
  reason: "Sign-up wave",
  bannedBy: { userId: "user_olivia", email: "olivia@acme.example" },
  via,
  staffAccessRequestId: via === "agent" ? "req_ban" : null,
  createdAt: Date.parse("2026-12-02T16:45:00Z"),
});

const route = ({ req, body }: { req: http.IncomingMessage; body: string }) => {
  calls++;
  const url = req.url ?? "";
  const auth = req.headers.authorization ?? "";
  if (req.method === "POST" && url === "/api/staff-access/ops/banned-email-domains") {
    banCall = { auth, body: JSON.parse(body) as Record<string, unknown> };
    const domains = (banCall.body.domains as string[]) ?? [];
    return {
      status: 200,
      payload: {
        banned: domains.filter((d) => !listed.includes(d)).map((d) => bannedRow(d, "agent")),
        alreadyBanned: domains.filter((d) => listed.includes(d)),
      },
    };
  }
  if (req.method === "POST" && url.startsWith("/api/staff-access/functions/")) {
    functionCall = { auth, name: decodeURIComponent(url.split("/").at(-1) ?? "") };
    return {
      status: 200,
      payload: {
        name: functionCall.name,
        rows: 1,
        output: {
          items: [
            {
              domain: "spam-one.example",
              reason: "Sign-up wave",
              bannedByUserId: "user_olivia",
              via: "ops",
              bannedAt: "2026-12-02T16:42:00.000Z",
            },
          ],
          total: listTruncated ? 60 : 1,
          truncated: listTruncated,
          nextCursor: null,
        },
      },
    };
  }
  if (auth !== `Bearer ${REQUESTER_KEY}`)
    return { status: 401, payload: { error: "unauthorized" } };
  if (req.method === "POST" && url === "/api/staff-access/requests") {
    requests.push(JSON.parse(body) as Record<string, unknown>);
    return {
      status: 201,
      payload: {
        requestId: "req_ban",
        approvalUrl: `${endpoint}/ops/agents/approve/req_ban`,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    };
  }
  if (url === "/api/staff-access/requests/req_ban/redeem") {
    return { status: 200, payload: { opsToken: OPS_TOKEN } };
  }
  if (url === "/api/staff-access/requests/req_ban/end") {
    return { status: 200, payload: { ended: true } };
  }
  if (url === "/api/staff-access/requests/req_ban") {
    return { status: 200, payload: { status: "approved" } };
  }
  return { status: 404, payload: { error: "not_found" } };
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      const { status, payload } = route({ req, body });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 30_000);

afterAll(async () => {
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
});

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-ban-state-"));
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-ban-work-"));
  requests = [];
  banCall = null;
  functionCall = null;
  calls = 0;
  listTruncated = false;
  listed = [];
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe("langwatch ops ban-domain", () => {
  /** @scenario "The CLI asks one approval naming the domains and bans them" */
  it("asks one approval naming both domains, then bans exactly them on its ops token", async () => {
    const result = await run([
      "ops",
      "ban-domain",
      "a.example",
      "B.example",
      "--reason",
      "Sign-up wave",
    ]);

    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([
      expect.objectContaining({
        scopes: ["signup:ban-domain"],
        bannedDomains: ["a.example", "b.example"],
        reason: "Sign-up wave",
      }),
    ]);
    expect(requests[0]).not.toHaveProperty("organization");
    expect(result.stderr).toContain(`${endpoint}/ops/agents/approve/req_ban`);
    expect(banCall).toEqual({
      auth: `Bearer ${OPS_TOKEN}`,
      body: { domains: ["a.example", "b.example"] },
    });
    expect(result.stdout).toContain("Banned: a.example, b.example");
    expect(result.stdout).not.toContain(OPS_TOKEN);
  });

  /** @scenario "The CLI says which signed domains were already banned" */
  it("prints what it banned and what was already banned, and only that when none was new", async () => {
    listed = ["a.example"];
    const some = await run(["ops", "ban-domain", "a.example", "b.example", "--reason", "Wave"]);
    expect(some.exitCode).toBe(0);
    expect(some.stdout).toContain("Banned: b.example");
    expect(some.stdout).toContain("Already banned, left as it was: a.example");

    listed = ["a.example", "b.example"];
    const none = await run(["ops", "ban-domain", "a.example", "b.example", "--reason", "Wave"]);
    expect(none.exitCode).toBe(0);
    expect(none.stdout).not.toContain("Banned:");
    expect(none.stdout).toContain("Already banned, left as it was: a.example, b.example");
  });

  /** @scenario "The CLI refuses a ban-domain with no reason or no domain before asking" */
  it("refuses a run without a reason, or without a domain, before asking anyone", async () => {
    const noReason = await run(["ops", "ban-domain", "a.example"]);
    const noDomain = await run(["ops", "ban-domain", "--reason", "Sign-up wave"]);

    expect(noReason.exitCode).not.toBe(0);
    expect(noDomain.exitCode).not.toBe(0);
    expect(requests).toEqual([]);
    expect(banCall).toBeNull();
  });
});

const writeReadSession = () =>
  fs.writeFileSync(
    path.join(stateDir, "ops-session.json"),
    JSON.stringify({
      version: 1,
      endpoint,
      requestId: "req_read",
      opsToken: READ_TOKEN,
      projects: [],
      scopes: ["ops:read"],
      functions: ["signup.banned_domains"],
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      createdAt: new Date().toISOString(),
    }),
    { mode: 0o600 },
  );

describe("langwatch ops banned-domains", () => {
  /** @scenario "The CLI lists the banned domains through the ops session" */
  it("prints each banned domain with who, when and how, on the live ops session", async () => {
    writeReadSession();

    const result = await run(["ops", "banned-domains"]);

    expect(result.exitCode).toBe(0);
    expect(functionCall).toEqual({ auth: `Bearer ${READ_TOKEN}`, name: "signup.banned_domains" });
    expect(result.stdout).toContain("spam-one.example");
    expect(result.stdout).toContain("user_olivia");
    expect(result.stdout).toContain("ops screen");
    expect(result.stdout).not.toContain("Showing");
  });

  /** @scenario "The CLI says when the banned list it printed is not complete" */
  it("says how many of how many it showed when the page is truncated", async () => {
    writeReadSession();
    listTruncated = true;

    const result = await run(["ops", "banned-domains"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Showing 1 of 60. The Ops screen lists them all.");
  });
});

describe("langwatch ops unban-domain", () => {
  /** @scenario "The CLI refuses to unban for an agent" */
  it("fails, points to the Ops screen and calls no server", async () => {
    const result = await run(["ops", "unban-domain", "spam-one.example"]);

    expect(result.exitCode).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("Unban from the Ops screen");
    expect(calls).toBe(0);
  });
});
