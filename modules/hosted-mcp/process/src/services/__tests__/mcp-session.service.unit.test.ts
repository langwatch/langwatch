/**
 * @vitest-environment node
 * @see modules/hosted-mcp/specs/hosted-mcp.feature
 */
import { initConfig, tryGetConfig } from "@langwatch/mcp-server/config";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { describe, expect, it, vi } from "vitest";

import { MemoryMcpSessionRepository } from "../../repositories/memory/memory.mcp-session.repository.ts";
import { McpSessionService } from "../mcp-session.service.ts";

const THIRTY_DAYS_MS = 30 * 24 * 3600 * 1000;

function heldSession({ expiresAt }: { expiresAt?: number }) {
  const sessions = McpSessionService.create({
    records: MemoryMcpSessionRepository.create(),
    sessionTools: undefined,
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => "s-1" });
  const close = vi.spyOn(transport, "close");
  const session = sessions.openSession({
    transport,
    apiKey: "key-a",
    projectId: "project-1",
    userId: undefined,
    expiresAt,
  });
  sessions.streamable.set("s-1", session);
  return { sessions, session, close };
}

describe("given a session this replica holds", () => {
  describe("when it is opened", () => {
    /** @scenario "A session lasts 30 days from when it opened" */
    it("ends 30 days later, and a copy kept busy is still dropped at that moment", () => {
      const { sessions, session, close } = heldSession({});
      expect(session.expiresAt - Date.now()).toBeGreaterThan(THIRTY_DAYS_MS - 60_000);

      // Busy right up to the end: use never extends it.
      session.lastActivityAt = session.expiresAt;
      sessions.reapIdle(session.expiresAt);

      expect(sessions.streamable.has("s-1")).toBe(false);
      expect(close).toHaveBeenCalled();
    });
  });

  describe("when it was rebuilt from a record with ten seconds left", () => {
    it("keeps the record's end, not a fresh 30 days", () => {
      const end = Date.now() + 10_000;
      const { sessions, close } = heldSession({ expiresAt: end });

      sessions.reapIdle(end - 1);
      expect(sessions.streamable.has("s-1")).toBe(true);
      sessions.reapIdle(end);
      expect(sessions.streamable.has("s-1")).toBe(false);
      expect(close).toHaveBeenCalled();
    });
  });
});

describe("given a tool run for a session", () => {
  /**
   * @scenario "The hosted MCP's own API calls are counted with client hosted-mcp"
   * @scenario "A hosted session's tools run against the session's own project"
   */
  it("runs it with the session's key and project, marked as the hosted MCP", async () => {
    initConfig({ endpoint: "https://app.langwatch.ai" });
    const { sessions } = heldSession({});

    const config = await sessions.runAs({ apiKey: "key-a", projectId: "project-1" }, async () =>
      tryGetConfig(),
    );

    expect(config).toMatchObject({ apiKey: "key-a", projectId: "project-1", hosted: true });
  });
});

describe("given a session's tools are installed", () => {
  async function installedFor({ apiKey, userId }: { apiKey: string; userId: string | undefined }) {
    const asked: (string | undefined)[] = [];
    const sessions = McpSessionService.create({
      records: MemoryMcpSessionRepository.create(),
      sessionTools: {
        registerMcpTools: async ({ callerUserId }) => {
          asked.push(callerUserId);
        },
      },
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => "s-2" });
    await sessions.connectServer({ transport, apiKey, projectId: "project-1", userId });
    await transport.close();
    return asked;
  }

  describe("when the access token's person did not resolve", () => {
    /** @scenario "A signed-in session whose person did not resolve is not offered a key's tools" */
    it("installs no governance tool, rather than a project key's", async () => {
      expect(await installedFor({ apiKey: "lw_at_person", userId: undefined })).toEqual([]);
    });
  });

  describe("when the bearer is a person's access token", () => {
    it("installs the governance tools as that person", async () => {
      expect(await installedFor({ apiKey: "lw_at_person", userId: "user-1" })).toEqual(["user-1"]);
    });
  });

  describe("when the bearer is a project key", () => {
    it("installs the governance tools with no person", async () => {
      expect(await installedFor({ apiKey: "sk-lw-project", userId: undefined })).toEqual([
        undefined,
      ]);
    });
  });
});

const API_KEY = `sk-lw-${"a".repeat(16)}_${"b".repeat(48)}`;

describe("given a session opened with an API key made in Settings", () => {
  async function toolsOf(apiKey: string): Promise<string[]> {
    initConfig({ endpoint: "https://app.langwatch.ai" });
    const sessions = McpSessionService.create({
      records: MemoryMcpSessionRepository.create(),
      sessionTools: undefined,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await sessions.connectServer({
      transport: serverTransport,
      apiKey,
      projectId: "project-1",
      userId: undefined,
    });
    const client = new Client({ name: "session-test", version: "0.0.0" });
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    await client.close();
    return tools.map((tool) => tool.name);
  }

  /** @scenario "An API key session is offered every tool and each runs as the key in its project" */
  it("is offered the API key tool set, which a legacy project key is not", async () => {
    const withApiKey = await toolsOf(API_KEY);
    const withProjectKey = await toolsOf("sk-lw-project");

    expect(withApiKey).toEqual(
      expect.arrayContaining(["platform_list_models", "platform_get_credits"]),
    );
    expect(withProjectKey).not.toContain("platform_list_models");
    expect(withApiKey.length).toBeGreaterThan(withProjectKey.length);
  });

  /** @scenario "Each in-process tool is held to the API key's own permissions" */
  it("installs the governance tools with the key, so each one asks what the key holds", async () => {
    const installed: unknown[] = [];
    const sessions = McpSessionService.create({
      records: MemoryMcpSessionRepository.create(),
      sessionTools: {
        registerMcpTools: async ({ projectId, callerUserId, callerApiKey }) =>
          void installed.push({ projectId, callerUserId, callerApiKey }),
      },
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => "s-3" });
    await sessions.connectServer({
      transport,
      apiKey: API_KEY,
      projectId: "project-1",
      userId: undefined,
    });
    await transport.close();

    expect(installed).toEqual([
      { projectId: "project-1", callerUserId: undefined, callerApiKey: API_KEY },
    ]);
  });
});
