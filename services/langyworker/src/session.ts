/**
 * pi AgentSession wiring: model from models.json, state under the worker home,
 * auto-compaction on, pi's retry loop on (model-retry.ts), and a resource
 * loader whose only tools are inline. Subagents are child sessions on the same runtime.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type ExtensionAPI,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";

import type { LangyWorkerConfig } from "./config.js";
import { guidedSkillRefusal } from "./guided-kickoff.js";
import { closingLineRefusal, midSetupLineRefusal } from "./guided-turn-end.js";
import { MODEL_RETRY_MAX_ATTEMPTS, installModelRetry } from "./model-retry.js";
import { writeModelsJson } from "./models.js";
import { lastAssistantError } from "./runner.js";
import {
  CODE_ACCESS_TOOL_NAME,
  LOCAL_TOOL_NAMES,
  createLocalWorkspaceExtension,
} from "./tools/local-workspace.js";
import {
  NOTIFY_TOOL_NAME,
  OFFER_NOTIFICATIONS_TOOL_NAME,
  createNotifyExtension,
  notifyLedgerFromEntries,
} from "./tools/notify.js";
import { QUESTION_TOOL_NAME, createQuestionExtension } from "./tools/question.js";
import { createSandboxPathsExtension } from "./tools/sandbox-paths.js";
import { SAY_TOOL_NAME, createSayExtension, repeatedLineRefusal } from "./tools/say.js";
import { SECRET_SNIPPET_TOOL_NAME, createSecretSnippetExtension } from "./tools/secret-snippet.js";
import { SKILL_TOOL_NAME, createSkillExtension } from "./tools/skill.js";
import {
  SUBAGENT_DENIED_TOOL_NAMES,
  SUBAGENT_TOOL_NAME,
  SubagentRegistry,
  bindChildTurn,
  compactionThresholdFromEnv,
  createSubagentExtension,
  subagentCompactionSettings,
  principalFromEnv,
  type SpawnSubagent,
  type SubagentChild,
} from "./tools/subagent.js";
import { TODOWRITE_TOOL_NAME, createTodowriteExtension } from "./tools/todowrite.js";
import { createTurnContext, type TurnContext } from "./tools/turn-context.js";

export const ENABLED_TOOLS = [
  "read",
  "bash",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
  TODOWRITE_TOOL_NAME,
  SKILL_TOOL_NAME,
  QUESTION_TOOL_NAME,
  SAY_TOOL_NAME,
  SECRET_SNIPPET_TOOL_NAME,
  CODE_ACCESS_TOOL_NAME,
  NOTIFY_TOOL_NAME,
  OFFER_NOTIFICATIONS_TOOL_NAME,
  SUBAGENT_TOOL_NAME,
  ...LOCAL_TOOL_NAMES,
] as const;

/** A subagent's allowlist: the thinker's, minus nesting and every channel to the person. */
export const SUBAGENT_ENABLED_TOOLS: readonly string[] = ENABLED_TOOLS.filter(
  (name) => !SUBAGENT_DENIED_TOOL_NAMES.includes(name),
);

/**
 * The one channel through which the per-turn system prompt reaches pi, via a
 * `before_agent_start` extension result; the runner mutates the holder
 * before each prompt. `subagent` is the same turn's prompt for a child session.
 */
export type SystemPromptHolder = { current: string; subagent: string };

function createSystemPromptExtension(read: () => string): InlineExtension {
  return {
    name: "langy-system-prompt",
    factory: (pi: ExtensionAPI) => {
      pi.on("before_agent_start", async () => ({ systemPrompt: read() }));
    },
  };
}

export type CreateLangySessionOptions = {
  config: LangyWorkerConfig;
  home: string;
  /** Holder carrying the composed system prompt; recomposed per turn. */
  systemPrompt: SystemPromptHolder;
  /** Holder carrying the turn in flight; the local tools name it in every call. */
  turnContext: TurnContext;
};

export type LangySessionHandle = {
  session: AgentSession;
  /**
   * The session continues a persisted transcript this home already held (a
   * respawn after an idle reap or crash); the manager then skips the seed
   * and the prompt prefix stays byte-stable. False means a fresh session.
   */
  resumed: boolean;
};

/**
 * Resume the newest persisted session when the home still holds one; a
 * failed listing or a corrupt file degrades to a fresh session rather than
 * failing the spawn.
 */
export function openSessionManager({ home, sessionDir }: { home: string; sessionDir: string }): {
  sessionManager: SessionManager;
  resumed: boolean;
} {
  try {
    const sessionManager = SessionManager.continueRecent(home, sessionDir);
    return { sessionManager, resumed: sessionManager.getEntries().length > 0 };
  } catch {
    return { sessionManager: SessionManager.create(home, sessionDir), resumed: false };
  }
}

export async function createLangySession({
  config,
  home,
  systemPrompt,
  turnContext,
}: CreateLangySessionOptions): Promise<LangySessionHandle> {
  const agentDir = join(home, ".langy-pi");
  const generated = writeModelsJson({ agentDir, model: config.model, env: process.env });

  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: generated.modelsPath,
    modelsStorePath: join(agentDir, "models-store.json"),
  });
  const model = modelRuntime.getModel(generated.providerId, generated.modelId);
  if (!model) {
    throw new Error(
      `generated model ${generated.providerId}/${generated.modelId} did not load from ${generated.modelsPath}`,
    );
  }

  mkdirSync(config.sessionDir, { recursive: true, mode: 0o700 });

  const { sessionManager, resumed } = openSessionManager({
    home,
    sessionDir: config.sessionDir,
  });

  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: true },
    // pi enters its retry loop only when this is on; the attempts, the waits
    // and which failures retry come from installModelRetry below.
    retry: { enabled: true, maxRetries: MODEL_RETRY_MAX_ATTEMPTS },
  });

  const thinkingLevel = config.thinkingLevel ?? (config.model.reasoning ? "medium" : "off");
  const shared = { config, home, agentDir, turnContext };

  const spawnSubagent = createSubagentSpawner({
    ...shared,
    model,
    modelRuntime,
    thinkingLevel,
    systemPrompt: () => systemPrompt.subagent,
  });
  const subagentExtension = createSubagentExtension({
    registry: new SubagentRegistry(),
    spawn: spawnSubagent,
    // Read per call: the manager spawns this worker for, and reuses it only
    // on, turns whose project, user and key role match, so env is the turn's.
    currentTurn: () => {
      if (turnContext.turnId === null) throw new Error("A subagent can only run inside a turn.");
      return {
        principal: principalFromEnv(process.env),
        turnId: turnContext.turnId,
        guided: turnContext.guided,
      };
    },
  });

  const resourceLoader = await loadResources({
    ...shared,
    systemPrompt: () => systemPrompt.current,
    thinkerOnly: [
      subagentExtension,
      createQuestionExtension({ turnContext }),
      createNotifyExtension({ ledger: notifyLedgerFromEntries(sessionManager.getEntries()) }),
      createSayExtension({
        refuse: (text) =>
          closingLineRefusal({ text, calls: turnContext.calls }) ??
          midSetupLineRefusal({ text, continued: turnContext.continued }) ??
          repeatedLineRefusal({ text, calls: turnContext.calls }),
      }),
    ],
  });

  const { session } = await createAgentSession({
    cwd: home,
    agentDir,
    model,
    thinkingLevel,
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
    tools: [...ENABLED_TOOLS],
  });
  installModelRetry({ session });

  return { session, resumed };
}

type LangyModel = NonNullable<ReturnType<ModelRuntime["getModel"]>>;

type SharedSessionParts = {
  config: LangyWorkerConfig;
  home: string;
  agentDir: string;
  turnContext: TurnContext;
};

/**
 * The extensions every session carries, plus the thinker's own (subagent and
 * every channel to the person). Built fresh
 * per session, since pi instantiates a loader's extensions once on reload.
 */
async function loadResources({
  config,
  home,
  agentDir,
  turnContext,
  systemPrompt,
  thinkerOnly = [],
}: SharedSessionParts & {
  systemPrompt: () => string;
  thinkerOnly?: InlineExtension[];
}): Promise<DefaultResourceLoader> {
  const resourceLoader = new DefaultResourceLoader({
    cwd: home,
    agentDir,
    noExtensions: true,
    noSkills: true,
    noContextFiles: true,
    systemPromptOverride: systemPrompt,
    extensionFactories: [
      createSystemPromptExtension(systemPrompt),
      createTodowriteExtension(),
      createSkillExtension({
        skillsDir: config.skillsDir,
        disabledSkills: config.disabledSkills,
        refuse: (name) => guidedSkillRefusal({ name, guided: turnContext.guided }),
      }),
      ...thinkerOnly,
      createSecretSnippetExtension(),
      // Registers `bash` in place of pi's built-in: the extension's tool wins
      // the name in the session's registry.
      createLocalWorkspaceExtension({ turnContext, sandboxCwd: home }),
      createSandboxPathsExtension({ home }),
    ],
  });
  await resourceLoader.reload();
  return resourceLoader;
}

/**
 * Child sessions on the thinker's model runtime and home, each with its own turn
 * context that every run rebinds to the asking turn (bindChildTurn). Rebound, not
 * respawned: the runtime and env are the thinker's own, so they are never stale.
 */
function createSubagentSpawner({
  model,
  modelRuntime,
  thinkingLevel,
  systemPrompt,
  ...shared
}: SharedSessionParts & {
  model: LangyModel;
  modelRuntime: ModelRuntime;
  thinkingLevel: NonNullable<LangyWorkerConfig["thinkingLevel"]>;
  systemPrompt: () => string;
}): SpawnSubagent {
  return async (): Promise<SubagentChild> => {
    const compaction = subagentCompactionSettings({
      contextWindow: model.contextWindow,
      ...thresholdOverride(),
    });
    const childContext = createTurnContext();
    const { session } = await createAgentSession({
      cwd: shared.home,
      agentDir: shared.agentDir,
      model,
      thinkingLevel,
      modelRuntime,
      resourceLoader: await loadResources({ ...shared, turnContext: childContext, systemPrompt }),
      sessionManager: SessionManager.inMemory(shared.home),
      settingsManager: SettingsManager.inMemory({
        compaction: { enabled: true, ...compaction },
        retry: { enabled: true, maxRetries: MODEL_RETRY_MAX_ATTEMPTS },
      }),
      tools: [...SUBAGENT_ENABLED_TOOLS],
    });
    installModelRetry({ session });

    let compactions = 0;
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "compaction_end" && event.result && !event.aborted) compactions++;
    });
    return {
      run: async ({ prompt, binding }) => {
        bindChildTurn({ childContext, binding });
        try {
          return await runChildTask({ session, prompt, signal: binding.signal });
        } finally {
          bindChildTurn({ childContext, binding: { ...binding, turnId: null, guided: false } });
        }
      },
      compactions: () => compactions,
      dispose: () => {
        unsubscribe();
        session.dispose();
      },
    };
  };
}

function thresholdOverride(): { thresholdTokens?: number } {
  const thresholdTokens = compactionThresholdFromEnv(process.env);
  return thresholdTokens === undefined ? {} : { thresholdTokens };
}

/** One task on a child: the thinker's stop reaches it, and a failed run throws its cause. */
async function runChildTask({
  session,
  prompt,
  signal,
}: {
  session: AgentSession;
  prompt: string;
  signal?: AbortSignal | undefined;
}): Promise<string> {
  if (signal?.aborted) throw new Error("The subagent was stopped before it started.");
  const onAbort = () => void session.abort().catch(() => undefined);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await session.prompt(prompt);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  if (signal?.aborted) throw new Error("The subagent was stopped.");
  const failure = lastAssistantError(session.agent.state.messages);
  if (failure) throw new Error(`The subagent failed: ${failure.message}`);
  return session.getLastAssistantText() ?? "";
}
