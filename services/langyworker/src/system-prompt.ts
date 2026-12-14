/**
 * Per-turn system prompt: persona + role + turn `system` block + AGENTS.md last,
 * since the model weighs the prompt's end most. Direct assignment does NOT
 * survive `prompt()`; a `before_agent_start` handler returns it from a holder instead.
 */

/**
 * Which session the prompt is for: the thinker talks to the person and
 * delegates, a subagent does one task for the thinker. Absent adds no role section.
 */
export type SystemPromptRole = "thinker" | "subagent";

/** Adapted from Laze's subagent guidance: the thinker keeps its context small. */
export const THINKER_GUIDANCE = [
  "## Work through subagents",
  "",
  "You are the thinker: plan, decide and talk to the person here. Hand the work itself to a",
  "subagent with the `subagent` tool: reading files and long documents, querying LangWatch with",
  "the CLI, scanning traces or logs, any command with long output, and drafting text or code.",
  "A subagent starts knowing only its brief, so give it the ask, the rules that apply and the",
  "names, ids and paths it needs. Ask it for a short summary with just the numbers, ids and",
  "paths you need, and act on that.",
  "When a task repeats or follows on from one a subagent already did, pass that subagent's id as",
  "`reuse_id`: it keeps what it read. Every `subagent` result lists the ones you can reuse.",
  "Do a single quick lookup yourself when writing the brief would take longer than the lookup.",
  "Never pull a big file or a long output into this conversation: read only the lines you need,",
  "or delegate. A subagent cannot talk to the person or start subagents of its own, so anything",
  "the person should read comes from you.",
].join("\n");

/** What a child session is told: one task, a short summary, no person to talk to. */
export const SUBAGENT_GUIDANCE = [
  "## You are a subagent",
  "",
  "Langy's thinker gave you one task. Do it with your tools, then finish with a short summary",
  "for the thinker: the answer first, then only the ids, paths and numbers it needs. Never paste",
  "whole files or long outputs into the summary. You cannot talk to the person: if you need",
  "something only they know, say so in the summary. The thinker may give you a follow-up task",
  "later; you keep what you have already read.",
].join("\n");

const ROLE_GUIDANCE: Record<SystemPromptRole, string> = {
  thinker: THINKER_GUIDANCE,
  subagent: SUBAGENT_GUIDANCE,
};

export type SystemPromptParts = {
  personaPrompt: string;
  agentsMd: string;
  turnSystem?: string;
  role?: SystemPromptRole;
};

export function composeSystemPrompt({
  personaPrompt,
  agentsMd,
  turnSystem,
  role,
}: SystemPromptParts): string {
  const roleGuidance = role ? ROLE_GUIDANCE[role] : undefined;
  const sections = [personaPrompt, roleGuidance, turnSystem, agentsMd]
    .map((section) => section?.trim() ?? "")
    .filter((section) => section.length > 0);
  return sections.join("\n\n");
}

/**
 * A resume seed (handoff digest from a previous worker) is prepended to the
 * turn prompt, clearly labeled so the model reads it as context, not as the
 * user's words.
 */
export function prependResumeSeed({ prompt, seed }: { prompt: string; seed: string }): string {
  return [
    "[Resumed conversation: digest of the previous worker's session. Newest messages last; the oldest may be truncated.]",
    seed,
    "[End of digest. The user's current message follows.]",
    "",
    prompt,
  ].join("\n");
}
