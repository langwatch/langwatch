/**
 * The time-boxed operator lease through the REAL built CLI and a local HTTP server faking the
 * staff-access routes: the lease request, then suspend and ban-domain on the lease's ops token.
 * @see modules/staff-access/specs/staff-access-lease.feature
 */
import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AGENT_MODE_ENV_VARS } from "../../utils/output";

const CLI_PATH = path.resolve(__dirname, "../../../../dist/cli/index.js");
const REQUESTER_KEY = "lwsr_lease01_requestersecret";
const LEASE_TOKEN = "lwsa_leaseholder_leasesecret";
const ONE_WRITE_TOKEN = "lwsa_onewrite_onewritesecret";

let server: http.Server;
let endpoint = "";
let stateDir: string;
let workDir: string;
let calls: { method: string; url: string; auth: string; body: Record<string, unknown> }[] = [];
let codeChallenge = "";
let banAnswer: unknown = {};

const sessionFile = () => path.join(stateDir, "ops-session.json");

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

const writeLease = (extra: Record<string, unknown> = {}) => {
  fs.writeFileSync(
    sessionFile(),
    JSON.stringify({
      version: 1,
      endpoint,
      requestId: "req_lease",
      opsToken: LEASE_TOKEN,
      projects: [],
      scopes: ["ops:lease"],
      functions: ["signups.recent", "signup.banned_domains", "users.find"],
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      createdAt: new Date().toISOString(),
      ...extra,
    }),
    { mode: 0o600 },
  );
};

const suspendedSam = {
  suspension: {
    userId: "user_sam",
    userEmail: "sam@a.example",
    status: "active",
    failedSteps: [],
    needsHuman: [],
  },
  changed: { memberships: 1 },
};

const route = ({ req, body }: { req: http.IncomingMessage; body: string }) => {
  const url = req.url ?? "";
  const method = req.method ?? "";
  const auth = req.headers.authorization ?? "";
  const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
  calls.push({ method, url, auth, body: parsed });
  if (leaseGone && auth === `Bearer ${LEASE_TOKEN}`) {
    return { status: 404, payload: { code: "not_found", message: "Not found" } };
  }
  if (method === "POST" && url === "/api/staff-access/ops/suspensions") {
    const ids = parsed.userIds as string[];
    return {
      status: 200,
      payload: {
        outcomes: ids.map((userId) => ({
          userId,
          outcome: "suspended",
          result: suspendedSam,
        })),
      },
    };
  }
  if (method === "POST" && url === "/api/staff-access/ops/banned-email-domains") {
    return { status: 200, payload: banAnswer };
  }
  if (method === "POST" && url === "/api/staff-access/requests") {
    codeChallenge = String(parsed.codeChallenge);
    return {
      status: 201,
      payload: {
        requestId: "req_1",
        approvalUrl: `${endpoint}/ops/agents/approve/req_1`,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    };
  }
  if (url === "/api/staff-access/requests/req_1/redeem") {
    const { codeVerifier } = parsed as { codeVerifier: string };
    const derived = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
    if (derived !== codeChallenge) return { status: 400, payload: { error: "bad verifier" } };
    const lease = leaseRequested;
    return {
      status: 200,
      payload: lease
        ? {
            opsToken: LEASE_TOKEN,
            scopes: ["ops:lease"],
            functions: ["signups.recent", "signup.banned_domains", "users.find"],
            expiresAt: new Date(Date.now() + 14_400_000).toISOString(),
          }
        : {
            opsToken: ONE_WRITE_TOKEN,
            scopes: ["account:suspend"],
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          },
    };
  }
  if (url === "/api/staff-access/requests/req_1") {
    return { status: 200, payload: { status: "approved" } };
  }
  if (url === "/api/staff-access/functions") return { status: 200, payload: { items: [] } };
  return { status: 404, payload: { error: "not_found" } };
};

let leaseRequested = false;
let leaseGone = false;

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
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-lease-state-"));
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-lease-work-"));
  calls = [];
  leaseRequested = false;
  leaseGone = false;
  banAnswer = { banned: [{ domain: "a.example" }], alreadyBanned: [], refused: [] };
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(workDir, { recursive: true, force: true });
});

const leaseRequest = (...extra: string[]) =>
  run([
    "ops",
    "access",
    "request",
    "--scope",
    "ops:lease",
    "--reason",
    "review recent sign-ups",
    "--wait",
    "-o",
    "json",
    ...extra,
  ]);

const requestsPosted = () =>
  calls.filter((call) => call.method === "POST" && call.url === "/api/staff-access/requests");
const endCalls = () => calls.filter((call) => call.url.endsWith("/end"));

describe("langwatch ops access request --duration", () => {
  /** @scenario "The CLI asks for a lease with a duration" */
  it("asks for 240 minutes with the lease's read functions and keeps the lease in the session file", async () => {
    leaseRequested = true;
    const result = await leaseRequest("--duration", "4h");

    expect(result.exitCode).toBe(0);
    expect(requestsPosted()).toHaveLength(1);
    expect(requestsPosted()[0]?.body).toMatchObject({
      scopes: ["ops:lease"],
      leaseMinutes: 240,
      functions: ["signups.recent", "signup.banned_domains", "users.find"],
    });
    const stored = JSON.parse(fs.readFileSync(sessionFile(), "utf8")) as Record<string, unknown>;
    expect(stored).toMatchObject({ scopes: ["ops:lease"], opsToken: LEASE_TOKEN });
    expect(fs.statSync(sessionFile()).mode & 0o777).toBe(0o600);
    expect(result.stdout).not.toContain(LEASE_TOKEN);
  });

  /** @scenario "The CLI asks for a lease with a duration" */
  it("accepts a combined 1h30m duration", async () => {
    leaseRequested = true;
    const result = await leaseRequest("--duration", "1h30m");
    expect(result.exitCode).toBe(0);
    expect(requestsPosted()[0]?.body).toMatchObject({ leaseMinutes: 90 });
  });

  /** @scenario "The CLI asks for a lease with a duration" */
  it.each(["30m", "9h", "abc", "0h", "1.5h"])(
    "refuses --duration %s before any request is made",
    async (duration) => {
      const result = await leaseRequest("--duration", duration);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain("--duration");
      expect(calls).toEqual([]);
    },
  );

  /** @scenario "The CLI asks for a lease with a duration" */
  it("refuses --duration with any other scope before any request is made", async () => {
    const result = await run([
      "ops",
      "access",
      "request",
      "--scope",
      "ops:read",
      "--reason",
      "look around",
      "--duration",
      "4h",
    ]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("ops:lease");
    expect(calls).toEqual([]);
  });
});

describe("langwatch ops suspend and ban-domain on a live lease", () => {
  /** @scenario "The CLI suspends and bans on a live lease without a new approval" */
  it("suspends on the lease token with no approval request and no end", async () => {
    writeLease();
    const result = await run(["ops", "suspend", "user_sam", "user_kim", "--format", "json"]);

    expect(result.exitCode).toBe(0);
    expect(calls).toEqual([
      {
        method: "POST",
        url: "/api/staff-access/ops/suspensions",
        auth: `Bearer ${LEASE_TOKEN}`,
        body: { userIds: ["user_sam", "user_kim"] },
      },
    ]);
    expect(endCalls()).toEqual([]);
    expect(fs.existsSync(sessionFile())).toBe(true);
  });

  /** @scenario "The CLI suspends and bans on a live lease without a new approval" */
  it("notes on stderr that the lease's reason is what is recorded when --reason is given", async () => {
    writeLease();
    for (const args of [
      ["ops", "suspend", "user_sam", "--reason", "my own words"],
      ["ops", "ban-domain", "a.example", "--reason", "my own words"],
    ]) {
      const result = await run(args);
      expect(result.exitCode, args.join(" ")).toBe(0);
      expect(result.stderr, args.join(" ")).toContain("lease's reason");
    }
    expect(calls.map(({ body }) => body.reason)).toEqual([undefined, undefined]);
  });

  /** @scenario "A revoked lease writes nothing" */
  it("forgets a lease the platform no longer accepts and says how to go on", async () => {
    writeLease();
    leaseGone = true;
    for (const args of [
      ["ops", "suspend", "user_sam"],
      ["ops", "ban-domain", "a.example"],
    ]) {
      writeLease();
      const result = await run(args);
      expect(result.exitCode, args.join(" ")).not.toBe(0);
      expect(result.stderr, args.join(" ")).toContain("revoked or ended");
      expect(fs.existsSync(sessionFile()), args.join(" ")).toBe(false);
    }
    expect(requestsPosted()).toEqual([]);
  });

  /** @scenario "The CLI suspends and bans on a live lease without a new approval" */
  it("refuses more than 10 ids per call and says to split", async () => {
    writeLease();
    const ids = Array.from({ length: 11 }, (_, index) => `user_${index}`);
    const result = await run(["ops", "suspend", ...ids]);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("split");
    expect(calls).toEqual([]);
  });

  /** @scenario "The CLI suspends and bans on a live lease without a new approval" */
  it("bans on the lease token with no approval request and no end", async () => {
    writeLease();
    const result = await run(["ops", "ban-domain", "a.example", "--format", "json"]);

    expect(result.exitCode).toBe(0);
    expect(calls).toEqual([
      {
        method: "POST",
        url: "/api/staff-access/ops/banned-email-domains",
        auth: `Bearer ${LEASE_TOKEN}`,
        body: { domains: ["a.example"] },
      },
    ]);
    expect(endCalls()).toEqual([]);
  });

  /** @scenario "The CLI suspends and bans on a live lease without a new approval" */
  it("prints each refused domain with its code and exits 1", async () => {
    writeLease();
    banAnswer = {
      banned: [{ domain: "a.example" }],
      alreadyBanned: [],
      refused: [
        {
          domain: "acme.example",
          code: "staff_lease_domain_in_use",
          message: "An account on this domain is in use.",
        },
      ],
    };
    const result = await run(["ops", "ban-domain", "a.example", "acme.example"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("acme.example");
    expect(result.stdout).toContain("staff_lease_domain_in_use");
    expect(result.stdout).toContain("An account on this domain is in use.");
  });

  /** @scenario "The CLI suspends and bans on a live lease without a new approval" */
  it("treats an answer without refused as none refused", async () => {
    writeLease();
    banAnswer = { banned: [{ domain: "a.example" }], alreadyBanned: [] };
    const result = await run(["ops", "ban-domain", "a.example"]);
    expect(result.exitCode).toBe(0);
  });

  /** @scenario "The CLI suspends and bans on a live lease without a new approval" */
  it("refuses more than 10 domains per call", async () => {
    writeLease();
    const domains = Array.from({ length: 11 }, (_, index) => `d${index}.example`);
    const result = await run(["ops", "ban-domain", ...domains]);
    expect(result.exitCode).not.toBe(0);
    expect(calls).toEqual([]);
  });

  /** @scenario "The CLI suspends and bans on a live lease without a new approval" */
  it("asks the one-write approval when the session holds no lease", async () => {
    writeLease({ scopes: ["ops:read"] });
    const result = await run(["ops", "suspend", "user_sam", "--reason", "needs a look"]);
    expect(result.exitCode).toBe(0);
    expect(requestsPosted()).toHaveLength(1);
    expect(calls.find((call) => call.url.endsWith("/suspensions"))?.auth).toBe(
      `Bearer ${ONE_WRITE_TOKEN}`,
    );
  });

  /** @scenario "The CLI suspends and bans on a live lease without a new approval" */
  it("asks the one-write approval when the lease has expired", async () => {
    writeLease({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
    const result = await run(["ops", "suspend", "user_sam", "--reason", "needs a look"]);
    expect(result.exitCode).toBe(0);
    expect(requestsPosted()).toHaveLength(1);
  });
});
