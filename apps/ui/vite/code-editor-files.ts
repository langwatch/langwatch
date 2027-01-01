/**
 * Serves the code editor's files (Monaco) from the app itself, so an editor opens without any
 * outside server. The version in the path lets a browser keep the files for good.
 * Spec: specs/ui/code-editor-files.feature
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type { Plugin } from "vite";

type CodeEditorPackage = {
  /** The folder on disk that holds the files. */
  directory: string;
  /** The path under the site root the files answer at, without a leading slash. */
  servedAt: string;
};

export function codeEditorPackage(): CodeEditorPackage {
  const manifest = createRequire(import.meta.url).resolve("monaco-editor/package.json");
  const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
  return {
    directory: path.join(path.dirname(manifest), "min", "vs"),
    servedAt: `assets/monaco-editor-${version}/vs`,
  };
}

/** Every file of the editor, relative to its folder, with forward slashes. */
export function codeEditorFiles(): string[] {
  return readdirSync(codeEditorPackage().directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => path.relative(codeEditorPackage().directory, file).split(path.sep).join("/"));
}

export function codeEditorFilesPlugin(): Plugin {
  const { directory, servedAt } = codeEditorPackage();
  return {
    name: "langwatch:code-editor-files",
    config: () => ({ define: { __LW_CODE_EDITOR_FILES__: JSON.stringify(`/${servedAt}`) } }),
    configureServer(server) {
      const files = new Set(codeEditorFiles());
      server.middlewares.use(`/${servedAt}`, (request, response, next) => {
        const file = (request.url ?? "").split("?")[0]?.slice(1) ?? "";
        if (!files.has(file)) return next();
        response.setHeader("Content-Type", file.endsWith(".css") ? "text/css" : "text/javascript");
        response.end(readFileSync(path.join(directory, file)));
      });
    },
    generateBundle() {
      for (const file of codeEditorFiles()) {
        this.emitFile({
          type: "asset",
          fileName: `${servedAt}/${file}`,
          source: readFileSync(path.join(directory, file)),
        });
      }
    },
  };
}
