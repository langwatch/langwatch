import createClient from "openapi-fetch";
import { beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import {
  ModelProvidersApiError,
  ModelProvidersApiService,
} from "@/client-sdk/services/model-providers/model-providers-api.service";
import type { paths } from "@/internal/generated/openapi/api-client";

vi.mock(
  "@/client-sdk/services/model-providers/model-providers-api.service",
  async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      ModelProvidersApiService: vi.fn(),
    };
  },
);

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({
    apiKey: "test-key",
    source: "env",
    endpoint: "https://app.langwatch.ai",
  })),
}));

vi.mock("ora", () => ({
  default: () => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn(),
    fail: vi.fn(),
  }),
}));

import { createModelProviderCommand } from "../create";
import { formatUpdatedAt, listModelProvidersCommand } from "../list";
import { setModelProviderCommand } from "../set";

class ProcessExitError extends Error {
  constructor(public code: number) {
    super(`process.exit(${code})`);
  }
}

const noop = () => {
  // intentionally empty — suppresses output during tests
};

let exitSpy: MockInstance<typeof process.exit>;

const mockProcessExit = () => {
  exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new ProcessExitError(code as number);
  });
};

describe("listModelProvidersCommand()", () => {
  let mockList: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockList = vi.fn();
    vi.mocked(ModelProvidersApiService).mockImplementation(function () {
      return {
        list: mockList,
        set: vi.fn(),
      } as unknown as ModelProvidersApiService;
    });
    vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
    mockProcessExit();
  });

  describe("when providers exist", () => {
    it("calls list and prints output", async () => {
      mockList.mockResolvedValue({
        openai: { provider: "openai", enabled: true, customKeys: {} },
      });

      await listModelProvidersCommand();

      expect(mockList).toHaveBeenCalledOnce();
    });
  });

  describe("when no providers exist", () => {
    it("prints empty-state message", async () => {
      mockList.mockResolvedValue({});

      await listModelProvidersCommand();

      expect(exitSpy).not.toHaveBeenCalled();
    });
  });

  describe("when a machine format is requested", () => {
    it("returns the raw provider map as the payload instead of printing", async () => {
      const providers = { openai: { provider: "openai", enabled: true, customKeys: {} } };
      mockList.mockResolvedValue(providers);

      const result = await listModelProvidersCommand();

      // The command no longer decides the format — it hands the payload to
      // the output port, which renders json/yaml/agents/--jq from this value.
      expect(result?.data).toEqual(providers);
      expect(console.log).not.toHaveBeenCalled();
    });
  });

  describe("when the API call fails", () => {
    it("exits with code 1", async () => {
      mockList.mockRejectedValue(
        new ModelProvidersApiError("Network error", "list model providers"),
      );

      await expect(listModelProvidersCommand()).rejects.toThrow(ProcessExitError);
    });
  });

  /** @scenario List shows when each provider was last saved */
  it("shows the last save time in the Updated column and keeps it in the JSON", async () => {
    const providers = {
      openai: {
        id: "mp_openai",
        provider: "openai",
        enabled: true,
        customKeys: { OPENAI_API_KEY: "sk-...abcd" },
        updatedAt: "2026-12-04T17:18:09.123Z",
      },
    };
    mockList.mockResolvedValue(providers);
    const logged: string[] = [];
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => {
      logged.push(args.join(" "));
    });

    const result = await listModelProvidersCommand();
    result?.table?.();

    expect(result?.data).toEqual(providers);
    expect(logged.join("\n")).toContain("Updated");
    expect(logged.join("\n")).toContain("2026-12-04 17:18 UTC");
  });

  /** @scenario A provider that was never saved shows no update time */
  it("shows a dash for a registry default with no stored row", () => {
    expect(formatUpdatedAt(undefined)).toBe("—");
    expect(formatUpdatedAt("2026-01-02T03:04:05.000Z")).toBe("2026-01-02 03:04 UTC");
  });

  /** @scenario List the organization's own providers */
  it("lists the organization-level rows with --scope organization", async () => {
    const requested: string[] = [];
    const { ModelProvidersApiService: RealService } = await vi.importActual<{
      ModelProvidersApiService: typeof ModelProvidersApiService;
    }>("@/client-sdk/services/model-providers/model-providers-api.service");
    vi.mocked(ModelProvidersApiService).mockImplementation(function () {
      return new RealService({
        langwatchApiClient: createClient<paths>({
          baseUrl: "http://langwatch.test",
          fetch: async (request: Request) => {
            requested.push(`${request.method} ${new URL(request.url).pathname}`);
            return Response.json({
              providers: [
                {
                  id: "mp_bedrock",
                  name: "Bedrock EU",
                  provider: "bedrock",
                  enabled: true,
                  customKeys: { AWS_ACCESS_KEY_ID: "AKIA...WXYZ" },
                  deploymentMapping: null,
                  updatedAt: "2026-12-04T17:18:09.123Z",
                },
              ],
            });
          },
        }),
      });
    });
    const logged: string[] = [];
    vi.mocked(console.log).mockImplementation((...args: unknown[]) => {
      logged.push(args.join(" "));
    });

    const result = await listModelProvidersCommand({ scope: "organization" });
    result?.table?.();

    expect(requested).toEqual(["GET /api/v1/model-providers/organization"]);
    expect(logged.join("\n")).toContain("bedrock (Bedrock EU)");
    expect(logged.join("\n")).toContain("2026-12-04 17:18 UTC");
    expect(logged.join("\n")).toContain("set <provider> --scope organization");
  });

  /** @scenario An unknown list scope is refused before anything is sent */
  it("refuses a scope other than project or organization without a request", async () => {
    await expect(listModelProvidersCommand({ scope: "team" })).rejects.toThrow(ProcessExitError);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(ModelProvidersApiService).not.toHaveBeenCalled();
  });
});

describe("setModelProviderCommand()", () => {
  let mockSet: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSet = vi.fn();
    vi.mocked(ModelProvidersApiService).mockImplementation(function () {
      return {
        list: vi.fn(),
        set: mockSet,
      } as unknown as ModelProvidersApiService;
    });
    vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
    mockProcessExit();
  });

  describe("when set succeeds", () => {
    it("calls set with provider name and enabled flag", async () => {
      mockSet.mockResolvedValue({});

      await setModelProviderCommand("openai", { enabled: true });

      expect(mockSet).toHaveBeenCalledWith(
        "openai",
        expect.objectContaining({
          enabled: true,
        }),
      );
    });
  });

  describe("when API key is provided", () => {
    it("maps the key to the correct field", async () => {
      mockSet.mockResolvedValue({});

      await setModelProviderCommand("openai", { enabled: true, apiKey: "sk-test" });

      expect(mockSet).toHaveBeenCalledWith(
        "openai",
        expect.objectContaining({
          enabled: true,
          customKeys: { OPENAI_API_KEY: "sk-test" },
        }),
      );
    });
  });

  describe("when set fails", () => {
    it("exits with code 1", async () => {
      mockSet.mockRejectedValue(new ModelProvidersApiError("Failed", "set model provider"));

      await expect(setModelProviderCommand("openai", { enabled: true })).rejects.toThrow(
        ProcessExitError,
      );
    });
  });
});

describe("setModelProviderCommand() with custom keys and scopes", () => {
  let service: {
    list: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    listForOrganization: ReturnType<typeof vi.fn>;
    setForOrganization: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    service = {
      list: vi.fn(async () => ({})),
      set: vi.fn(async () => ({})),
      listForOrganization: vi.fn(async () => ({ providers: [] })),
      setForOrganization: vi.fn(async () => ({ id: "mp_bedrock", provider: "bedrock" })),
    };
    vi.mocked(ModelProvidersApiService).mockImplementation(function () {
      return service as unknown as ModelProvidersApiService;
    });
    vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
    mockProcessExit();
  });

  /** @scenario Save an organization-level provider from environment variables */
  it("writes the organization row with values read from the environment, never echoing them", async () => {
    const env = {
      AWS_ACCESS_KEY_ID: "AKIAFROMENV",
      AWS_SECRET_ACCESS_KEY: "secret-from-env",
      AWS_REGION_NAME: "eu-central-1",
    };

    const result = await setModelProviderCommand(
      "bedrock",
      {
        scope: "organization",
        customKeysFromEnv: "AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,AWS_REGION_NAME",
      },
      { env },
    );

    expect(service.setForOrganization).toHaveBeenCalledWith("bedrock", {
      enabled: true,
      customKeys: env,
    });
    expect(service.set).not.toHaveBeenCalled();
    expect(JSON.stringify(result?.data)).not.toContain("secret-from-env");
    expect(result?.data).toMatchObject({
      scope: "organization",
      id: "mp_bedrock",
      updatedKeys: ["AWS_ACCESS_KEY_ID", "AWS_REGION_NAME", "AWS_SECRET_ACCESS_KEY"],
    });
  });

  /** @scenario Read provider keys from standard input */
  it("reads KEY=value lines from standard input", async () => {
    await setModelProviderCommand(
      "bedrock",
      { scope: "organization", customKeysStdin: true },
      {
        readStdin: async () =>
          '# bedrock\nexport AWS_ACCESS_KEY_ID=AKIA\n\nAWS_SECRET_ACCESS_KEY="a=b"\n',
      },
    );

    expect(service.setForOrganization).toHaveBeenCalledWith(
      "bedrock",
      expect.objectContaining({
        customKeys: { AWS_ACCESS_KEY_ID: "AKIA", AWS_SECRET_ACCESS_KEY: "a=b" },
      }),
    );
  });

  /** @scenario Fields left out keep their stored values */
  it("lays the new fields over the stored ones, sending masked secrets back unchanged", async () => {
    service.listForOrganization.mockResolvedValue({
      providers: [
        {
          id: "mp_bedrock",
          name: "Bedrock",
          provider: "bedrock",
          enabled: true,
          customKeys: {
            AWS_ACCESS_KEY_ID: "HAS_KEY••••",
            AWS_SECRET_ACCESS_KEY: "HAS_KEY••••",
            AWS_REGION_NAME: "us-east-1",
          },
        },
        { id: "mp_openai", name: "OpenAI", provider: "openai", enabled: true, customKeys: {} },
      ],
    });

    await setModelProviderCommand("bedrock", {
      scope: "organization",
      customKey: ["AWS_REGION_NAME=eu-central-1"],
    });

    expect(service.setForOrganization).toHaveBeenCalledWith("bedrock", {
      enabled: true,
      customKeys: {
        AWS_ACCESS_KEY_ID: "HAS_KEY••••",
        AWS_SECRET_ACCESS_KEY: "HAS_KEY••••",
        AWS_REGION_NAME: "eu-central-1",
      },
    });
  });

  it("merges over the project's stored keys at project scope", async () => {
    service.list.mockResolvedValue({
      openai: {
        provider: "openai",
        enabled: true,
        customKeys: { OPENAI_API_KEY: "HAS_KEY••••", OPENAI_BASE_URL: "https://proxy.acme" },
      },
    });

    await setModelProviderCommand("openai", { customKey: ["OPENAI_API_KEY=sk-new"] });

    expect(service.set).toHaveBeenCalledWith("openai", {
      enabled: true,
      customKeys: { OPENAI_API_KEY: "sk-new", OPENAI_BASE_URL: "https://proxy.acme" },
    });
  });

  it("passes --id through to name one of several organization rows", async () => {
    await setModelProviderCommand("bedrock", {
      scope: "organization",
      id: "mp_bedrock_2",
      customKey: ["AWS_REGION_NAME=eu-west-1"],
    });

    expect(service.setForOrganization).toHaveBeenCalledWith(
      "bedrock",
      expect.objectContaining({ id: "mp_bedrock_2" }),
    );
  });

  /** @scenario A malformed custom key is refused before anything is sent */
  it("refuses a custom key without a value before making any request", async () => {
    await expect(
      setModelProviderCommand("bedrock", { customKey: ["AWS_REGION_NAME"] }),
    ).rejects.toThrow(ProcessExitError);

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("NAME=VALUE"));
    expect(service.set).not.toHaveBeenCalled();
    expect(service.list).not.toHaveBeenCalled();
  });

  it("refuses an unset environment variable instead of storing an empty key", async () => {
    await expect(
      setModelProviderCommand(
        "bedrock",
        { scope: "organization", customKeysFromEnv: "AWS_ACCESS_KEY_ID" },
        { env: {} },
      ),
    ).rejects.toThrow(ProcessExitError);

    expect(service.setForOrganization).not.toHaveBeenCalled();
  });

  it("refuses an unknown scope", async () => {
    await expect(setModelProviderCommand("bedrock", { scope: "team" })).rejects.toThrow(
      ProcessExitError,
    );
  });
});

describe("createModelProviderCommand()", () => {
  let service: Record<
    "list" | "listForOrganization" | "setForOrganization" | "createForOrganization",
    ReturnType<typeof vi.fn>
  >;

  beforeEach(() => {
    vi.clearAllMocks();
    service = {
      list: vi.fn(),
      listForOrganization: vi.fn(),
      setForOrganization: vi.fn(),
      createForOrganization: vi.fn(async (provider: string, body: { name?: string }) => ({
        id: "mp_new",
        provider,
        name: body.name ?? provider,
        enabled: true,
      })),
    };
    vi.mocked(ModelProvidersApiService).mockImplementation(function () {
      return service as unknown as ModelProvidersApiService;
    });
    vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
    mockProcessExit();
  });

  /** @scenario Add a second organization-level row of the same provider */
  it("creates a named organization row from the environment and answers its id", async () => {
    const env = {
      AZURE_OPENAI_API_KEY: "azure-secret",
      AZURE_OPENAI_ENDPOINT: "https://eu.openai.azure.com",
    };

    const result = await createModelProviderCommand(
      "azure",
      {
        name: "Azure OpenAI EU",
        scope: "organization",
        customKeysFromEnv: "AZURE_OPENAI_API_KEY,AZURE_OPENAI_ENDPOINT",
      },
      { env },
    );

    expect(service.createForOrganization).toHaveBeenCalledExactlyOnceWith("azure", {
      enabled: true,
      name: "Azure OpenAI EU",
      customKeys: env,
    });
    expect(service.listForOrganization).not.toHaveBeenCalled();
    expect(service.setForOrganization).not.toHaveBeenCalled();
    expect(result?.data).toMatchObject({
      id: "mp_new",
      name: "Azure OpenAI EU",
      scope: "organization",
      storedKeys: ["AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT"],
    });
    expect(JSON.stringify(result?.data)).not.toContain("azure-secret");
  });

  /** @scenario Add a provider for one team or project */
  it("names the project the row is for, with keys read from standard input", async () => {
    await createModelProviderCommand(
      "openai",
      { scope: "project", scopeId: "project_1", customKeysStdin: true },
      { readStdin: async () => "OPENAI_API_KEY=sk-test\n" },
    );

    expect(service.createForOrganization).toHaveBeenCalledWith("openai", {
      enabled: true,
      scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
      customKeys: { OPENAI_API_KEY: "sk-test" },
    });
  });

  /** @scenario A create scope that does not say where the row goes is refused before anything is sent */
  it.each([
    [{ scope: "team" }, "--scope-id"],
    [{ scope: "organization", scopeId: "team_1" }, "--scope-id"],
    [{ scope: "everyone" }, "--scope must be"],
  ])("refuses %j without a request", async (options, message) => {
    await expect(createModelProviderCommand("openai", options)).rejects.toThrow(ProcessExitError);

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(message));
    expect(service.createForOrganization).not.toHaveBeenCalled();
  });
});
