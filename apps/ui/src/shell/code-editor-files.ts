import loader from "@monaco-editor/loader";

/** Where this build serves the code editor's files; written by vite/code-editor-files.ts. */
declare const __LW_CODE_EDITOR_FILES__: string;

/**
 * Points every code editor in the app at the files the app serves. The loader is one shared
 * instance and downloads nothing until the first editor opens.
 */
export function serveCodeEditorFilesFromApp(files: string = __LW_CODE_EDITOR_FILES__): void {
  loader.config({ paths: { vs: files } });
}
