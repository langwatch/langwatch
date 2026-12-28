/**
 * @vitest-environment node
 * @see specs/ui/code-editor-files.feature
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import loader from "@monaco-editor/loader";
import { describe, expect, it, vi } from "vitest";

import { serveCodeEditorFilesFromApp } from "../../src/shell/code-editor-files";
import { codeEditorFiles, codeEditorFilesPlugin, codeEditorPackage } from "../code-editor-files";

type Handler = (request: { url: string }, response: object, next: () => void) => void;

/** Calls a plugin hook the way Vite does, with a stand-in for what the hook reaches. */
function hook(name: "generateBundle" | "configureServer", context: object, ...input: unknown[]) {
  const plugin = codeEditorFilesPlugin();
  return Reflect.apply(plugin[name] as (...args: unknown[]) => unknown, context, input);
}

describe("given the code editor's files", () => {
  const { directory, servedAt } = codeEditorPackage();

  /** @scenario "The build carries every file of the code editor" */
  it("puts every file of the installed version in the build", () => {
    const emitFile = vi.fn();
    hook("generateBundle", { emitFile });

    const emitted = emitFile.mock.calls.map(([file]) => file.fileName);
    expect(servedAt).toMatch(/^assets\/monaco-editor-\d+\.\d+\.\d+\/vs$/);
    expect(emitted).toHaveLength(codeEditorFiles().length);
    expect(emitted).toEqual(
      expect.arrayContaining([
        `${servedAt}/loader.js`,
        `${servedAt}/editor/editor.main.js`,
        `${servedAt}/editor/editor.main.css`,
        expect.stringMatching(/\/assets\/editor\.worker-[^/]+\.js$/),
        expect.stringMatching(/\/assets\/ts\.worker-[^/]+\.js$/),
        expect.stringMatching(/\/python-[^/]+\.js$/),
      ]),
    );
  });

  /** @scenario "The dev server serves the same files at the same path" */
  it("answers a file on the dev server and passes on any other path", () => {
    const use = vi.fn<(route: string, handler: Handler) => void>();
    hook("configureServer", {}, { middlewares: { use } });
    const [route, handler] = use.mock.calls[0]!;
    const response = { setHeader: vi.fn(), end: vi.fn() };
    const next = vi.fn();

    handler({ url: "/loader.js?v=1" }, response, next);
    expect(route).toBe(`/${servedAt}`);
    expect(response.setHeader).toHaveBeenCalledWith("Content-Type", "text/javascript");
    expect(response.end).toHaveBeenCalledWith(readFileSync(path.join(directory, "loader.js")));
    expect(next).not.toHaveBeenCalled();

    handler({ url: "/../../package.json" }, response, next);
    expect(next).toHaveBeenCalledOnce();
    expect(response.end).toHaveBeenCalledOnce();
  });

  /** @scenario "Every code editor reads its files from the app" */
  it("points the loader the editors share at the app's own path", () => {
    const here = createRequire(import.meta.url);
    const editors = createRequire(
      createRequire(
        path.resolve(import.meta.dirname, "../../../../modules/evaluator/browser/package.json"),
      ).resolve("@monaco-editor/react"),
    );
    expect(editors.resolve("@monaco-editor/loader")).toBe(here.resolve("@monaco-editor/loader"));

    const config = vi.spyOn(loader, "config");
    const init = vi.spyOn(loader, "init");
    serveCodeEditorFilesFromApp(`/${servedAt}`);

    expect(config).toHaveBeenCalledWith({ paths: { vs: `/${servedAt}` } });
    expect(init).not.toHaveBeenCalled();
  });
});
