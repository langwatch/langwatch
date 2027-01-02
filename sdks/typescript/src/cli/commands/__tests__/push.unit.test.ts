import * as yaml from "js-yaml";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import type { PromptsApiService } from "@/client-sdk/services/prompts";

import type { PromptsConfig, PromptsLock, SyncResult } from "../../types";

const { mockQuestion, mockReplacePromptFile } = vi.hoisted(() => ({
  mockQuestion: vi.fn(),
  mockReplacePromptFile: vi.fn(),
}));
vi.mock("node:readline", () => ({
  default: { createInterface: () => ({ question: mockQuestion, close: vi.fn() }) },
}));

// Mock FileManager before importing push
vi.mock("../../utils/fileManager", () => ({
  FileManager: {
    loadLocalPrompt: vi.fn(),
    readPromptFile: vi.fn(),
    replacePromptFile: mockReplacePromptFile,
    getLocalPromptFiles: vi.fn().mockReturnValue([]),
    promptNameFromPath: vi.fn(),
  },
}));

// Mock ora spinner
vi.mock("ora", () => ({
  default: () => ({
    start: vi.fn().mockReturnThis(),
    stop: vi.fn(),
    text: "",
  }),
}));

import { FileManager } from "../../utils/fileManager";
import { pushPrompts } from "../push";

describe("pushPrompts", () => {
  let mockSync: ReturnType<typeof vi.fn>;
  let mockUpdate: ReturnType<typeof vi.fn>;
  let promptsApiService: PromptsApiService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSync = vi.fn();
    mockUpdate = vi.fn();
    promptsApiService = {
      sync: mockSync,
      update: mockUpdate,
    } as unknown as PromptsApiService;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("when the save warns about the prompt's model", () => {
    /** @scenario The CLI prints the warning of a save */
    it.each([
      "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.",
      "GPT-5 shut down on 11 December 2026. Pick another model, for example openai/gpt-6.2-sol.",
    ])("prints '%s' with the prompt's name on stderr, and no error", async (message) => {
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-6-luna",
        messages: [{ role: "system", content: "test" }],
        parameters: {},
      });
      mockSync.mockResolvedValue({
        action: "created",
        prompt: { version: 1, versionId: "v1" },
        warnings: [{ message }],
      });
      const result: SyncResult = {
        fetched: [],
        pushed: [],
        unchanged: [],
        cleaned: [],
        errors: [],
      };

      await pushPrompts({
        config: { prompts: { tone: "file:prompts/tone.prompt.yaml" } },
        lock: { lockfileVersion: 1, prompts: {} },
        promptsApiService,
        result,
      });

      expect(stderr).toHaveBeenCalledWith(`Warning: tone: ${message}\n`);
      expect(result.pushed).toEqual([{ name: "tone", version: 1 }]);
      expect(result.errors).toEqual([]);
      stderr.mockRestore();
    });

    /** @scenario The CLI prints the warning of a save */
    it("prints the warning of the update that keeps the local file in a conflict", async () => {
      const message = "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then.";
      const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-5.4-nano",
        messages: [{ role: "system", content: "local" }],
        parameters: {},
      });
      mockSync.mockResolvedValue({
        action: "conflict",
        conflictInfo: {
          localVersion: 1,
          remoteVersion: 2,
          differences: ["prompt changed"],
          remoteConfigData: { model: "openai/gpt-6-luna", prompt: "remote", messages: [] },
          remoteParameters: {},
        },
      });
      mockUpdate.mockResolvedValue({ version: 3, versionId: "v3", warnings: [{ message }] });

      await pushPrompts({
        config: { prompts: { tone: "file:prompts/tone.prompt.yaml" } },
        lock: { lockfileVersion: 1, prompts: {} },
        promptsApiService,
        result: { fetched: [], pushed: [], unchanged: [], cleaned: [], errors: [] },
        forceResolution: "local",
      });

      expect(stderr).toHaveBeenCalledWith(`Warning: tone: ${message}\n`);
      stderr.mockRestore();
    });
  });

  describe("when local config has response_format with schema", () => {
    it("sends outputs with json_schema type (response_format derived server-side)", async () => {
      const responseSchema = {
        type: "object",
        properties: {
          requirement_to_column_mapping: {
            type: "array",
            items: {
              type: "object",
              properties: {
                requirement_property_name: { type: "string" },
                column_id: { type: "string" },
              },
              required: ["requirement_property_name", "column_id"],
              additionalProperties: false,
            },
          },
        },
        required: ["requirement_to_column_mapping"],
        additionalProperties: false,
      };

      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-5-mini",
        modelParameters: { temperature: 0 },
        messages: [
          { role: "system", content: "You are a mapping assistant." },
          { role: "user", content: "Map these requirements." },
        ],
        response_format: {
          name: "requirement_to_column_mapping",
          schema: responseSchema,
        },
      } as any);

      mockSync.mockResolvedValue({
        action: "created",
        prompt: { version: 1, versionId: "v1" },
      });

      const config: PromptsConfig = {
        prompts: { "test-prompt": "file:prompts/test.prompt.yaml" },
      };
      const lock: PromptsLock = { lockfileVersion: 1, prompts: {} };
      const result: SyncResult = {
        fetched: [],
        pushed: [],
        unchanged: [],
        cleaned: [],
        errors: [],
      };

      await pushPrompts({ config, lock, promptsApiService, result });

      expect(mockSync).toHaveBeenCalledTimes(1);
      const syncCall = mockSync.mock.calls[0]![0];

      // Verify outputs includes json_schema type with the full schema
      expect(syncCall.configData.outputs).toEqual([
        {
          identifier: "requirement_to_column_mapping",
          type: "json_schema",
          json_schema: responseSchema,
        },
      ]);

      // response_format should NOT be sent (server derives it from outputs)
      expect(syncCall.configData.response_format).toBeUndefined();
    });

    it("uses response_format name as output identifier", async () => {
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-5-mini",
        messages: [{ role: "system", content: "test" }],
        response_format: {
          name: "custom_output_name",
          schema: { type: "object", properties: {} },
        },
      } as any);

      mockSync.mockResolvedValue({
        action: "created",
        prompt: { version: 1, versionId: "v1" },
      });

      const config: PromptsConfig = {
        prompts: { "my-prompt": "file:prompts/my.prompt.yaml" },
      };
      const lock: PromptsLock = { lockfileVersion: 1, prompts: {} };
      const result: SyncResult = {
        fetched: [],
        pushed: [],
        unchanged: [],
        cleaned: [],
        errors: [],
      };

      await pushPrompts({ config, lock, promptsApiService, result });

      const syncCall = mockSync.mock.calls[0]![0];
      expect(syncCall.configData.outputs[0].identifier).toBe("custom_output_name");
    });

    it("defaults to 'output' when response_format has no name", async () => {
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-5-mini",
        messages: [{ role: "system", content: "test" }],
        response_format: {
          // A rich (non-flat) schema stays a single json_schema output, so the
          // identifier-fallback path is what's under test here. Flat object
          // schemas intentionally expand into flat fields instead (see the
          // dedicated round-trip suite).
          schema: {
            type: "object",
            properties: {
              value: { type: "string", enum: ["a", "b"] },
            },
          },
        },
      } as any);

      mockSync.mockResolvedValue({
        action: "created",
        prompt: { version: 1, versionId: "v1" },
      });

      const config: PromptsConfig = {
        prompts: { "unnamed-prompt": "file:prompts/unnamed.prompt.yaml" },
      };
      const lock: PromptsLock = { lockfileVersion: 1, prompts: {} };
      const result: SyncResult = {
        fetched: [],
        pushed: [],
        unchanged: [],
        cleaned: [],
        errors: [],
      };

      await pushPrompts({ config, lock, promptsApiService, result });

      const syncCall = mockSync.mock.calls[0]![0];
      expect(syncCall.configData.outputs[0].identifier).toBe("output");
    });
  });

  describe("when local config has no response_format", () => {
    it("sends default str output", async () => {
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-5-mini",
        modelParameters: { temperature: 0.7 },
        messages: [{ role: "system", content: "You are a helpful assistant." }],
      } as any);

      mockSync.mockResolvedValue({
        action: "created",
        prompt: { version: 1, versionId: "v1" },
      });

      const config: PromptsConfig = {
        prompts: { "simple-prompt": "file:prompts/simple.prompt.yaml" },
      };
      const lock: PromptsLock = { lockfileVersion: 1, prompts: {} };
      const result: SyncResult = {
        fetched: [],
        pushed: [],
        unchanged: [],
        cleaned: [],
        errors: [],
      };

      await pushPrompts({ config, lock, promptsApiService, result });

      const syncCall = mockSync.mock.calls[0]![0];

      // Default output type should be str
      expect(syncCall.configData.outputs).toEqual([{ identifier: "output", type: "str" }]);

      // No response_format should be set
      expect(syncCall.configData.response_format).toBeUndefined();
    });
  });

  describe("when response_format has no schema", () => {
    it("falls back to default str output", async () => {
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-5-mini",
        messages: [{ role: "system", content: "test" }],
        response_format: { name: "my_format" },
      } as any);

      mockSync.mockResolvedValue({
        action: "created",
        prompt: { version: 1, versionId: "v1" },
      });

      const config: PromptsConfig = {
        prompts: { "no-schema": "file:prompts/no-schema.prompt.yaml" },
      };
      const lock: PromptsLock = { lockfileVersion: 1, prompts: {} };
      const result: SyncResult = {
        fetched: [],
        pushed: [],
        unchanged: [],
        cleaned: [],
        errors: [],
      };

      await pushPrompts({ config, lock, promptsApiService, result });

      const syncCall = mockSync.mock.calls[0]![0];

      // Without schema, outputs fall back to default str
      expect(syncCall.configData.outputs).toEqual([{ identifier: "output", type: "str" }]);

      // No response_format sent
      expect(syncCall.configData.response_format).toBeUndefined();
    });
  });

  describe("when local config has no modelParameters temperature", () => {
    /** @scenario Pushing a prompt with no temperature sends no temperature */
    it("sends no temperature, so removing it from YAML clears it", async () => {
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-5.5",
        messages: [{ role: "system", content: "You are a helpful assistant." }],
      } as any);

      mockSync.mockResolvedValue({
        action: "created",
        prompt: { version: 1, versionId: "v1" },
      });

      const config: PromptsConfig = {
        prompts: { "no-temp": "file:prompts/no-temp.prompt.yaml" },
      };
      const lock: PromptsLock = { lockfileVersion: 1, prompts: {} };
      const result: SyncResult = {
        fetched: [],
        pushed: [],
        unchanged: [],
        cleaned: [],
        errors: [],
      };

      await pushPrompts({ config, lock, promptsApiService, result });

      const syncCall = mockSync.mock.calls[0]![0];
      expect(syncCall.configData.temperature).toBeUndefined();
    });
  });

  describe("when local config has runtime parameters", () => {
    /** @scenario TypeScript local prompt files preserve runtime parameters */
    it("sends config to prompt sync", async () => {
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-5-mini",
        messages: [{ role: "system", content: "test" }],
        parameters: { cli: true },
      } as any);

      mockSync.mockResolvedValue({
        action: "created",
        prompt: { version: 1, versionId: "v1" },
      });

      const config: PromptsConfig = {
        prompts: { "runtime-config": "file:prompts/runtime.prompt.yaml" },
      };
      const lock: PromptsLock = { lockfileVersion: 1, prompts: {} };
      const result: SyncResult = {
        fetched: [],
        pushed: [],
        unchanged: [],
        cleaned: [],
        errors: [],
      };

      await pushPrompts({ config, lock, promptsApiService, result });

      expect(mockSync).toHaveBeenCalledWith(
        expect.objectContaining({
          parameters: { cli: true },
        }),
      );
    });

    /** @scenario Syncing a local prompt detects runtime parameters conflicts */
    it("writes remote config when resolving a conflict with remote", async () => {
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
        model: "openai/gpt-5-mini",
        messages: [{ role: "system", content: "local" }],
        parameters: { local: true },
      } as any);

      mockSync.mockResolvedValue({
        action: "conflict",
        conflictInfo: {
          localVersion: 1,
          remoteVersion: 1,
          differences: ["parameters changed"],
          remoteConfigData: {
            model: "openai/gpt-5-mini",
            prompt: "remote",
            messages: [],
          },
          remoteParameters: { remote: true },
        },
      });

      const config: PromptsConfig = {
        prompts: { "runtime-config": "file:prompts/runtime.prompt.yaml" },
      };
      const lock: PromptsLock = {
        lockfileVersion: 1,
        prompts: {
          "runtime-config": {
            version: 1,
            versionId: "v1",
            materialized: "prompts/runtime.prompt.yaml",
          },
        },
      };
      const result: SyncResult = {
        fetched: [],
        pushed: [],
        unchanged: [],
        cleaned: [],
        errors: [],
      };

      await pushPrompts({
        config,
        lock,
        promptsApiService,
        result,
        forceResolution: "remote",
      });

      const writtenYaml = mockReplacePromptFile.mock.calls[0]?.[0].text as string;
      expect(yaml.load(writtenYaml)).toMatchObject({
        parameters: { remote: true },
      });
    });
  });

  describe("when the server already holds a version of the prompt", () => {
    const filePath = "prompts/support.prompt.yaml";
    const baseFile = {
      model: "openai/gpt-5-mini",
      messages: [{ role: "system", content: "base text" }],
      parameters: {},
    };
    const outputs = [
      { identifier: "category", type: "str" },
      { identifier: "score", type: "float" },
    ];
    const teammatePrompt = {
      version: 3,
      versionId: "version_3",
      model: "openai/gpt-5-mini",
      prompt: "teammate text",
      messages: [
        { role: "system", content: "teammate text" },
        { role: "user", content: "{{input}}" },
      ],
      maxTokens: 200,
      inputs: [{ identifier: "input", type: "str" }],
      outputs,
      parameters: { tone: "formal" },
    };
    const config: PromptsConfig = { prompts: { support: `file:${filePath}` } };

    let lock: PromptsLock;
    let result: SyncResult;

    const newResult = (): SyncResult => ({
      fetched: [],
      pushed: [],
      unchanged: [],
      cleaned: [],
      errors: [],
    });

    const writtenFile = () => {
      const [write] = mockReplacePromptFile.mock.calls;
      return write && yaml.load(write[0].text as string);
    };

    beforeEach(() => {
      vi.mocked(FileManager.loadLocalPrompt).mockReturnValue(baseFile as any);
      vi.mocked(FileManager.readPromptFile).mockReturnValue("model: openai/gpt-5-mini");
      result = newResult();
      lock = {
        lockfileVersion: 1,
        prompts: { support: { version: 2, versionId: "version_2", materialized: filePath } },
      };
    });

    describe("when the file and the server are on the same version with the same text", () => {
      beforeEach(async () => {
        mockSync.mockResolvedValue({
          action: "up_to_date",
          prompt: { ...teammatePrompt, version: 2, versionId: "version_2", prompt: "base text" },
        });
        await pushPrompts({ config, lock, promptsApiService, result });
      });

      /** @scenario Pushing a file that equals the server's version changes nothing */
      it("leaves the file and the locked version alone", () => {
        expect(mockReplacePromptFile).not.toHaveBeenCalled();
        expect(lock.prompts.support?.version).toBe(2);
        expect(result.unchanged).toEqual(["support"]);
      });
    });

    describe("when the server's newer version has the text the file already has", () => {
      beforeEach(async () => {
        mockSync.mockResolvedValue({
          action: "up_to_date",
          prompt: {
            version: 4,
            versionId: "version_4",
            model: "openai/gpt-5-mini",
            prompt: "base text",
            messages: [{ role: "system", content: "base text" }],
            inputs: [{ identifier: "input", type: "str" }],
            outputs: [{ identifier: "output", type: "str" }],
            parameters: {},
          },
        });
      });

      /** @scenario Pushing a file whose text equals a newer server version only moves the lock */
      it("locks the newer version without rewriting the file", async () => {
        await pushPrompts({ config, lock, promptsApiService, result });

        expect(mockReplacePromptFile).not.toHaveBeenCalled();
        expect(lock.prompts.support?.versionId).toBe("version_4");
        expect(result.unchanged).toEqual(["support"]);
        expect(result.fetched).toEqual([]);
      });

      /** @scenario Pushing a file without a lock entry leaves a file with the server's text alone */
      it("locks the version without rewriting a file that had no lock entry", async () => {
        lock.prompts = {};
        await pushPrompts({ config, lock, promptsApiService, result });

        expect(mockReplacePromptFile).not.toHaveBeenCalled();
        expect(lock.prompts.support?.versionId).toBe("version_4");
        expect(result.unchanged).toEqual(["support"]);
      });
    });

    describe("when the file is behind the server and unchanged since its version", () => {
      beforeEach(async () => {
        mockSync.mockResolvedValue({ action: "up_to_date", prompt: teammatePrompt });
        await pushPrompts({ config, lock, promptsApiService, result });
      });

      /** @scenario Pushing an unchanged file that is behind the server brings the newer text into the file */
      it("writes the newer version into the file before locking it", () => {
        expect(mockReplacePromptFile.mock.calls[0]?.[0].filePath).toBe(filePath);
        expect(writtenFile()).toEqual({
          model: "openai/gpt-5-mini",
          modelParameters: { max_tokens: 200 },
          messages: teammatePrompt.messages,
          response_format: {
            name: "support",
            schema: {
              type: "object",
              properties: { category: { type: "string" }, score: { type: "number" } },
              required: ["category", "score"],
              additionalProperties: false,
            },
          },
          parameters: { tone: "formal" },
        });
        expect(lock.prompts.support).toEqual({
          version: 3,
          versionId: "version_3",
          materialized: filePath,
        });
      });

      it("writes the file while the lock still names the old version", async () => {
        lock.prompts.support = { version: 2, versionId: "version_2", materialized: filePath };
        const versionsAtWrite: (number | undefined)[] = [];
        mockReplacePromptFile.mockImplementationOnce(() => {
          versionsAtWrite.push(lock.prompts.support?.version);
          throw new Error("disk full");
        });
        await pushPrompts({ config, lock, promptsApiService, result });

        expect(versionsAtWrite).toEqual([2]);
        expect(lock.prompts.support.version).toBe(2);
        expect(result.errors).toEqual([{ name: "support", error: "disk full" }]);
      });

      it("reports the prompt as pulled", () => {
        expect(result.fetched).toEqual([{ name: "support", version: 3, versionSpec: "latest" }]);
        expect(result.unchanged).toEqual([]);
        expect(result.pushed).toEqual([]);
      });

      /** @scenario The push after that does not bring the old text back */
      it("sends the newer text on the next push", async () => {
        vi.mocked(FileManager.loadLocalPrompt).mockReturnValue((writtenFile() ?? baseFile) as any);
        await pushPrompts({ config, lock, promptsApiService, result: newResult() });

        expect(mockSync).toHaveBeenLastCalledWith(
          expect.objectContaining({
            localVersion: 3,
            configData: expect.objectContaining({
              prompt: "teammate text",
              messages: [{ role: "user", content: "{{input}}" }],
              max_tokens: 200,
              outputs,
            }),
            parameters: { tone: "formal" },
          }),
        );
      });
    });

    describe("when pulling the newer version would damage the file", () => {
      const expectNothingChanged = () => {
        expect(mockReplacePromptFile).not.toHaveBeenCalled();
        expect(lock.prompts.support?.version).toBe(2);
        expect(result.errors.map(({ name }) => name)).toEqual(["support"]);
      };

      /** @scenario An edit saved while the push is running is kept */
      it("keeps an edit saved while the sync request was pending, even in a comment", async () => {
        vi.mocked(FileManager.readPromptFile)
          .mockReturnValueOnce("model: openai/gpt-5-mini")
          .mockReturnValue("# a note\nmodel: openai/gpt-5-mini");
        mockSync.mockResolvedValue({ action: "up_to_date", prompt: teammatePrompt });
        await pushPrompts({ config, lock, promptsApiService, result });

        expectNothingChanged();
      });

      /** @scenario A version the CLI could not load again is not written */
      it("refuses a version with a message without text", async () => {
        mockSync.mockResolvedValue({
          action: "up_to_date",
          prompt: { ...teammatePrompt, messages: [{ role: "user", content: "" }] },
        });
        await pushPrompts({ config, lock, promptsApiService, result });

        expectNothingChanged();
      });
    });

    describe("when a local file cannot hold all of the newer version", () => {
      const defaultJsonOutput = {
        identifier: "answer",
        type: "json_schema",
        json_schema: {
          type: "object",
          properties: { result: { type: "string" } },
          required: ["result"],
        },
      };
      const newerPrompt = (overrides: Record<string, unknown>) => ({
        version: 3,
        versionId: "version_3",
        model: "openai/gpt-5-mini",
        prompt: "look at {{photo}}",
        messages: [{ role: "system", content: "look at {{photo}}" }],
        inputs: [
          { identifier: "input", type: "str" },
          { identifier: "photo", type: "str" },
        ],
        outputs: [{ identifier: "output", type: "str" }],
        parameters: {},
        ...overrides,
      });
      const imageInputs = [
        { identifier: "input", type: "str" },
        { identifier: "photo", type: "image" },
      ];

      beforeEach(() => {
        vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
          ...baseFile,
          messages: [{ role: "system", content: "look at {{photo}}" }],
        } as any);
      });

      afterEach(() => {
        vi.restoreAllMocks();
      });

      /** @scenario A newer version a local file cannot hold is not pulled or locked */
      it.each([
        ["outputs", { outputs: [defaultJsonOutput] }],
        ["outputs", { outputs: [{ identifier: "note", type: "str" }, defaultJsonOutput] }],
        ["inputs", { inputs: imageInputs }],
        ["inputs", { inputs: [...imageInputs.slice(0, 1), { identifier: "unused", type: "str" }] }],
      ])("leaves the file and the lock alone and names the %s", async (part, overrides) => {
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
        mockSync.mockResolvedValue({ action: "up_to_date", prompt: newerPrompt(overrides) });
        await pushPrompts({ config, lock, promptsApiService, result });

        expect(mockReplacePromptFile).not.toHaveBeenCalled();
        expect(lock.prompts.support?.version).toBe(2);
        expect(result.unchanged).toEqual(["support"]);
        expect(log.mock.calls.flat().join("\n")).toContain(`cannot hold: ${part}`);
      });

      /** @scenario A newer version whose variables all are text is pulled */
      it("pulls it, and leaves out a setting that a push never sends", async () => {
        mockSync.mockResolvedValue({
          action: "up_to_date",
          prompt: newerPrompt({ temperature: 0.2, topP: 0.9 }),
        });
        await pushPrompts({ config, lock, promptsApiService, result });

        expect(writtenFile()).toMatchObject({ modelParameters: { temperature: 0.2 } });
        expect(lock.prompts.support?.version).toBe(3);
      });

      /** @scenario Taking the server's version warns about the parts a local file cannot hold */
      it.each([
        ["up_to_date", { prompt: newerPrompt({ inputs: imageInputs }) }],
        [
          "conflict",
          {
            conflictInfo: {
              localVersion: 2,
              remoteVersion: 3,
              differences: [],
              remoteConfigData: {
                model: "openai/gpt-5-mini",
                prompt: "look at {{photo}}",
                messages: [],
                inputs: imageInputs,
                outputs: [{ identifier: "output", type: "str" }],
              },
              remoteParameters: {},
            },
          },
        ],
      ])("warns when the remote version is forced on %s", async (action, answer) => {
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
        mockSync.mockResolvedValue({ action, ...answer });
        await pushPrompts({ config, lock, promptsApiService, result, forceResolution: "remote" });

        expect(lock.prompts.support?.version).toBe(3);
        expect(log.mock.calls.flat().join("\n")).toContain("cannot hold: inputs");
      });
    });

    describe("when the file is behind the server and changed since its version", () => {
      beforeEach(() => {
        mockSync.mockResolvedValue({
          action: "conflict",
          conflictInfo: {
            localVersion: 2,
            remoteVersion: 3,
            differences: ["prompt content changed"],
            remoteConfigData: {
              model: "openai/gpt-5-mini",
              prompt: "teammate text",
              messages: [{ role: "user", content: "{{input}}" }],
              inputs: [{ identifier: "input", type: "str" }],
              outputs,
              max_tokens: 200,
            },
            remoteParameters: {},
          },
        });
      });

      /** @scenario Taking the server's version in a conflict keeps its structured output */
      it("keeps the response_format of the remote version it locks", async () => {
        await pushPrompts({ config, lock, promptsApiService, result, forceResolution: "remote" });

        expect(writtenFile()).toMatchObject({
          messages: teammatePrompt.messages,
          response_format: { name: "support" },
        });
        expect(lock.prompts.support?.version).toBe(3);
      });

      /** @scenario Taking the local version in a conflict saves its structured output */
      it("saves the response_format of the local file", async () => {
        vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
          ...baseFile,
          response_format: {
            name: "support",
            schema: { type: "object", properties: { reply: { type: "string" } } },
          },
        } as any);
        mockUpdate.mockResolvedValue({ version: 4, versionId: "version_4" });
        await pushPrompts({ config, lock, promptsApiService, result, forceResolution: "local" });

        expect(mockUpdate).toHaveBeenCalledWith(
          "support",
          expect.objectContaining({ outputs: [{ identifier: "reply", type: "str" }] }),
        );
        expect(lock.prompts.support?.version).toBe(4);
      });

      /** @scenario Taking the local version keeps a JSON Schema output nobody edited */
      it("keeps the platform's JSON Schema output when the file has the same schema", async () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const schema = { type: "object", properties: { answer: { type: "string" } } };
        const remoteOutputs = [{ identifier: "reply", type: "json_schema", json_schema: schema }];
        const answer = await promptsApiService.sync({ name: "support", configData: {} as any });
        answer.conflictInfo!.remoteConfigData.outputs = remoteOutputs as any;
        vi.mocked(FileManager.loadLocalPrompt).mockReturnValue({
          ...baseFile,
          response_format: { name: "reply", schema },
        } as any);
        mockUpdate.mockResolvedValue({
          version: 4,
          versionId: "version_4",
          outputs: remoteOutputs,
        });
        await pushPrompts({ config, lock, promptsApiService, result, forceResolution: "local" });

        expect(mockUpdate).toHaveBeenCalledWith(
          "support",
          expect.objectContaining({ outputs: remoteOutputs }),
        );
        expect(log.mock.calls.flat().join("\n")).toContain("cannot hold: outputs");
        log.mockRestore();
      });

      /** @scenario Taking a local version without structured output removes it on the server */
      it("saves the plain text output of a local file without a response_format", async () => {
        mockUpdate.mockResolvedValue({ version: 4, versionId: "version_4" });
        await pushPrompts({ config, lock, promptsApiService, result, forceResolution: "local" });

        expect(mockUpdate).toHaveBeenCalledWith(
          "support",
          expect.objectContaining({ outputs: [{ identifier: "output", type: "str" }] }),
        );
      });

      /** @scenario Aborting a conflict leaves the file and the locked version alone */
      it("keeps the locked version when the person aborts", async () => {
        mockQuestion.mockImplementation((_text: string, answer: (choice: string) => void) =>
          answer("a"),
        );
        await pushPrompts({ config, lock, promptsApiService, result });

        expect(mockReplacePromptFile).not.toHaveBeenCalled();
        expect(lock.prompts.support?.version).toBe(2);
        expect(result.errors).toEqual([{ name: "support", error: "Push aborted due to conflict" }]);
      });
    });
  });
});
