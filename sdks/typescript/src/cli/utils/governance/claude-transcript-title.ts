/**
 * A claude session's first typed prompt, from the head of its transcript: the title
 * the hook sends back when it drops claude's placeholder name. Never throws.
 * Spec: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */
import { closeSync, openSync, readSync } from "node:fs";

import { sessionTitleFromPrompt } from "./session-context";

/** The first prompt sits in the first few lines; a long transcript is never read whole. */
const MAX_HEAD_BYTES = 512 * 1024;

/** The first line of the first prompt a person typed, or null. */
export function readClaudeFirstPromptTitle(transcriptPath: string | undefined): string | null {
  if (!transcriptPath) return null;
  const head = readHead(transcriptPath);
  if (head === null) return null;
  const lines = head.split("\n");
  // The last line may be cut mid-record by the byte bound.
  if (head.length >= MAX_HEAD_BYTES) lines.pop();
  for (const line of lines) {
    const text = promptTextOf(line);
    if (text === null) continue;
    const title = sessionTitleFromPrompt(text);
    if (title !== null) return title;
  }
  return null;
}

function readHead(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(MAX_HEAD_BYTES);
    const read = readSync(fd, buffer, 0, MAX_HEAD_BYTES, 0);
    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Nothing to do about a descriptor that will not close.
      }
    }
  }
}

/** A typed prompt's text, or null for every other kind of line. */
function promptTextOf(line: string): string | null {
  if (!line.includes('"type":"user"')) return null;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof record !== "object" || record === null) return null;
  const entry = record as Record<string, unknown>;
  // A subagent's brief and claude's own injected turns are not the person's words.
  if (entry.type !== "user" || entry.isSidechain === true || entry.isMeta === true) return null;
  const message = entry.message as Record<string, unknown> | undefined;
  if (message?.role !== "user") return null;
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  // A tool result rides a user line too; only typed text counts.
  const texts = content.flatMap((part: unknown) => {
    const block = part as Record<string, unknown> | null;
    return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
  });
  return texts.length > 0 ? texts.join("\n") : null;
}
