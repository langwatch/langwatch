import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ModelRegistrySyncTask } from "../model-registry-sync.task.ts";

describe("ModelRegistrySyncTask", () => {
  it("is named model-registry-sync", () => {
    const task = ModelRegistrySyncTask.create({ apiKey: () => "sk-or-test" });
    expect(task.name).toBe("model-registry-sync");
  });

  describe("when no OpenRouter API key is configured", () => {
    it("refuses to run", async () => {
      const task = ModelRegistrySyncTask.create({ apiKey: () => undefined });
      const controller = new AbortController();

      await expect(task.run({ args: [], signal: controller.signal })).rejects.toThrow(
        "OPENROUTER_API_KEY environment variable is not set",
      );
    });
  });

  describe("when OpenRouter's raw model pricing cannot be fetched", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    /** @scenario "The sync refuses to write the catalogue when OpenRouter's raw pricing is unavailable" */
    it("fails before writing the catalogue", async () => {
      const catalogPath = fileURLToPath(
        new URL("../../../../contract/src/catalog/model-catalog.json", import.meta.url),
      );
      const writtenAt = fs.statSync(catalogPath).mtimeMs;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("unavailable", { status: 503 })),
      );
      const task = ModelRegistrySyncTask.create({ apiKey: () => "sk-or-test" });

      await expect(task.run({ args: [], signal: new AbortController().signal })).rejects.toThrow(
        "OpenRouter raw model pricing is unavailable",
      );
      expect(fs.statSync(catalogPath).mtimeMs).toBe(writtenAt);
    });
  });
});
