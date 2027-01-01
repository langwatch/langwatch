/** @vitest-environment node */
// An API key made in Settings as the MCP bearer, through the real endpoint and the real lookup over
// the api-key module's one resolver (issue 11024): one project opens, several must be named.
import { createServer, type IncomingMessage, type Server } from "node:http";

import type { ApiKeyApi, ResolvedApiKeyCredential } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { GovernanceRestApi } from "@langwatch/enterprise-governance-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectIdentity } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it } from "vitest";

import { MemoryMcpOAuthClientRepository } from "../../repositories/memory/memory.mcp-oauth-client.repository.ts";
import { MemoryMcpSessionRepository } from "../../repositories/memory/memory.mcp-session.repository.ts";
import { RedisMcpOAuthTokenRepository } from "../../repositories/redis/redis.mcp-oauth-token.repository.ts";
import type { AuthzMcpSessionGrantService } from "../../services/authz-mcp-session-grant.service.ts";
import { type McpHandler, McpEndpointService } from "../../services/mcp-endpoint.service.ts";
import { ProjectMcpProjectLookupService } from "../../services/project-mcp-project-lookup.service.ts";
import type { ResolvedMcpClientAddressService } from "../../services/resolved-mcp-client-address.service.ts";
import { FakeCliSessions } from "./support/fake-cli-sessions.ts";

const body = (seed: string) => `${seed.repeat(16).slice(0, 16)}_${seed.repeat(48).slice(0, 48)}`;
const ONE_PROJECT_KEY = `sk-lw-${body("a")}`;
const PERSONAL_KEY = `sk-lw-${body("p")}`;
const SEVERAL_PROJECTS_KEY = `sk-lw-${body("s")}`;
const REVOKED_KEY = `sk-lw-${body("r")}`;
const LEGACY_KEY = "sk-lw-legacyprojectkeyofshared0000";

function project(id: string, isPersonal = false): ProjectIdentity {
  return {
    id,
    name: `ACME ${id}`,
    slug: id,
    teamId: "team-1",
    organizationId: "org-1",
    isPersonal,
    ownerUserId: isPersonal ? "olive" : null,
    kind: "application",
  };
}

function apiKey(identity: ProjectIdentity): ResolvedApiKeyCredential {
  return {
    type: "apiKey",
    apiKeyId: `key-${identity.id}`,
    userId: "olive",
    organizationId: "org-1",
    ingestSourceType: null,
    ingestionTemplateId: null,
    project: identity,
  };
}

const revoked = new Set<string>();

/** As the api-key module resolves each key: a revoked one resolves nothing, as an unknown one. */
function findResolvedToken({ token, projectId }: { token: string; projectId?: string | null }) {
  if (revoked.has(token)) return Promise.resolve(null);
  if (token === LEGACY_KEY) {
    return Promise.resolve({ type: "legacyProjectKey" as const, project: project("shared") });
  }
  if (token === ONE_PROJECT_KEY && (!projectId || projectId === "shared")) {
    return Promise.resolve(apiKey(project("shared")));
  }
  if (token === PERSONAL_KEY) return Promise.resolve(apiKey(project("personal", true)));
  if (token === SEVERAL_PROJECTS_KEY && (projectId === "shared" || projectId === "support")) {
    return Promise.resolve(apiKey(project(projectId)));
  }
  return Promise.resolve(null);
}

class GrantHolds implements Pick<AuthzMcpSessionGrantService, "stillGranted"> {
  stillGranted(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

class LoopbackAddress implements Pick<ResolvedMcpClientAddressService, "clientIp"> {
  clientIp(request: IncomingMessage): string {
    return request.socket.remoteAddress ?? "127.0.0.1";
  }
}

const open: { handler: McpHandler; server: Server }[] = [];
const used: string[] = [];

afterEach(async () => {
  used.length = 0;
  revoked.clear();
  for (const { handler, server } of open.splice(0)) {
    await handler.closeAllSessions();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function endpoint({
  sessionRecords = MemoryMcpSessionRepository.create(),
  sessionTools,
}: {
  sessionRecords?: MemoryMcpSessionRepository;
  sessionTools?: Pick<GovernanceRestApi, "registerMcpTools">;
} = {}): Promise<string> {
  const keys = ProjectMcpProjectLookupService.create({
    apiKeys: createApiFixture<ApiKeyApi>({
      findResolvedToken,
      resolveOrganizationToken: async ({ token }) =>
        token === SEVERAL_PROJECTS_KEY && !revoked.has(token)
          ? {
              ok: true,
              resolved: {
                type: "apiKey-org",
                apiKeyId: "key-several",
                userId: "olive",
                organizationId: "org-1",
              },
            }
          : { ok: false, reason: "unusable_credential" },
      getOrgProjects: async () => [
        { id: "shared", name: "ACME shared", teamId: "team-1" },
        { id: "support", name: "ACME support", teamId: "team-1" },
        { id: "elsewhere", name: "ACME elsewhere", teamId: "team-1" },
      ],
      markUsed: ({ id }) => void used.push(id),
    }),
    authorization: createApiFixture<AuthzApi>({
      findClosedPersonalProjects: async () => new Set<string>(),
    }),
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
  const handler = McpEndpointService.create({
    sessionRecords,
    ...(sessionTools ? { sessionTools } : {}),
    oauthTokenRecords: RedisMcpOAuthTokenRepository.create({ redis: null }),
    oauthClients: MemoryMcpOAuthClientRepository.create(),
    projects: keys,
    grants: new GrantHolds(),
    cliSessions: new FakeCliSessions(),
    address: new LoopbackAddress(),
    baseHost: "https://app.langwatch.ai",
  });
  const server = createServer((req, res) => handler.handleRequest(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push({ handler, server });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return `http://127.0.0.1:${port}`;
}

async function initialize(
  url: string,
  { key, projectId }: { key: string; projectId?: string },
): Promise<{ response: Response; json: Record<string, unknown> | undefined }> {
  const response = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${key}`,
      ...(projectId ? { "x-project-id": projectId } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "api-key", version: "1.0.0" },
      },
    }),
  });
  const text = await response.text();
  const isJson = response.headers.get("content-type")?.includes("application/json");

  return { response, json: isJson ? (JSON.parse(text) as Record<string, unknown>) : undefined };
}

/** One request on an open session, as a client sends tools/list. */
async function listTools(
  url: string,
  {
    key,
    sessionId,
    projectId,
    requestId = 2,
  }: { key: string; sessionId: string; projectId?: string; requestId?: number },
): Promise<{ status: number; json: Record<string, unknown> | undefined }> {
  const response = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${key}`,
      "mcp-session-id": sessionId,
      "mcp-protocol-version": "2025-03-26",
      ...(projectId ? { "x-project-id": projectId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method: "tools/list", params: {} }),
  });
  const text = await response.text();
  const isJson = response.headers.get("content-type")?.includes("application/json");
  return {
    status: response.status,
    json: isJson && text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
  };
}

describe("given an API key made in Settings as the MCP bearer", () => {
  describe("when the key is bound to one shared project", () => {
    /** @scenario "An API key bound to one project opens a hosted MCP session for that project" */
    it("opens a session and marks the key used", async () => {
      const { response } = await initialize(await endpoint(), { key: ONE_PROJECT_KEY });

      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBeTruthy();
      expect(used).toEqual(["key-shared"]);
    });
  });

  describe("when the key belongs to its owner's personal project", () => {
    /** @scenario "A personal project's API key opens a hosted MCP session" */
    it("opens a session", async () => {
      const { response } = await initialize(await endpoint(), { key: PERSONAL_KEY });

      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBeTruthy();
    });
  });

  describe("when the key reaches several projects", () => {
    /** @scenario "An API key reaching several projects is told how to name one" */
    it("is answered 400 project_required with the projects it reaches, and no session", async () => {
      const { response, json } = await initialize(await endpoint(), { key: SEVERAL_PROJECTS_KEY });

      expect(response.status).toBe(400);
      expect(json).toMatchObject({
        code: "project_required",
        projects: [
          { id: "shared", name: "ACME shared" },
          { id: "support", name: "ACME support" },
        ],
      });
      expect(response.headers.get("mcp-session-id")).toBeNull();
    });

    /** @scenario "An API key reaching several projects is told how to name one" */
    it("opens a session for the project it names in X-Project-Id", async () => {
      const { response } = await initialize(await endpoint(), {
        key: SEVERAL_PROJECTS_KEY,
        projectId: " support ",
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBeTruthy();
      expect(used).toEqual(["key-support"]);
    });

    /** @scenario "A revoked or unknown API key is refused by the hosted MCP" */
    it("is refused 401 when it names a project it does not reach", async () => {
      const { response } = await initialize(await endpoint(), {
        key: SEVERAL_PROJECTS_KEY,
        projectId: "elsewhere",
      });

      expect(response.status).toBe(401);
    });
  });

  describe("when the key is revoked while its session is open", () => {
    /** @scenario "A revoked or unknown API key is refused by the hosted MCP" */
    it("is refused 401 on the session's next request", async () => {
      const url = await endpoint();
      const { response } = await initialize(url, { key: ONE_PROJECT_KEY });
      const sessionId = response.headers.get("mcp-session-id")!;
      const list = () =>
        fetch(`${url}/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${ONE_PROJECT_KEY}`,
            "mcp-session-id": sessionId,
            "mcp-protocol-version": "2025-03-26",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        });

      const before = await list();
      await before.text();
      expect(before.status).toBe(200);
      revoked.add(ONE_PROJECT_KEY);
      const after = await list();
      expect(after.status).toBe(401);
      expect(((await after.json()) as { error: string }).error).toBe("Invalid API key");
      const close = await fetch(`${url}/mcp`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${ONE_PROJECT_KEY}`, "mcp-session-id": sessionId },
      });
      expect(close.status).toBe(401);
      expect(((await close.json()) as { error: string }).error).toBe("Invalid API key");
    });
  });

  describe("when the key is revoked or unknown", () => {
    /** @scenario "A revoked or unknown API key is refused by the hosted MCP" */
    it("is refused 401 and opens no session", async () => {
      const url = await endpoint();
      for (const key of [REVOKED_KEY, "sk-lw-not-a-key"]) {
        const { response } = await initialize(url, { key });
        expect(response.status).toBe(401);
        expect(response.headers.get("mcp-session-id")).toBeNull();
      }
      expect(used).toEqual([]);
    });
  });
});

describe("given an open API key session", () => {
  async function opened(url: string) {
    const { response } = await initialize(url, { key: SEVERAL_PROJECTS_KEY, projectId: "support" });
    return response.headers.get("mcp-session-id")!;
  }

  describe("when a later request names another project in X-Project-Id", () => {
    /** @scenario "An API key session keeps the project it opened with" */
    it("is refused 400 mcp_session_project_mismatch, and the session's own project still answers", async () => {
      const url = await endpoint();
      const sessionId = await opened(url);

      const other = await listTools(url, {
        key: SEVERAL_PROJECTS_KEY,
        sessionId,
        projectId: "shared",
      });
      const own = await listTools(url, {
        key: SEVERAL_PROJECTS_KEY,
        sessionId,
        projectId: "support",
      });
      const unnamed = await listTools(url, { key: SEVERAL_PROJECTS_KEY, sessionId });

      expect(other.status).toBe(400);
      expect(other.json).toMatchObject({ code: "mcp_session_project_mismatch" });
      expect(own.status).toBe(200);
      expect(unnamed.status).toBe(200);
    });
  });

  describe("when a browser client asks which headers it may send", () => {
    /** @scenario "An API key session keeps the project it opened with" */
    it("allows X-Project-Id", async () => {
      const response = await fetch(`${await endpoint()}/mcp`, { method: "OPTIONS" });
      await response.text();

      expect(response.headers.get("access-control-allow-headers")).toContain("X-Project-Id");
    });
  });

  describe("when another key names the session", () => {
    /** @scenario "A revoked or unknown API key is refused by the hosted MCP" */
    it("is answered as a missing session, and the session still answers its own key", async () => {
      const url = await endpoint();
      const sessionId = await opened(url);

      const stranger = await listTools(url, { key: ONE_PROJECT_KEY, sessionId });
      const owner = await listTools(url, {
        key: SEVERAL_PROJECTS_KEY,
        sessionId,
        projectId: "support",
      });

      expect(stranger.status).toBe(404);
      expect(owner.status).toBe(200);
    });
  });

  describe("when its key is revoked and the session is gone", () => {
    /** @scenario "A revoked or unknown API key is refused by the hosted MCP" */
    it("is told its API key is invalid, not that a sign-in expired", async () => {
      const url = await endpoint();
      revoked.add(SEVERAL_PROJECTS_KEY);

      const gone = await listTools(url, { key: SEVERAL_PROJECTS_KEY, sessionId: "ended-session" });

      expect(gone.status).toBe(401);
      expect(gone.json).toMatchObject({ error: "Invalid API key" });
    });
  });
});

describe("given a project's own key sent with X-Project-Id", () => {
  /** @scenario "An API key session keeps the project it opened with" */
  it("opens its own project, as before, and the header names nothing for it", async () => {
    const url = await endpoint();
    const { response } = await initialize(url, { key: LEGACY_KEY, projectId: "support" });
    const sessionId = response.headers.get("mcp-session-id")!;

    const later = await listTools(url, { key: LEGACY_KEY, sessionId, projectId: "support" });

    expect(response.status).toBe(200);
    expect(later.status).toBe(200);
  });
});

describe("given a session rebuilt on another replica from its record", () => {
  describe("when installing its tools fails once there", () => {
    /** @scenario "A session survives the replica that opened it shutting down" */
    it("answers 503, keeps no unconnected copy, and serves the session on the next try", async () => {
      const records = MemoryMcpSessionRepository.create();
      const opener = await endpoint({ sessionRecords: records });
      let failures = 1;
      const other = await endpoint({
        sessionRecords: records,
        sessionTools: {
          registerMcpTools: async () => {
            if (failures-- > 0) throw new Error("credential lookup unavailable");
          },
        },
      });
      const { response } = await initialize(opener, { key: ONE_PROJECT_KEY });
      const sessionId = response.headers.get("mcp-session-id")!;

      const first = await listTools(other, { key: ONE_PROJECT_KEY, sessionId });
      const retry = await listTools(other, { key: ONE_PROJECT_KEY, sessionId });

      expect(first.status).toBe(503);
      expect(retry.status).toBe(200);
    });
  });

  describe("when two requests arrive while its tools are still being installed", () => {
    /** @scenario "A session survives the replica that opened it shutting down" */
    it("answers both once the session is connected, neither reaching an empty transport", async () => {
      const records = MemoryMcpSessionRepository.create();
      const opener = await endpoint({ sessionRecords: records });
      const other = await endpoint({
        sessionRecords: records,
        sessionTools: {
          registerMcpTools: () => new Promise((resolve) => setTimeout(resolve, 200)),
        },
      });
      const { response } = await initialize(opener, { key: ONE_PROJECT_KEY });
      const sessionId = response.headers.get("mcp-session-id")!;

      const [first, second] = await Promise.all([
        listTools(other, { key: ONE_PROJECT_KEY, sessionId, requestId: 2 }),
        listTools(other, { key: ONE_PROJECT_KEY, sessionId, requestId: 3 }),
      ]);

      expect([first.status, second.status]).toEqual([200, 200]);
    });
  });
});
