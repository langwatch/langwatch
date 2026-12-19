/**
 * `langwatch ops suspend` end to end against the REAL built CLI and a local HTTP server faking
 * the staff-access routes: one approval naming the person, then the suspension on its ops token.
 * @see modules/staff-access/specs/staff-access-suspend.feature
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
const OPS_TOKEN = "lwsa_suspendlookup_suspendsecret";

let server: http.Server;
let endpoint = "";
let stateDir: string;
let workDir: string;
let requests: Record<string, unknown>[] = [];
let suspendCall: { auth: string; body: Record<string, unknown> } | null = null;
let ended: string[] = [];
let decision = "approved";
let suspendStatus = 200;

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

const suspendedSam = {
  suspension: {
    id: "suspension_1",
    userId: "user_sam",
    userEmail: "sam@example.test",
    status: "active",
    reason: "suspend an abusive account",
    actor: { kind: "agent" },
    failedSteps: [],
    counts: {},
    needsHuman: [{ organizationId: "org_team", organizationName: "Team org" }],
  },
  changed: {
    accountRetired: true,
    memberships: 1,
    apiKeys: 2,
    virtualKeys: 1,
    triggers: 3,
    runners: 1,
    runnersConfigured: true,
  },
};

const suspended = {
  outcomes: [{ userId: "user_sam", outcome: "suspended", result: suspendedSam }],
};

let suspendAnswer: unknown = suspended;

const route = ({ req, body }: { req: http.IncomingMessage; body: string }) => {
  const url = req.url ?? "";
  const auth = req.headers.authorization ?? "";
  if (req.method === "POST" && url === "/api/staff-access/ops/suspensions") {
    suspendCall = { auth, body: JSON.parse(body) as Record<string, unknown> };
    return suspendStatus === 200
      ? { status: 200, payload: suspendAnswer }
      : { status: suspendStatus, payload: { code: "internal" } };
  }
  if (auth !== `Bearer ${REQUESTER_KEY}`)
    return { status: 401, payload: { error: "unauthorized" } };
  if (req.method === "POST" && url === "/api/staff-access/requests") {
    requests.push(JSON.parse(body) as Record<string, unknown>);
    return {
      status: 201,
      payload: {
        requestId: "req_suspend",
        approvalUrl: `${endpoint}/ops/agents/approve/req_suspend`,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    };
  }
  if (url === "/api/staff-access/requests/req_suspend/redeem") {
    return { status: 200, payload: { opsToken: OPS_TOKEN } };
  }
  if (url === "/api/staff-access/requests/req_suspend/end") {
    ended.push("req_suspend");
    return { status: 200, payload: { status: "revoked" } };
  }
  if (url === "/api/staff-access/requests/req_suspend") {
    return { status: 200, payload: { status: decision } };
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
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-suspend-state-"));
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-suspend-work-"));
  requests = [];
  suspendCall = null;
  ended = [];
  decision = "approved";
  suspendStatus = 200;
  suspendAnswer = suspended;
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe("langwatch ops suspend", () => {
  /** @scenario "An approved agent suspends the person the passkey signed" */
  it("asks one approval naming the person, then suspends them on its ops token", async () => {
    const result = await run([
      "ops",
      "suspend",
      "user_sam",
      "--reason",
      "suspend an abusive account",
      "--format",
      "json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([
      expect.objectContaining({
        scopes: ["account:suspend"],
        subjectUserIds: ["user_sam"],
        reason: "suspend an abusive account",
      }),
    ]);
    expect(requests[0]).not.toHaveProperty("organization");
    expect(result.stderr).toContain(`${endpoint}/ops/agents/approve/req_suspend`);
    expect(suspendCall).toEqual({ auth: `Bearer ${OPS_TOKEN}`, body: { userIds: ["user_sam"] } });
    expect(JSON.parse(result.stdout)).toMatchObject({
      outcomes: [
        { userId: "user_sam", outcome: "suspended", result: { suspension: { status: "active" } } },
      ],
    });
    expect(result.stdout).not.toContain(OPS_TOKEN);
  });

  /** @scenario "The CLI says a suspension is not complete by its exit status" */
  it("prints the answer and exits non-zero when a step failed", async () => {
    suspendAnswer = {
      outcomes: [
        {
          userId: "user_sam",
          outcome: "suspended",
          result: {
            ...suspendedSam,
            suspension: {
              ...suspendedSam.suspension,
              status: "suspending",
              failedSteps: ["virtual_keys"],
            },
          },
        },
      ],
    };

    const result = await run([
      "ops",
      "suspend",
      "user_sam",
      "--reason",
      "suspend an abusive account",
      "--format",
      "json",
    ]);

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      outcomes: [{ result: { suspension: { failedSteps: ["virtual_keys"] } } }],
    });
  });

  /** @scenario "The CLI never reports a suspension a lift took back as done" */
  it("says a suspension a lift took back was lifted, and exits non-zero", async () => {
    suspendAnswer = {
      outcomes: [
        {
          userId: "user_sam",
          outcome: "suspended",
          result: {
            ...suspendedSam,
            suspension: { ...suspendedSam.suspension, status: "lifted", failedSteps: [] },
          },
        },
      ],
    };

    const table = await run([
      "ops",
      "suspend",
      "user_sam",
      "--reason",
      "suspend an abusive account",
      "--format",
      "table",
    ]);

    expect(table.exitCode).toBe(1);
    expect(table.stdout).toContain("Lifted before it finished");
  });

  /** @scenario "An approved agent suspends every person the passkey signed in one call" */
  it("asks one approval naming several people and suspends them in one call", async () => {
    const result = await run([
      "ops",
      "suspend",
      "user_sam",
      "user_tom",
      "user_sam",
      "--reason",
      "suspend abusive accounts",
      "--format",
      "json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([
      expect.objectContaining({ subjectUserIds: ["user_sam", "user_tom"] }),
    ]);
    expect(suspendCall?.body).toEqual({ userIds: ["user_sam", "user_tom"] });
  });

  it("refuses more than 25 people before asking anyone", async () => {
    const people = Array.from({ length: 26 }, (_, i) => `user_${i}`);
    const result = await run(["ops", "suspend", ...people, "--reason", "abuse"]);

    expect(result.exitCode).not.toBe(0);
    expect(requests).toEqual([]);
  });

  /** @scenario "An unapproved agent call is refused" */
  it("never calls the suspension when the approver denies the request", async () => {
    decision = "denied";
    const result = await run(["ops", "suspend", "user_sam", "--reason", "abuse"]);

    expect(result.exitCode).not.toBe(0);
    expect(suspendCall).toBeNull();
  });

  it("refuses a run without a reason before asking anyone", async () => {
    const result = await run(["ops", "suspend", "user_sam"]);

    expect(result.exitCode).not.toBe(0);
    expect(requests).toEqual([]);
  });

  it("ends the session when the suspension call fails", async () => {
    suspendStatus = 500;
    const result = await run(["ops", "suspend", "user_sam", "--reason", "abuse"]);

    expect(result.exitCode).not.toBe(0);
    expect(ended).toEqual(["req_suspend"]);
  });
});
