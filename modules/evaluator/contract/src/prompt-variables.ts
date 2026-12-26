/** Every text a judge is asked with: its messages when it has them, else its prompt. */
export function judgeTextsOf(
  settings: Readonly<Record<string, unknown>> | null | undefined,
): string[] {
  const messages: unknown[] = Array.isArray(settings?.messages) ? settings.messages : [];
  const texts = messages
    .map((message) => (message as { content?: unknown } | null)?.content)
    .filter((content): content is string => typeof content === "string" && content.trim() !== "");
  if (texts.length > 0) return texts;

  return typeof settings?.prompt === "string" ? [settings.prompt] : [];
}

/** Those texts as one, for the names they read. */
export function judgeTextOf(
  settings: Readonly<Record<string, unknown>> | null | undefined,
): string {
  return judgeTextsOf(settings).join("\n");
}
