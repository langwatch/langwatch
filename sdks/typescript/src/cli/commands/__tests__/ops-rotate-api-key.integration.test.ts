/**
 * `langwatch ops rotate-api-key` and `revoke-api-key` end to end against the REAL built CLI and
 * a local HTTP server faking the staff-access routes (ADR-220).
 * @see modules/staff-access/specs/staff-access-api-key-rotate.feature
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
const OPS_TOKEN = "lwsa_rotlookup_rotsecret";
const NEW_SECRET = "sk-lw-newlookup_newsecret";

let server: http.Server;
let endpoint = "";
let stateDir: string;
let workDir: string;
let requests: Record<string, unknown>[] = [];
let writeCall: { auth: string; body: Record<string, unknown> } | null = null;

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

const route = ({ req, body }: { req: http.IncomingMessage; body: string }) => {
  const url = req.url ?? "";
  const auth = req.headers.authorization ?? "";
  if (req.method === "POST" && url === "/api/staff-access/ops/api-key-rotations") {
    writeCall = { auth, body: JSON.parse(body) as Record<string, unknown> };
    const action = writeCall.body.action as "rotate" | "revoke";
    return {
      status: 200,
      payload: {
        apiKeyId: writeCall.body.apiKeyId,
        apiKeyName: "Mirror egress",
        action,
        token: action === "rotate" ? NEW_SECRET : null,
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
        requestId: "req_key",
        approvalUrl: `${endpoint}/ops/agents/approve/req_key`,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    };
  }
  if (url === "/api/staff-access/requests/req_key/redeem") {
    return { status: 200, payload: { opsToken: OPS_TOKEN } };
  }
  if (url === "/api/staff-access/requests/req_key/end") {
    return { status: 200, payload: { ended: true } };
  }
  if (url === "/api/staff-access/requests/req_key") {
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
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-key-state-"));
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-key-work-"));
  requests = [];
  writeCall = null;
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe("langwatch ops rotate-api-key", () => {
  /** @scenario "The CLI asks one approval naming the key and prints the new secret once" */
  it("asks one approval naming the key, then rotates it and prints the new secret once", async () => {
    const result = await run([
      "ops",
      "rotate-api-key",
      "key_mirror",
      "--org",
      "acme",
      "--reason",
      "Leaked key",
    ]);

    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([
      expect.objectContaining({
        scopes: ["api-key:rotate"],
        organization: "acme",
        apiKeyAction: { apiKeyId: "key_mirror", action: "rotate" },
        reason: "Leaked key",
      }),
    ]);
    expect(result.stderr).toContain(`${endpoint}/ops/agents/approve/req_key`);
    expect(writeCall).toEqual({
      auth: `Bearer ${OPS_TOKEN}`,
      body: { apiKeyId: "key_mirror", action: "rotate" },
    });
    expect(result.stdout).toContain("Rotated Mirror egress (key_mirror)");
    expect(result.stdout.split(NEW_SECRET)).toHaveLength(2);
    expect(result.stdout).not.toContain(OPS_TOKEN);
    expect(fs.readdirSync(stateDir).join("\n")).not.toContain("ops-session");
  });

  /** @scenario "The CLI refuses a rotation with no reason, no organization or no key before asking" */
  it("refuses a run without a key, an organization or a reason before asking anyone", async () => {
    const runs = await Promise.all([
      run(["ops", "rotate-api-key", "--org", "acme", "--reason", "Leaked key"]),
      run(["ops", "rotate-api-key", "key_mirror", "--reason", "Leaked key"]),
      run(["ops", "rotate-api-key", "key_mirror", "--org", "acme"]),
    ]);

    for (const result of runs) expect(result.exitCode).not.toBe(0);
    expect(requests).toEqual([]);
    expect(writeCall).toBeNull();
  });
});

describe("langwatch ops revoke-api-key", () => {
  /** @scenario "The CLI revokes a key through the same approval" */
  it("asks one approval naming the key and revoke, then prints it revoked and no secret", async () => {
    const result = await run([
      "ops",
      "revoke-api-key",
      "key_mirror",
      "--org",
      "acme",
      "--reason",
      "Leaked key",
    ]);

    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([
      expect.objectContaining({
        scopes: ["api-key:rotate"],
        apiKeyAction: { apiKeyId: "key_mirror", action: "revoke" },
      }),
    ]);
    expect(writeCall?.body).toEqual({ apiKeyId: "key_mirror", action: "revoke" });
    expect(result.stdout).toContain("Revoked Mirror egress (key_mirror)");
    expect(result.stdout).not.toContain(NEW_SECRET);
  });
});
