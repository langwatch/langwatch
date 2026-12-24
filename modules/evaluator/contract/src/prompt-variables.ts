const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;

/** The `{{name}}` references in a judge's prompt, each once, in order; dotted names stay whole. */
export function promptVariablesOf(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(PLACEHOLDER)].flatMap(([, name]) => name ?? []))];
}
