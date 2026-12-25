const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g;

/** The `{{name}}` references in a judge's prompt, each once, in order; dotted names stay whole. */
export function promptVariablesOf(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(PLACEHOLDER)].flatMap(([, name]) => name ?? []))];
}

/** The text a judge is asked with: its messages when it is written as messages, else its prompt. */
export function judgeTextOf(
  settings: Readonly<Record<string, unknown>> | null | undefined,
): string {
  const messages: unknown[] = Array.isArray(settings?.messages) ? settings.messages : [];
  const texts = messages
    .map((message) => (message as { content?: unknown } | null)?.content)
    .filter((content): content is string => typeof content === "string" && content.trim() !== "");
  if (texts.length > 0) return texts.join("\n");

  return typeof settings?.prompt === "string" ? settings.prompt : "";
}
