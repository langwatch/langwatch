import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({
    apiKey: "sk-lw-test",
    source: "env",
    endpoint: "https://app.langwatch.ai",
  })),
}));

const spinnerFail = vi.hoisted(() => vi.fn());
vi.mock("ora", () => ({
  default: () => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn(),
    fail: spinnerFail,
  }),
}));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { setRequestedProject } from "@/internal/credentialContext";

import { resolveCredentials } from "../../../utils/apiKey";
import type { CommandResult } from "../../../utils/output";
import { setOutputFormat } from "../../../utils/outputScope";
import { listModelsCommand, modelsCreditsCommand, tryModelCommand } from "../models";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

class ProcessExitError extends Error {
  constructor(public code: number) {
    super(`process.exit(${code})`);
  }
}

let logged: string[];
let errored: string[];
let exitSpy: MockInstance<typeof process.exit>;

const printed = () =>
  [...logged, ...errored, ...spinnerFail.mock.calls.map((call) => String(call[0]))].join("\n");

const urlOf = (call: unknown[]): string =>
  call[0] instanceof Request ? call[0].url : String(call[0]);
const bodyOf = async (call: unknown[]): Promise<unknown> => {
  if (call[0] instanceof Request) return call[0].json();
  return JSON.parse((call[1] as RequestInit).body as string);
};

/** Runs a command that must refuse with exit 1 and returns the error it printed as JSON. */
const refusalOf = async (command: () => Promise<unknown>): Promise<unknown> => {
  setOutputFormat("json");
  try {
    await expect(command()).rejects.toMatchObject({ code: 1 });
  } finally {
    setOutputFormat(undefined);
  }
  expect(logged).toHaveLength(1);
  return (JSON.parse(logged[0]!) as { ok: boolean; error: unknown }).error;
};

const CREDITS = {
  available: true,
  balanceUsd: 18.4,
  runningLow: false,
  payer: "credits",
  spentFromCreditsThisMonthUsd: 6.6,
  autoTopUp: {
    status: "on",
    amountUsd: 25,
    thresholdUsd: 5,
    monthlyLimitUsd: 100,
    chargedThisMonthUsd: 25,
    limitReached: false,
  },
};

describe("langwatch models", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    spinnerFail.mockReset();
    vi.stubEnv("LANGWATCH_ENDPOINT", "https://app.langwatch.ai");
    vi.stubEnv("LANGWATCH_API_KEY", "sk-lw-test");
    vi.stubEnv("LANGWATCH_GATEWAY_URL", "");
    vi.stubEnv("LANGWATCH_CLI_CONFIG", "/nonexistent/langwatch-cli-config.json");
    logged = [];
    errored = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logged.push(args.join(" "));
    });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errored.push(args.join(" "));
    });
    exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new ProcessExitError(code as number);
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    exitSpy.mockRestore();
  });

  /** @scenario "models list prints each LangWatch model with its price" */
  it("list prints each model with its price, and returns them for -f json", async () => {
    const models = [
      {
        id: "langwatch/evals-preview",
        object: "model",
        created: 0,
        owned_by: "langwatch",
        pricing: { is_average: true, input_per_1m_tokens_usd: 0.37, output_per_1m_tokens_usd: 0 },
      },
      {
        id: "langwatch/pii-redaction-1",
        object: "model",
        created: 0,
        owned_by: "langwatch",
        pricing: { is_average: false, per_1m_characters_usd: 0.5 },
      },
    ];
    mockFetch.mockResolvedValueOnce(json({ object: "list", data: models }));

    const result = (await listModelsCommand()) as CommandResult;
    result.table();

    expect(urlOf(mockFetch.mock.calls[0]!)).toBe("https://gateway.langwatch.ai/v1/models");
    expect(printed()).toContain("langwatch/evals-preview");
    expect(printed()).toContain("$0.37 / 1M input, output free (average)");
    expect(printed()).toContain("$0.5 / 1M characters");
    expect(result.data).toEqual(models);
  });

  /** @scenario "models credits prints the balance, auto top-up and the monthly limit" */
  it("credits prints the balance, auto top-up and the monthly limit", async () => {
    mockFetch.mockResolvedValueOnce(json(CREDITS));

    const result = (await modelsCreditsCommand()) as CommandResult;
    result.table();

    expect(urlOf(mockFetch.mock.calls[0]!)).toBe("https://app.langwatch.ai/api/v1/credits");
    expect(printed()).toContain("$18.4");
    expect(printed()).toContain("on: adds $25 when the balance falls below $5");
    expect(printed()).toContain("Monthly limit  $100");
    expect(result.data).toEqual(CREDITS);
  });

  /** @scenario "models credits explains a key that cannot read the organisation's credits" */
  it("credits explains a 403 naming organization:view and exits 1", async () => {
    mockFetch.mockResolvedValueOnce(
      json(
        {
          type: "permission_denied",
          code: "permission_denied",
          message: "You do not have permission to access this organization",
          meta: { permission: "organization:view", scopeType: "organization" },
        },
        403,
      ),
    );

    await expect(modelsCreditsCommand()).rejects.toMatchObject({ code: 1 });

    expect(printed()).toContain("needs the organization:view permission at the organization");
  });

  /** @scenario "models credits says when credits are not offered" */
  it("credits says they are not available for this organization, and still shows a balance", async () => {
    mockFetch.mockResolvedValueOnce(json({ ...CREDITS, available: false, balanceUsd: 3 }));

    const result = (await modelsCreditsCommand()) as CommandResult;
    result.table();

    expect(printed()).toContain("Credits are not available for this organization.");
    expect(printed()).toContain("$3");
  });

  /** @scenario "models try asks a model one yes or no question and prints its answer" */
  it("try sends one Decisions call and prints the yes probability", async () => {
    mockFetch.mockResolvedValueOnce(
      json({
        model: "langwatch/evals-preview",
        answers: [{ type: "predicate", name: "answer", probability: 0.82 }],
      }),
    );

    const result = (await tryModelCommand("langwatch/evals-preview", "Did the agent answer?", {
      input: "The parcel arrives Friday.",
    })) as CommandResult;
    result.table();

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(urlOf(mockFetch.mock.calls[0]!)).toBe("https://gateway.langwatch.ai/v1/decisions");
    expect(await bodyOf(mockFetch.mock.calls[0]!)).toEqual({
      model: "langwatch/evals-preview",
      input: "The parcel arrives Friday.",
      questions: [{ type: "predicate", name: "answer", instructions: "Did the agent answer?" }],
    });
    expect(printed()).toContain("82% yes");
  });

  /** @scenario "models try on the PII model redacts the text" */
  it("try on the PII model sends the text to redact and prints the redacted text", async () => {
    mockFetch.mockResolvedValueOnce(json({ text: "Write to <EMAIL_ADDRESS>", entities: [] }));

    const result = (await tryModelCommand(
      "langwatch/pii-redaction-1",
      "Write to ada@example.com",
    )) as CommandResult;
    result.table();

    expect(urlOf(mockFetch.mock.calls[0]!)).toBe("https://gateway.langwatch.ai/v1/pii/redact");
    expect(await bodyOf(mockFetch.mock.calls[0]!)).toEqual({ text: "Write to ada@example.com" });
    expect(printed()).toContain("Write to <EMAIL_ADDRESS>");
  });

  /** @scenario "models try prints a gateway refusal in plain words" */
  it("try prints the refusal's code and message and exits 1", async () => {
    mockFetch.mockResolvedValueOnce(
      json(
        {
          error: {
            type: "credits_exhausted",
            code: "credits_exhausted",
            message: "Your LangWatch organisation is out of model credits.",
          },
        },
        402,
      ),
    );

    await expect(
      tryModelCommand("langwatch/evals-preview", "Did the agent answer?"),
    ).rejects.toMatchObject({ code: 1 });

    expect(printed()).toContain("Your LangWatch organisation is out of model credits.");
    expect(printed()).toContain("credits_exhausted");
  });

  describe("when a login saved a gateway", () => {
    let configDir: string;

    beforeEach(() => {
      configDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-models-cli-"));
      const configFile = path.join(configDir, "config.json");
      fs.writeFileSync(
        configFile,
        JSON.stringify({
          control_plane_url: "https://app.langwatch.ai",
          gateway_url: "https://gateway.langwatch.ai",
        }),
      );
      vi.stubEnv("LANGWATCH_CLI_CONFIG", configFile);
    });

    afterEach(() => {
      fs.rmSync(configDir, { recursive: true, force: true });
    });

    /** @scenario "models list sends the key to LANGWATCH_GATEWAY_URL over a saved gateway" */
    it("list sends the key to LANGWATCH_GATEWAY_URL, not the saved gateway", async () => {
      vi.stubEnv("LANGWATCH_GATEWAY_URL", "https://gateway.example.com");
      mockFetch.mockResolvedValueOnce(json({ object: "list", data: [] }));

      await listModelsCommand();

      expect(urlOf(mockFetch.mock.calls[0]!)).toBe("https://gateway.example.com/v1/models");
    });

    /** @scenario "models list ignores a gateway saved for another endpoint" */
    it("list refuses rather than use a gateway saved for another endpoint", async () => {
      vi.mocked(resolveCredentials).mockResolvedValueOnce({
        apiKey: "sk-lw-test",
        source: "env",
        endpoint: "https://langwatch.example.com",
      });

      await expect(listModelsCommand()).rejects.toMatchObject({ code: 1 });

      expect(mockFetch).not.toHaveBeenCalled();
      expect(printed()).toContain("LANGWATCH_GATEWAY_URL");
    });
  });

  /** @scenario "models try refuses --input on the PII model" */
  it("try refuses --input on the PII model and sends nothing", async () => {
    await expect(
      tryModelCommand("langwatch/pii-redaction-1", "Write to ada@example.com", {
        input: "other text",
      }),
    ).rejects.toMatchObject({ code: 1 });

    expect(mockFetch).not.toHaveBeenCalled();
    expect(errored.join("\n")).toContain("takes no --input");
  });

  /** @scenario "models try prints a refusal's code on stdout under -f json" */
  it("try prints the refusal as a JSON error document with its code under -f json", async () => {
    setOutputFormat("json");
    mockFetch.mockResolvedValueOnce(
      json(
        {
          error: {
            type: "credits_exhausted",
            code: "credits_exhausted",
            message: "Your LangWatch organisation is out of model credits.",
          },
        },
        402,
      ),
    );

    try {
      await expect(
        tryModelCommand("langwatch/evals-preview", "Did the agent answer?"),
      ).rejects.toMatchObject({ code: 1 });
    } finally {
      setOutputFormat(undefined);
    }

    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0]!)).toMatchObject({
      ok: false,
      error: { code: "credits_exhausted" },
    });
  });

  describe("when a project is named on the command line", () => {
    beforeEach(() => {
      setRequestedProject("other-project");
    });

    afterEach(() => {
      setRequestedProject(undefined);
    });

    /** @scenario "models list refuses a named project the gateway would not see" */
    it("list refuses before any request", async () => {
      expect(await refusalOf(() => listModelsCommand())).toMatchObject({
        code: "validation_error",
        meta: { project: "other-project" },
      });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    /** @scenario "models try refuses a named project the gateway would not see" */
    it("try refuses before any request", async () => {
      expect(
        await refusalOf(() => tryModelCommand("langwatch/instant-preview", "Is it urgent?")),
      ).toMatchObject({ code: "validation_error", meta: { project: "other-project" } });
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  /** @scenario "models try says it cannot ask the Judge model" */
  it("try refuses the Judge model before any request", async () => {
    expect(
      await refusalOf(() => tryModelCommand("langwatch/judge-preview", "Did the agent answer?")),
    ).toMatchObject({ code: "validation_error" });
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
