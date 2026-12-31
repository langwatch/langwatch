/**
 * The text of a page the agent judge opened, pure: an HTML page without its markup, any other text
 * as it is, nothing for a page that is not text (ADR-293).
 * @see modules/evaluation/specs/online-evaluation-agent-judge.feature
 */

/** Elements whose content is no text a person reads. */
const UNREAD_ELEMENTS: ReadonlySet<string> = new Set(["script", "style", "svg", "template"]);
const TEXT_TYPES: ReadonlySet<string> = new Set([
  "application/json",
  "application/xml",
  "application/xhtml+xml",
]);
const HTML_TYPES: ReadonlySet<string> = new Set(["text/html", "application/xhtml+xml"]);

/** Where the unread element that opens at this tag ends; the page's end when it never does. */
function endOfUnread({ lower, name, from }: { lower: string; name: string; from: number }): number {
  const end = lower.indexOf(`</${name}`, from);
  return end === -1 ? lower.length : end;
}

/** The page's words, with every tag read as a space. It is only read, never shown as a page. */
function textOfHtml(html: string): string {
  const parts: string[] = [];
  // Lowered once: a page of many small elements would be copied for each of them.
  const lower = html.toLowerCase();
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) break;
    parts.push(html.slice(at, open));
    const close = html.indexOf(">", open);
    if (close === -1) return parts.join(" ");
    const [name = ""] = lower.slice(open + 1, Math.min(close, open + 20)).split(/[\s/>]/, 1);
    at = UNREAD_ELEMENTS.has(name) ? endOfUnread({ lower, name, from: close }) : close + 1;
  }
  return [...parts, html.slice(at)].join(" ");
}

export type JudgePage = { kind: "text"; text: string } | { kind: "not_text" };

/** What the judge is given of a page: its text, or that it holds none. */
export function judgePageOf({
  mediaType,
  bytes,
}: {
  mediaType: string;
  bytes: Uint8Array;
}): JudgePage {
  const [type = ""] = mediaType.toLowerCase().split(";", 1);
  const plain = type.trim();
  if (!plain.startsWith("text/") && !TEXT_TYPES.has(plain)) return { kind: "not_text" };
  const text = new TextDecoder().decode(bytes);
  if (!HTML_TYPES.has(plain)) return { kind: "text", text };
  return { kind: "text", text: textOfHtml(text).replaceAll(/\s+/g, " ").trim() };
}
