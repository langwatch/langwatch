/**
 * `langwatch ops feature-flag-rule` end to end against the REAL built CLI and a local HTTP server
 * faking the staff-access routes (ADR-222).
 * @see modules/staff-access/specs/staff-access-feature-flag-rule.feature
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
const OPS_TOKEN = "lwsa_flaglookup_flagsecret";

let server: http.Server;
let endpoint = "";
let stateDir: string;
let workDir: string;
let requests: Record<string, unknown>[] = [];
let ruleCall: { auth: string; body: Record<string, unknown> } | null = null;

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
  if (req.method === "POST" && url === "/api/staff-access/ops/feature-flag-rules") {
    ruleCall = { auth, body: JSON.parse(body) as Record<string, unknown> };
    return {
      status: 200,
      payload: { ...ruleCall.body, rulesBefore: 1, rulesAfter: 3 },
    };
  }
  if (auth !== `Bearer ${REQUESTER_KEY}`)
    return { status: 401, payload: { error: "unauthorized" } };
  if (req.method === "POST" && url === "/api/staff-access/requests") {
    requests.push(JSON.parse(body) as Record<string, unknown>);
    return {
      status: 201,
      payload: {
        requestId: "req_flag",
        approvalUrl: `${endpoint}/ops/agents/approve/req_flag`,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    };
  }
  if (url === "/api/staff-access/requests/req_flag/redeem") {
    return { status: 200, payload: { opsToken: OPS_TOKEN } };
  }
  if (url === "/api/staff-access/requests/req_flag/end") {
    return { status: 200, payload: { ended: true } };
  }
  if (url === "/api/staff-access/requests/req_flag") {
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
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-flag-state-"));
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-ops-flag-work-"));
  requests = [];
  ruleCall = null;
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe("langwatch ops feature-flag-rule", () => {
  /** @scenario "The CLI asks one approval naming the rule and writes it" */
  it("asks one approval naming the flag, on and both organizations, then writes exactly that", async () => {
    const result = await run([
      "ops",
      "feature-flag-rule",
      "release_pii_redaction_model_free",
      "--on",
      "--org",
      "org_acme",
      "org_globex",
      "--reason",
      "Free PII model",
    ]);

    expect(result.exitCode).toBe(0);
    const rule = {
      flagKey: "release_pii_redaction_model_free",
      enabled: true,
      organizationIds: ["org_acme", "org_globex"],
    };
    expect(requests).toEqual([
      expect.objectContaining({
        scopes: ["platform:feature-flag-rule"],
        featureFlagRule: rule,
        reason: "Free PII model",
      }),
    ]);
    expect(result.stderr).toContain(`${endpoint}/ops/agents/approve/req_flag`);
    expect(ruleCall).toEqual({ auth: `Bearer ${OPS_TOKEN}`, body: rule });
    expect(result.stdout).toContain(
      "release_pii_redaction_model_free is on for: org_acme, org_globex",
    );
    expect(result.stdout).not.toContain(OPS_TOKEN);
  });

  /** @scenario "The CLI refuses a feature flag rule with no reason, no value or no organization before asking" */
  it("refuses a run without a reason, a value or an organization before asking anyone", async () => {
    const flag = "release_pii_redaction_model_free";
    const runs = await Promise.all([
      run(["ops", "feature-flag-rule", flag, "--on", "--org", "org_acme"]),
      run(["ops", "feature-flag-rule", flag, "--org", "org_acme", "--reason", "Why"]),
      run([
        "ops",
        "feature-flag-rule",
        flag,
        "--on",
        "--off",
        "--org",
        "org_acme",
        "--reason",
        "Why",
      ]),
      run(["ops", "feature-flag-rule", flag, "--on", "--reason", "Why"]),
    ]);

    for (const result of runs) expect(result.exitCode).not.toBe(0);
    expect(requests).toEqual([]);
    expect(ruleCall).toBeNull();
  });
});
