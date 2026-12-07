/**
 * The versioned prompt holding the question's words, at production's tag or one version by number.
 * eval.ts fetches it; this file names the request and reads the answer, so a run says which version
 * it scored. No runtime import of the SDK here: the PR test job never builds it.
 */
import {
  SIGN_UP_DECISION_PROMPT_HANDLE,
  parseSignUpDecisionPrompt,
  type SignUpDecisionPrompt,
} from "./question.ts";

/** Which version a run reads: the tagged one production asks with, or one by number. */
export type PromptSelector =
  | Readonly<{ kind: "tag"; tag: string }>
  | Readonly<{ kind: "version"; version: number }>;

/** The SDK's `prompts.get` options naming that version; it takes a version number as text. */
export type PromptRequest = Readonly<{ tag: string }> | Readonly<{ version: string }>;

/** The prompt as the SDK answers it, as far as the run reads it. */
export type FetchedPrompt = Readonly<{ prompt?: string; version?: number; versionId?: string }>;

/** The prompt a run scores: which version it is, how it was picked, and its words. */
export type QuestionPrompt = Readonly<{
  handle: string;
  version: number;
  versionId?: string;
  selector: PromptSelector;
  words: SignUpDecisionPrompt;
}>;

export function promptRequestOf({ selector }: { selector: PromptSelector }): PromptRequest {
  return selector.kind === "tag" ? { tag: selector.tag } : { version: String(selector.version) };
}

/** The handle and the tag or version a run would read, for the dry run, which reads nothing. */
export function formatPromptRequest({ selector }: { selector: PromptSelector }): string {
  const which = selector.kind === "tag" ? `tag ${selector.tag}` : `version ${selector.version}`;
  return `${SIGN_UP_DECISION_PROMPT_HANDLE}, ${which}`;
}

/** The fetched prompt read as the question's words; anything else stops the run, never quoting. */
export function questionPromptOf({
  selector,
  fetched,
}: {
  selector: PromptSelector;
  fetched: FetchedPrompt;
}): QuestionPrompt {
  const named = `Prompt ${SIGN_UP_DECISION_PROMPT_HANDLE}`;
  const picked = selector.kind === "tag" ? ` (tag ${selector.tag})` : "";
  const { version } = fetched;
  if (version === undefined) throw new Error(`${named}${picked} came back with no version`);
  if (selector.kind === "version" && version !== selector.version) {
    throw new Error(`${named} came back as v${version}, not the v${selector.version} asked for`);
  }
  const parsed = parseSignUpDecisionPrompt({ text: fetched.prompt ?? "" });
  if (parsed.kind === "invalid") {
    throw new Error(`${named} v${version}${picked} is not the question's shape: ${parsed.reason}`);
  }
  return {
    handle: SIGN_UP_DECISION_PROMPT_HANDLE,
    version,
    ...(fetched.versionId === undefined ? {} : { versionId: fetched.versionId }),
    selector,
    words: parsed.prompt,
  };
}

/** Every target's metadata: its model and the prompt version; the SDK has no run-level field. */
export function targetMetadataOf({
  model,
  prompt,
}: {
  model: string;
  prompt: QuestionPrompt;
}): Record<string, string | number> {
  return {
    model,
    prompt: prompt.handle,
    prompt_version: prompt.version,
    ...(prompt.versionId === undefined ? {} : { prompt_version_id: prompt.versionId }),
  };
}

/** The prompt version the run scored and how it was picked, printed with the results. */
export function formatPromptLine({ prompt }: { prompt: QuestionPrompt }): string {
  const { selector } = prompt;
  const picked = selector.kind === "tag" ? `tag ${selector.tag}` : "by version";
  return `Prompt: ${prompt.handle} v${prompt.version} (${picked})`;
}
