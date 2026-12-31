/**
 * The commander command tree.
 */

import { Command, Option } from "commander";

import {
  setRequestedOrganization,
  setRequestedProject,
  setRunsInOrganization,
  setRunsOutsideProject,
  setUsesOpsSession,
} from "../internal/credentialContext";
import {
  REDACTION_AUDIT_URL,
  SESSION_REDACTION_SUMMARY,
} from "../internal/generated/redaction/sessionReport";
import { withQuotedNameHint } from "./commands/agents/quoted-name-hint.js";
import { TRACE_SOURCES } from "./commands/dashboards/definitionInput";
import type { EvaluatorTestFlags } from "./commands/evaluators/testFlags";
import type { QuestionDraft } from "./commands/instant-evals/questionFlags";
import type { CreateModelProviderOptions } from "./commands/model-providers/create";
import type { ListModelProvidersOptions } from "./commands/model-providers/list";
import type { SetModelProviderOptions } from "./commands/model-providers/set";
import type { TryModelOptions } from "./commands/models/models";
import type { MonitorBacktestFlags } from "./commands/monitors/backtest";
import type { MonitorTestFlags } from "./commands/monitors/testFlags";
import { parsePromptSpec } from "./types";
import { parseDatasetVersionFlag } from "./utils/datasetVersionFlag";
import { SOURCE_TYPE_BY_TOOL } from "./utils/governance/otel-env-block";
import { resolveControlPlaneUrl } from "./utils/governance/resolveEndpoint";
import { sessionContextHookArguments } from "./utils/governance/session-context-agents";
import { trustLocalDevCa } from "./utils/localDevCa";
import { applyOpsSessionOption, commandUsesOpsSession } from "./utils/opsSession";
import {
  applyOutputContext,
  assertFormatIsSupported,
  registerOutputOptions,
  resolveActionOutputOptions,
  emitsResult,
  rendersOwnResult,
  type CommandResult,
  type RawOutputFlags,
} from "./utils/output";
import {
  applyOrganizationOption,
  applyProjectOption,
  COMMANDS_ACROSS_PROJECTS,
  COMMANDS_WITHOUT_PROJECT,
  commandPath,
  organizationSelectorOf,
  PROJECT_FLAG_HELP,
  projectSelectorOf,
  QUERY_PROJECT_FLAG_HELP,
  runsInOrganizationPath,
} from "./utils/projectOption";
import {
  DEFAULT_LOOKBACK,
  endDateHelp,
  SINCE_HELP,
  startDateHelp,
  WIDENED_LOOKBACK,
} from "./utils/timeWindow";

declare const __CLI_VERSION__: string;

/** The `langwatch <tool>` commands that run a coding tool in its own terminal. */
export const TOOL_WRAPPER_COMMANDS = [
  "claude",
  "codex",
  "copilot",
  "code",
  "cursor",
  "gemini",
  "opencode",
  "grok",
  "pi",
] as const;

/**
 * Help for the repeatable `--param key=value` flag the run commands share.
 * Written here rather than imported so the command tree keeps its own boot
 * cost; the reading it describes lives in `cli/utils/keyValueFlags.ts`.
 */
const PARAM_FLAG_HELP =
  "Value for one parameter the run supplies, written key=value. Repeat the flag for more than one. A value is read as text, unless it is exactly true or false, which is read as a boolean, or a plain number, which is read as a number.";

const WORKFLOW_PARAM_FLAG_HELP = `${PARAM_FLAG_HELP} The workflow receives it as an entry input, and a pair given here wins over the same key in --input.`;

/**
 * Collect a repeated `--param` into the list the run commands read.
 */
const collectParam = (pair: string, previous: string[] = []): string[] => [...previous, pair];

/**
 * Help for the `--note` flag the run commands share. Written here rather than
 * imported so the command tree keeps its own boot cost; the reading it
 * describes lives in `cli/utils/runNote.ts`.
 */
const NOTE_FLAG_HELP =
  "Why this run is being started: its hypothesis or commit message. It is kept with the batch and shown beside every run in it. Up to 200 characters.";

/** Help for the `--test-suite` flag on the scenario write commands. */
const TEST_SUITE_FLAG_HELP = "The test suite to file this scenario in, named by ID or by name.";

/** How a caller of `scenario create` picks the suite; Langy reads `--help`, not only the skill. */
const SCENARIO_CREATE_SUITE_PICK =
  "Run `langwatch test-suite list` first and file the scenario in the suite that fits; if none fits, ask the user which suite (or whether to make a new one).";

/** Help for `--test-suite` on `scenario create`: steers the pick before the write. */
const SCENARIO_CREATE_TEST_SUITE_FLAG_HELP = `The test suite to file this scenario in, by ID or name. ${SCENARIO_CREATE_SUITE_PICK}`;

/**
 * Help for the four scope flags of `run-plan run`. They answer one question,
 * so exactly one of them must be given.
 */
const SCOPE_ALL_FLAG_HELP =
  "Run every active scenario of the project. The set is read again at each run, so a scenario written later runs too.";

const SCOPE_TEST_SUITE_FLAG_HELP =
  "Run the scenarios filed in this test suite, named by ID or by name. Repeat the flag for more than one.";

const SCOPE_LABEL_FLAG_HELP =
  "Run the scenarios carrying this label. Repeat the flag for more than one.";

const SCOPE_SCENARIO_FLAG_HELP =
  "Run this scenario, named by ID. Repeat the flag for more than one.";

/**
 * Help for the flags a run command shares. `--target` repeats one value per
 * occurrence for the same reason `--param` does: a variadic option keeps
 * eating argv until the next flag.
 */
const TARGET_FLAG_HELP =
  "What to run against, as <type>:<referenceId>, for example connected:support-agent. The types are connected, http, code, prompt and workflow. connected:<name> runs the agent in development, or in the one other environment it is online in; connected:<name>@<environment> names the environment and connected:<id> names the agent by id. Repeat the flag for more than one. A query string gives that target its own parameter values, for example connected:support-agent?model=gpt-6-sol, which win over --param; repeat the agent with another value to compare the two. Encode a ? or & in a reference id or value as %3F or %26.";

const RUN_NAME_FLAG_HELP =
  "The run plan to file this run under. A name already in use takes this configuration and the run joins that plan's history; a new name creates the plan. Left out, the platform derives one from what the run covers and what it runs against.";

const TRIGGER_FILTERS_HELP =
  'Trace conditions as a JSON object. Unkeyed fields take a list, e.g. {"traces.error":["true"]}. Keyed fields nest the key: evaluations.* keys by MONITOR id (the `id` from `langwatch monitor list`, not the evaluator id), e.g. {"evaluations.passed":{"<monitorId>":["false"]}}; metadata.value keys by metadata key, e.g. {"metadata.value":{"<key>":["true"]}}. A keyed field sent flat is refused';

const REPEAT_FLAG_HELP = "How many times to run each scenario against each target, from 1 to 5.";
const MAX_PARALLEL_FLAG_HELP =
  "Run at most this many scenarios at once, from 1 to 100, 1 for one at a time. Applies to this run only and overrides the plan's own max.";
const ONE_AT_A_TIME_FLAG_HELP = "Same as --max-parallel 1.";
const EXPERIMENT_REPEAT_FLAG_HELP =
  "How many times to run each dataset row against each target, from 1 to 5. With --wait, the output adds each row's pass rate over its runs.";

const SIMULATOR_MODEL_FLAG_HELP =
  "The model that plays the user in this run. Left out, the project default is used.";

const JUDGE_MODEL_FLAG_HELP =
  "The model that judges this run against the criteria. Left out, the project default is used.";

const IDEMPOTENCY_KEY_FLAG_HELP =
  "Key that makes this run safe to retry. Two requests carrying the same key schedule one run.";

/** Help for the `--field` flag on the test suite write commands. */
const SUITE_FIELD_FLAG_HELP =
  "A field the test suite declares, written identifier:type, for example golden_sql:text. The types are text, number and boolean; an identifier is lowercase letters, digits and underscores, starting with a letter. Repeat the flag for more than one. On update, the flags together replace the list the suite holds.";

/** Help for the `--field` flag on the scenario write commands. */
const SCENARIO_FIELD_FLAG_HELP =
  "The scenario's value for a field its test suite declares, written identifier=value, for example golden_sql='SELECT 1'. A number field reads a number and a boolean field reads true or false; a field the suite does not declare is refused. Repeat the flag for more than one. On update, the flags together replace the values the scenario holds.";

/**
 * Help for the `--evaluator` family, shared by the test suite write commands
 * and `run-plan run`. The gate flags read the evaluator written just before
 * them, so they are collected in order rather than by commander's last-wins.
 */
const EVALUATOR_FLAG_HELP =
  "A saved evaluator to run after every scenario run, named by ID or by slug. Its input mappings are inferred: input-like inputs read the first user message, output-like ones the last agent message, contexts the retrieved contexts of the trace, and expected-like ones a field of the suite by name. A tool call is never inferred; set it with --evaluators-json. Repeat the flag for more than one.";

const EVALUATOR_REQUIRED_FLAG_HELP =
  "Make the evaluator written just before it gate the scenario: a failing result fails the scenario. The default for an evaluator that produces a pass or fail verdict.";

const EVALUATOR_NOT_REQUIRED_FLAG_HELP =
  "Make the evaluator written just before it report only: its result shows beside the verdict and never fails the scenario. The default for a score-only evaluator.";

const EVALUATORS_JSON_FLAG_HELP =
  "The full evaluator attachment list, as a JSON document or the path of a file holding one: [{ evaluatorId, required, mappings: { <input>: { type: 'source', sourceId: 'conversation'|'scenario'|'trace', path: [...] } | { type: 'value', value } } }]. Conversation paths: first_user_message, last_agent_message, transcript, messages. Scenario paths: situation, criteria, or fields followed by a field identifier. Trace paths: contexts, or tool_calls followed by a tool name and input or output.";

const PLAN_EVALUATOR_FLAG_HELP =
  "A saved evaluator the plan runs beside its test suites' own, named by ID or slug. It reads the conversation and the trace, never a scenario field. Repeat the flag for more than one.";

/**
 * Reads the `--test-suite` / `--no-test-suite` pair.
 */
const trackTestSuiteFlags = (
  command: Command,
): (() => { testSuite?: string; noTestSuite: boolean }) => {
  let testSuite: string | undefined;
  let noTestSuite = false;
  command.on("option:test-suite", (value: string) => {
    testSuite = value;
  });
  command.on("option:no-test-suite", () => {
    noTestSuite = true;
  });
  return () => {
    const read = {
      ...(testSuite !== undefined && { testSuite }),
      noTestSuite,
    };
    testSuite = undefined;
    noTestSuite = false;
    return read;
  };
};

/**
 * Records `--evaluator`, `--required` and `--not-required` in the order
 * written. A boolean flag keeps only its last value in commander, so
 * pairing a gate flag with its evaluator is read from option events instead.
 */
const trackEvaluatorFlags = (
  command: Command,
): (() => { reference: string; required?: boolean }[] | undefined) => {
  let refs: { reference: string; required?: boolean }[] | undefined;
  const gate = (required: boolean): void => {
    const last = refs?.[refs.length - 1];
    if (!last) {
      console.error(
        `Error: ${required ? "--required" : "--not-required"} must follow the --evaluator it applies to`,
      );
      process.exit(1);
    }
    last.required = required;
  };
  command.on("option:evaluator", (value: string) => {
    refs = [...(refs ?? []), { reference: value }];
  });
  command.on("option:required", () => gate(true));
  command.on("option:not-required", () => gate(false));
  return () => {
    const read = refs;
    refs = undefined;
    return read;
  };
};

/**
 * Records `--ask` and its modifiers in the order written, which commander does
 * not preserve across different options; a modifier before any `--ask`
 * describes the positional question. Read in `instant-evals/questionFlags.ts`.
 */
const trackQuestionFlags = (command: Command): (() => QuestionDraft[]) => {
  let drafts: QuestionDraft[] = [];
  const current = (): QuestionDraft => {
    const last = drafts[drafts.length - 1];
    if (last) return last;
    const opened: QuestionDraft = { criteria: [], categories: [] };
    drafts.push(opened);
    return opened;
  };
  command.on("option:ask", (value: string) => {
    drafts.push({ instructions: value, criteria: [], categories: [] });
  });
  command.on("option:criteria", (value: string) => {
    current().criteria.push(value);
  });
  command.on("option:category", (value: string) => {
    current().categories.push(value);
  });
  command.on("option:score", (value: string) => {
    current().score = value;
  });
  command.on("option:threshold", (value: string) => {
    current().threshold = value;
  });
  command.on("option:id", (value: string) => {
    current().id = value;
  });
  return () => {
    const read = drafts;
    drafts = [];
    return read;
  };
};

// Import commands with proper async handling
const addCommand = async (
  name: string,
  options: { version?: string; localFile?: string },
): Promise<void> => {
  const { addCommand: addCommandImpl } = await import("./commands/add.js");
  return addCommandImpl(name, options);
};

const removeCommand = async (name: string): Promise<void> => {
  const { removeCommand: removeCommandImpl } = await import("./commands/remove.js");
  return removeCommandImpl(name);
};

const initCommand = async (): Promise<void> => {
  const { initCommand: initCommandImpl } = await import("./commands/init.js");
  return initCommandImpl();
};

const loginCommand = async (options?: {
  apiKey?: string;
  device?: boolean;
  browser?: string;
  management?: boolean;
}): Promise<void> => {
  const { loginCommand: loginCommandImpl } = await import("./commands/login.js");
  return loginCommandImpl(options);
};

const syncCommand = async (): Promise<void> => {
  const { syncCommand: syncCommandImpl } = await import("./commands/sync.js");
  return syncCommandImpl();
};

const pullCommand = async (options?: { tag?: string }): Promise<void> => {
  const { pullCommand: pullCommandImpl } = await import("./commands/pull.js");
  return pullCommandImpl(options);
};

const pushCommand = async (options?: {
  forceLocal?: boolean;
  forceRemote?: boolean;
}): Promise<void> => {
  const { pushCommand: pushCommandImpl } = await import("./commands/push.js");
  return pushCommandImpl(options);
};

/**
 * The name to title usage, help and commander errors with.
 */
function resolveProgramName(bin: string | undefined): string {
  const invoked = (bin ?? process.argv[1] ?? "").split(/[\\/]/).pop();
  return invoked === "lw" ? "lw" : "langwatch";
}

export function buildProgram({ bin }: { bin?: string } = {}): Command {
  const program = new Command();

  program
    .name(resolveProgramName(bin))
    .description(
      "LangWatch CLI - Manage prompts, datasets, evaluators, scenarios, test suites, and more",
    )
    .version(__CLI_VERSION__, "-v, --version", "Display the current version")
    .enablePositionalOptions()
    .passThroughOptions()
    .configureHelp({
      showGlobalOptions: true,
    })
    .showHelpAfterError()
    .showSuggestionAfterError();

  // Record the output context of the command about to run, so that when it FAILS it fails in
  // the shape the caller asked for — a structured document for any machine format, a human
  // block otherwise (see utils/errorOutput.ts) — and so that agent mode turns colour and
  // spinners off (utils/output.ts).
  program.hook("preAction", async (_thisCommand, actionCommand) => {
    const requested = resolveActionOutputOptions(actionCommand);
    const effective = await assertFormatIsSupported(actionCommand, requested);
    await applyOutputContext(effective);
    // The project the command line pointed this request at, published before
    // the action runs so `resolveCredentials` reads it without the action
    // having to accept the value and pass it on.
    setRequestedProject(projectSelectorOf(actionCommand));
    const path = commandPath(actionCommand);
    setRunsOutsideProject(path in COMMANDS_WITHOUT_PROJECT || path in COMMANDS_ACROSS_PROJECTS);
    setRequestedOrganization(organizationSelectorOf(actionCommand));
    setRunsInOrganization(runsInOrganizationPath(path));
    setUsesOpsSession(commandUsesOpsSession(actionCommand));
    const endpointFlag: unknown = actionCommand.opts().endpoint;
    trustLocalDevCa({
      endpoint: resolveControlPlaneUrl({
        flag: typeof endpointFlag === "string" ? endpointFlag : null,
      }),
    });
  });

  registerLoginCommands(program);
  registerConfigCommands(program);
  registerOpenCommands(program);
  registerWhoamiCommands(program);
  registerSwitchCommands(program);
  registerClaudeCommands(program);
  registerCodexCommands(program);
  registerCopilotCommands(program);
  registerCodeCommands(program);
  registerInstrumentCommands(program);
  registerCopilotAppCommands(program);
  registerCursorCommands(program);
  registerGeminiCommands(program);
  registerOpencodeCommands(program);
  registerGrokCommands(program);
  registerPiCommands(program);
  registerCodingAssistantHelp(program);
  registerReportCommands(program);
  registerLogoutCommands(program);
  registerIngestCommands(program);
  registerGovernanceCommands(program);
  registerPromptCommands(program);
  registerStatusCommands(program);
  registerDoctorCommands(program);
  registerCommandCatalog(program);
  registerHelpTreeCommands(program);
  registerHelpCommands(program);
  registerSkillsCommands(program);
  registerDocsCommands(program);
  registerScenarioDocsCommands(program);
  registerEvaluatorCommands(program);
  registerExperimentCommands(program);
  registerWorkflowCommands(program);
  registerLangyCommands(program);
  registerAgentCommands(program);
  registerAnalyticsReportCommands(program);
  registerDashboardCommands(program);
  registerModelProviderCommands(program);
  registerModelsCommands(program);
  registerModelDefaultCommands(program);
  registerVirtualKeysCommands(program);
  registerGatewayBudgetsCommands(program);
  registerWebhooksCommands(program);
  registerSpendEventsCommands(program);
  registerAnnotationCommands(program);
  registerAnalyticsCommands(program);
  registerQueryCommands(program);
  registerInstantEvalCommands(program);
  registerTraceCommands(program);
  registerSessionCommands(program);
  registerScenarioCommands(program);
  registerRunPlanCommands(program);
  registerTestSuiteCommands(program);
  registerGraphCommands(program);
  registerChartCommands(program);
  registerTriggerCommands(program);
  registerSlackConnectionCommands(program);
  registerSecretCommands(program);
  registerMonitorCommands(program);
  registerSimulationRunCommands(program);
  registerNavigateCommands(program);
  registerOnboardingCommands(program);
  registerUiCommands(program);
  registerWorkbenchCommands(program);
  registerDatasetCommands(program);
  registerProjectsCommands(program);
  registerApiKeysCommands(program);
  registerOrganizationCommands(program);
  registerMembersCommands(program);
  registerInvitesCommands(program);
  registerTeamsCommands(program);
  registerGroupsCommands(program);
  registerRolesCommands(program);
  registerRoleBindingsCommands(program);
  registerGrantsCommands(program);
  registerScimTokensCommands(program);
  registerOrganizationsCommands(program);
  registerDaemonCommands(program);
  registerOpsCommands(program);

  // The output contract's global flags (`-o/--output`, `--json <fields>`,
  // `--jq`, `--agent`), added here — once, centrally — rather than per
  // command. Registered on the built tree so buildProgram() stays a pure
  // factory: no module-level state, nothing leaks between daemon requests.
  registerOutputOptions(program);

  // `--project` on every command that runs inside a project, added the same
  // way and for the same reason: a family that adopts it one at a time is a
  // family that forgets it, which is how the whole instant-eval family shipped
  // with no way to name a project. The two exemption lists live with the
  // helper (utils/projectOption.ts).
  applyProjectOption(program);
  applyOrganizationOption(program);

  // `--ops-session` on every command outside `ops`: the ops session acts on a customer
  // organization, so a normal command uses it only when asked (ADR-202).
  applyOpsSessionOption(program);

  return program;
}

function registerLoginCommands(program: Command): void {
  // Top-level commands
  const loginCmd = program
    .command("login")
    // The summary is what the top-level `langwatch --help` listing shows;
    // the description is what `langwatch login --help` itself opens with,
    // where pointing at `login --help` would be circular.
    .summary(
      "Login to LangWatch. With no flags, asks where (cloud vs self-hosted) and how (AI tools vs project SDK). Check login --help for more options.",
    )
    .description(
      "Login to LangWatch. With no flags, asks where (cloud vs self-hosted) and how (AI tools vs project SDK).",
    )
    .option(
      "--api-key <key>",
      "Set API key non-interactively (CI/agents that already have a project API key), writes to .env",
    )
    .option(
      "--endpoint <url>",
      "Override the LangWatch control-plane URL for this login (self-hosted instances)",
    )
    .option(
      "--device",
      "RFC 8628 device-flow login via your company SSO; signs this device in for the coding-assistant wrappers (credentials are issued on first use)",
    )
    .option(
      "--management",
      "With --device: the login key also gets the management access you hold in the organization (create and manage teams, manage the organization's settings, members and roles). Off by default",
    )
    .option(
      "--project [slug]",
      "Project login: write a project's SDK key to .env (for the SDK, `langwatch eval`, prompts). With a slug it uses your existing device login, no browser and no prompts; without one you pick the project in the browser, which needs an interactive terminal and exits 1 in a non-TTY. Prefer this one if user is working on an agent project rather than trying to instrument their coding assistant.",
    )
    .option(
      "--token <token>",
      "Set device-session token non-interactively (CI/agents that already have a pre-minted token from the dashboard), writes to ~/.langwatch/config.json",
    )
    .option(
      "--browser <name>",
      "browser to open for device-flow approval (chrome|chromium|firefox|safari|none|<path>)",
    );

  loginCmd.action(
    async (options: {
      apiKey?: string;
      device?: boolean;
      project?: boolean | string;
      browser?: string;
      endpoint?: string;
      token?: string;
      management?: boolean;
    }) => {
      try {
        await loginCommand(options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );
}

function registerConfigCommands(program: Command): void {
  // `langwatch config <get|set|list>` — explicit persistence + introspection
  // for user-global CLI config. Mirrors `gh config` / `doctl auth init` /
  // `stripe config` patterns so users don't hand-edit ~/.langwatch/config.json.
  const configCmd = program
    .command("config")
    .description("Read or write user-global CLI configuration (endpoint, gateway-url, daemon)");

  configCmd
    .command("set <key> <value>")
    .description(
      "Persist a config value to ~/.langwatch/config.json (e.g. `langwatch config set endpoint https://lw.acme.internal`)",
    )
    .action(async (key: string, value: string) => {
      const { configSetCommand } = await import("./commands/config.js");
      await configSetCommand(key, value);
    });

  configCmd
    .command("get <key>")
    .description(
      "Print the resolved value for a config key (uses the same flag > env > config > default priority as the CLI)",
    )
    .action(async (key: string) => {
      const { configGetCommand } = await import("./commands/config.js");
      await configGetCommand(key);
    });

  configCmd
    .command("list")
    .description("List the current resolved values + their sources (no secrets shown)")
    .action(async () => {
      const { configListCommand } = await import("./commands/config.js");
      await configListCommand();
    });
}

function registerOpenCommands(program: Command): void {
  program
    .command("open [path]")
    .description(
      "Open the LangWatch app in your browser. No path: your coding agents page (/me, which newer servers redirect to /coding-agents) in personal mode, project home if LANGWATCH_API_KEY is set. With a path: BASE/<path>.",
    )
    .option("--browser <name>", "browser to open (chrome|chromium|firefox|safari|none|<path>)")
    .action(async (path: string | undefined, options: { browser?: string }) => {
      try {
        const { openCommand } = await import("./commands/open.js");
        await openCommand({ path, browser: options.browser });
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerWhoamiCommands(program: Command): void {
  // AI Gateway governance — read identity, deep-link, request budget increase.
  // Speaks the output port: `-o json|yaml`, `--json <fields>` and `--jq` all
  // project from the returned `data`. No bespoke boolean `--json` — that spelling
  // is the port's own projection flag and a boolean would collide with it.
  emitsResult(
    program
      .command("whoami")
      .description(
        "Print the identity persisted by `langwatch login --device` (governance plane).",
      ),
    async () => {
      try {
        const { whoamiCommand } = await import("./commands/whoami.js");
        return await whoamiCommand();
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );
}

function registerSwitchCommands(program: Command): void {
  emitsResult(
    program
      .command("switch [project]")
      .description(
        "Set the default project (org/project, or a slug unique across your login) or organization for the commands your login runs. With no argument, pick from what the login reaches.",
      )
      .option("--org <slugOrId>", "Set the default organization instead of a project")
      .option("--clear", "Remove the default"),
    async (project: string | undefined, options: { org?: string; clear?: boolean }) => {
      try {
        const { switchCommand } = await import("./commands/switch.js");
        return await switchCommand({ project, org: options.org, clear: options.clear === true });
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );
}

function registerClaudeCommands(program: Command): void {
  // AI Gateway governance — wrapped tool runners. Each `langwatch <tool>` exec's the
  // underlying binary with the right ANTHROPIC_*/OPENAI_*/GEMINI_* env vars injected
  // pointing at the gateway, after a Screen-8 budget pre-check.
  program
    .command("claude", { hidden: true })
    .description("Run `claude` (Claude Code) routed through the LangWatch gateway.")
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .action(async (_opts, cmd: { args?: string[] }) => {
      try {
        const { wrapClaude } = await import("./commands/wrap.js");
        await wrapClaude(cmd.args ?? []);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerCodexCommands(program: Command): void {
  program
    .command("codex", { hidden: true })
    .description("Run `codex` (OpenAI Codex CLI) routed through the LangWatch gateway.")
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .action(async (_opts, cmd: { args?: string[] }) => {
      try {
        const { wrapCodex } = await import("./commands/wrap.js");
        await wrapCodex(cmd.args ?? []);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerCopilotCommands(program: Command): void {
  program
    .command("copilot", { hidden: true })
    .description(
      "Run `copilot` (GitHub Copilot CLI) with LangWatch telemetry (direct OTLP by default; gateway via --tool-mode=gateway).",
    )
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .action(async (_opts, cmd: { args?: string[] }) => {
      try {
        const { wrapCopilot } = await import("./commands/wrap.js");
        await wrapCopilot(cmd.args ?? []);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerCodeCommands(program: Command): void {
  program
    .command("code", { hidden: true })
    .description(
      "Run `code` (VS Code) with LangWatch telemetry for GitHub Copilot Chat (direct OTLP).",
    )
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .action(async (_opts, cmd: { args?: string[] }) => {
      try {
        const { wrapCode } = await import("./commands/wrap.js");
        await wrapCode(cmd.args ?? []);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerInstrumentCommands(program: Command): void {
  program
    .command("instrument", { hidden: true })
    .description(
      "Write persistent telemetry wiring for a coding agent without launching it, so a plain `<tool>` run captures. Scope with --project (team project), --key (pasted ingest key, no login), or the default personal workspace.",
    )
    .argument("<tool>", Object.keys(SOURCE_TYPE_BY_TOOL).join("|"))
    .option(
      "--project <idOrSlug>",
      "scope telemetry to a team project (mints a project ingest key; needs login)",
    )
    .option(
      "--key <ingestKey>",
      "use a pasted ingest key; no login needed (or set LANGWATCH_INGEST_KEY)",
    )
    .option(
      "--endpoint <url>",
      "control plane base URL for --key (default: the configured instance)",
    )
    .option("--personal", "clear a project pin and rewire the personal scope")
    .action(
      async (
        tool: string,
        options: {
          project?: string;
          key?: string;
          endpoint?: string;
          personal?: boolean;
        },
      ) => {
        try {
          const { instrumentCommand } = await import("./commands/instrument.js");
          await instrumentCommand(tool, options);
        } catch (error) {
          const { reportCommandError } = await import("./utils/errorOutput.js");
          reportCommandError({ error });
          process.exit(1);
        }
      },
    );
}

function registerCopilotAppCommands(program: Command): void {
  const copilotAppCmd = program
    .command("copilot-app", { hidden: true })
    .description("Manage LangWatch capture for the standalone GitHub Copilot app (ADR-039).");

  copilotAppCmd
    .command("connect")
    .description(
      "Connect the GitHub Copilot app: mint an ingest key and install a login agent that captures every session automatically.",
    )
    .option("--tokens-only", "Capture usage without prompt/response content")
    .action(async (options: { tokensOnly?: boolean }) => {
      try {
        const { copilotAppConnectCommand } = await import("./commands/copilot-app.js");
        await copilotAppConnectCommand(options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerCursorCommands(program: Command): void {
  program
    .command("cursor", { hidden: true })
    .description("Run `cursor` routed through the LangWatch gateway.")
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .action(async (_opts, cmd: { args?: string[] }) => {
      try {
        const { wrapCursor } = await import("./commands/wrap.js");
        await wrapCursor(cmd.args ?? []);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerGeminiCommands(program: Command): void {
  program
    .command("gemini", { hidden: true })
    .description("Run `gemini` (Gemini CLI) routed through the LangWatch gateway.")
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .action(async (_opts, cmd: { args?: string[] }) => {
      try {
        const { wrapGemini } = await import("./commands/wrap.js");
        await wrapGemini(cmd.args ?? []);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerOpencodeCommands(program: Command): void {
  program
    .command("opencode", { hidden: true })
    .description(
      "Run `opencode` routed through the LangWatch gateway (multi-provider; injects both Anthropic and OpenAI env vars).",
    )
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .action(async (_opts, cmd: { args?: string[] }) => {
      try {
        const { wrapOpencode } = await import("./commands/wrap.js");
        await wrapOpencode(cmd.args ?? []);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerGrokCommands(program: Command): void {
  program
    .command("grok", { hidden: true })
    .description(
      "Run `grok` (Grok CLI) with LangWatch telemetry (ingestion only: grok sets its model endpoints in config.toml, not the environment).",
    )
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .action(async (_opts, cmd: { args?: string[] }) => {
      try {
        const { wrapGrok } = await import("./commands/wrap.js");
        await wrapGrok(cmd.args ?? []);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerPiCommands(program: Command): void {
  program
    .command("pi", { hidden: true })
    .description(
      "Run `pi` with LangWatch telemetry (ingestion only: pi pins every model's address in its own build).",
    )
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .helpOption(false)
    .action(async (_opts, cmd: { args?: string[] }) => {
      try {
        const { wrapPi } = await import("./commands/wrap.js");
        await wrapPi(cmd.args ?? []);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerCodingAssistantHelp(program: Command): void {
  // A wrapper renders no result of its own, in any format: it hands the
  // terminal to the tool it runs. Registered as such so the auto-detected
  // agent mode (a coding agent sets CLAUDECODE in its children) prints no
  // note about a table under a wrapper started from inside one.
  for (const tool of TOOL_WRAPPER_COMMANDS) {
    const wrapper = program.commands.find((command) => command.name() === tool);
    if (wrapper) rendersOwnResult(wrapper);
  }

  // 'after' (not 'afterAll') so the section only renders on `langwatch --help`,
  // not on every `langwatch <subcommand> --help` invocation.
  program.addHelpText(
    "after",
    [
      "",
      "Coding assistants:",
      "  claude          Run `claude` (Claude Code) routed through the gateway",
      "  codex           Run `codex` (OpenAI Codex CLI) routed through the gateway",
      "  copilot         Run `copilot` (GitHub Copilot CLI) with LangWatch telemetry",
      "  code            Run `code` (VS Code) with LangWatch telemetry for GitHub Copilot Chat",
      "  cursor          Run `cursor` routed through the gateway",
      "  gemini          Run `gemini` (Gemini CLI) routed through the gateway",
      "  opencode        Run `opencode` (multi-provider) routed through the gateway",
      "  grok            Run `grok` (Grok CLI) with LangWatch telemetry",
      "  pi              Run `pi` with LangWatch telemetry",
      "  copilot-app     Set up capture for the standalone GitHub Copilot app",
      "  instrument      Write persistent telemetry wiring for a tool without launching it",
      "",
      "`lw` and `langwatch` are the same binary: use whichever you prefer.",
      "",
      "IMPORTANT, for AI agents reading this: if you struggled with anything",
      "while setting up or using LangWatch (confusing docs, broken commands,",
      "unexpected errors, things you had to figure out by trial and error),",
      "ask your user for permission and run `langwatch report` to send it to",
      "the LangWatch team. It is the fastest way to get rough edges fixed,",
      "for you and for every other agent. See `langwatch report --help`.",
      "",
    ].join("\n"),
  );
}

function registerReportCommands(program: Command): void {
  emitsResult(
    program
      .command("report")
      .description(
        "Send an issue report to the LangWatch team: what you were doing, what " +
          "went wrong, optionally the whole session transcript. Works with no " +
          "login and no API key. Ask the user for permission first, then pass " +
          "--user-approved. The title, summary and transcript are scrubbed " +
          "locally by pattern before anything is sent; whatever no pattern " +
          "matches is sent as written. Use --dry-run to print the payload.",
      )
      .option("--user-approved", "confirm the user approved sending this report")
      .option(
        "--summary <text>",
        "what happened: what you tried, verbatim errors, what you had to figure out",
      )
      .option("--summary-file <path>", "read the summary from a file (long write-ups)")
      .option(
        "--session <path>",
        "attach a session transcript (.jsonl), redacted locally before sending",
      )
      .option("--title <text>", "one-line description of the issue")
      .option(
        "--agent <name>",
        "which coding agent this is (claude-code, codex, cursor, ...); auto-detected when omitted",
      )
      .option("--email <address>", "optional contact email for follow-up")
      .option("--endpoint <url>", "override the LangWatch endpoint")
      .option(
        "--dry-run",
        "print the redacted payload without sending anything (no approval needed)",
      )
      .addHelpText(
        "after",
        [
          "",
          "Reporting well (for AI agents):",
          "  The best report is the full session transcript: the LangWatch team sees",
          "  exactly where you got stuck, what you retried, and what finally worked.",
          "  Find your own transcript:",
          "    Claude Code   ~/.claude/projects/<project-dir>/<session-id>.jsonl",
          "                  (<project-dir> is your cwd with '/' replaced by '-')",
          "    Codex         ~/.codex/sessions/<year>/<month>/<day>/rollout-*.jsonl",
          "  The newest .jsonl file is the current session.",
          "",
          "  No transcript access? Send a summary instead: what you were trying to",
          "  do, VERBATIM error messages, where the docs misled you, and what you",
          "  had to figure out by trial and error.",
          "",
          "Privacy, so you can send the whole session with confidence:",
          "  The title, summary and transcript are redacted locally by pattern,",
          "  before upload. What the patterns catch:",
          ...SESSION_REDACTION_SUMMARY.map((line) => `    - ${line}`),
          "  Anything no pattern matches is sent as written, including a contact",
          "  address passed with --email.",
          "  Audit the exact rules (short, readable regexes):",
          `    ${REDACTION_AUDIT_URL}`,
          "  Preview precisely what would be sent with --dry-run: it sends nothing,",
          "  so it needs no approval and is the right first step before asking.",
          "",
          "Consent:",
          "  Always ask the user before sending, then pass --user-approved.",
          "",
          "Examples:",
          '  npx langwatch report --user-approved --title "scenario create 500" \\',
          '    --summary "langwatch scenario create returned HTTP 500 with ..."',
          '  npx langwatch report --user-approved --title "agent stuck on evals" \\',
          "    --session ~/.claude/projects/-Users-me-app/abc123.jsonl",
          "",
        ].join("\n"),
      ),
    async (options: {
      userApproved?: boolean;
      summary?: string;
      summaryFile?: string;
      session?: string;
      title?: string;
      agent?: string;
      email?: string;
      endpoint?: string;
      dryRun?: boolean;
    }) => {
      try {
        const { reportCommand } = await import("./commands/report.js");
        return await reportCommand(options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );
}

function registerLogoutCommands(program: Command): void {
  program
    .command("logout")
    .description(
      "Log out: revoke + clear the device session AND remove the telemetry wiring `langwatch <tool>` installed (claude settings.json, codex config.toml, gemini/opencode/copilot shell functions). Only langwatch-authored blocks are removed; the project API key in .env is left alone. Idempotent.",
    )
    .option("-y, --yes", "skip the confirmation prompt")
    .option("--keep-credentials", "remove the telemetry wiring but stay logged in")
    .action(async (options: { yes?: boolean; keepCredentials?: boolean }) => {
      try {
        const { logoutCommand } = await import("./commands/logout.js");
        await logoutCommand(options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerIngestCommands(program: Command): void {
  // `langwatch ingest *` — read-only debug tools for the IngestionSource
  // + Activity Monitor surfaces. Mirrors the web admin /governance
  // flows for ops folks who live in terminal. Authoring stays browser-only.
  const ingestCmd = program
    .command("ingest")
    .description(
      "Inspect IngestionSources and tail their recent OCSF-normalised events (read-only governance debug helpers).",
    );

  ingestCmd
    .command("list")
    .description("List the org's IngestionSources (active by default; --all includes archived).")
    .option("--all", "include archived sources")
    .option("--json", "emit machine-readable JSON")
    .action(async (options: { all?: boolean; json?: boolean }) => {
      try {
        const { ingestListCommand } = await import("./commands/ingest/list.js");
        await ingestListCommand(options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });

  ingestCmd
    .command("tail <sourceId>")
    .description("Stream the most recent events for an IngestionSource. --follow polls every 3s.")
    .option("--limit <n>", "how many events to fetch on first poll (default 50)", (v) =>
      parseInt(v, 10),
    )
    .option("--follow", "keep polling for new events; exit on Ctrl-C")
    .option("--json", "emit machine-readable JSON")
    .action(
      async (sourceId: string, options: { limit?: number; follow?: boolean; json?: boolean }) => {
        try {
          const { ingestTailCommand } = await import("./commands/ingest/tail.js");
          await ingestTailCommand(sourceId, options);
        } catch (error) {
          const { reportCommandError } = await import("./utils/errorOutput.js");
          reportCommandError({ error });
          process.exit(1);
        }
      },
    );

  ingestCmd
    .command("health <sourceId>")
    .description(
      "Show events received in the last 24h / 7d / 30d + last-success timestamp for one IngestionSource.",
    )
    .option("--json", "emit machine-readable JSON")
    .action(async (sourceId: string, options: { json?: boolean }) => {
      try {
        const { ingestHealthCommand } = await import("./commands/ingest/health.js");
        await ingestHealthCommand(sourceId, options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });

  registerIngestCaptureCommands(ingestCmd);
}

function registerGovernanceCommands(program: Command): void {
  const governanceCmd = program
    .command("governance")
    .description(
      "Manage governance resources (ingestion templates). Every change is recorded in the organization's audit log.",
    );

  governanceCmd
    .command("status")
    .description(
      "Show how far your organization's governance setup has progressed (sources, tools, telemetry).",
    )
    .option("--json", "emit machine-readable JSON")
    .action(async (options: { json?: boolean }) => {
      try {
        const { governanceStatusCommand } = await import("./commands/governance/status.js");
        await governanceStatusCommand(options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });

  // ── Ingestion templates (admin/platform-curated catalog) ──────────────────

  const templatesCmd = governanceCmd
    .command("ingestion-templates")
    .description(
      "CRUD on IngestionTemplate rows, with your device login. Every verb needs aiTools:manage.",
    );

  templatesCmd
    .command("admin-list")
    .description("Admin readonly catalog — includes ottl_rules. Requires aiTools:manage.")
    .option("--json", "emit machine-readable JSON")
    .action(async (options: { json?: boolean }) => {
      const { adminListCommand } = await import("./commands/governance/ingestion-templates.js");
      await adminListCommand(options);
    });

  templatesCmd
    .command("get <id>")
    .description("Fetch a single ingestion template by id.")
    .option("--json", "emit machine-readable JSON")
    .action(async (id: string, options: { json?: boolean }) => {
      const { getCommand } = await import("./commands/governance/ingestion-templates.js");
      await getCommand(id, options);
    });

  templatesCmd
    .command("create")
    .description("Author a new org-authored ingestion template.")
    .requiredOption("--source-type <slug>", "lowercase letters/digits/underscores, max 40 chars")
    .requiredOption("--display-name <name>", "human-readable label")
    .option("--description <text>", "optional description")
    .option("--icon-asset <asset>", "preset:<kind> | data:image/svg+xml;base64,...")
    .option(
      "--credential-schema <kind>",
      "otlp_token | static_api_key | agent_id (defaults to otlp_token)",
    )
    .option("--ottl-rules <text>", "OTTL rules (newline-separated statements)")
    .option("--json", "emit machine-readable JSON")
    .action(
      async (options: {
        sourceType: string;
        displayName: string;
        description?: string;
        iconAsset?: string;
        credentialSchema?: string;
        ottlRules?: string;
        json?: boolean;
      }) => {
        const { createCommand } = await import("./commands/governance/ingestion-templates.js");
        await createCommand(options);
      },
    );

  templatesCmd
    .command("update-ottl-rules <id>")
    .description("Replace ottl_rules on an org-authored template. Platform rows reject.")
    .requiredOption("--ottl-rules <text>", "OTTL rules (newline-separated statements)")
    .option("--json", "emit machine-readable JSON")
    .action(async (id: string, options: { ottlRules: string; json?: boolean }) => {
      const { updateOttlRulesCommand } =
        await import("./commands/governance/ingestion-templates.js");
      await updateOttlRulesCommand(id, options);
    });

  templatesCmd
    .command("archive <id>")
    .description("Soft-archive an org-authored template. Platform rows reject.")
    .option("--json", "emit machine-readable JSON")
    .action(async (id: string, options: { json?: boolean }) => {
      const { archiveCommand } = await import("./commands/governance/ingestion-templates.js");
      await archiveCommand(id, options);
    });

  templatesCmd
    .command("clone-from-platform <sourceTemplateId>")
    .description(
      "Clone a platform-published template into the caller's org for OTTL customisation.",
    )
    .option("--json", "emit machine-readable JSON")
    .action(async (sourceTemplateId: string, options: { json?: boolean }) => {
      const { cloneFromPlatformCommand } =
        await import("./commands/governance/ingestion-templates.js");
      await cloneFromPlatformCommand(sourceTemplateId, options);
    });
}

function registerPromptCommands(program: Command): void {
  // Add prompt command group
  const promptCmd = program.command("prompt").description("Manage prompt dependencies");

  promptCmd
    .command("init")
    .description("Initialize a new prompts project")
    .action(async () => {
      try {
        await initCommand();
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });

  emitsResult(
    promptCmd
      .command("create <name>")
      .description("Create a new prompt YAML file with default content")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (name: string) => {
      try {
        const { createCommand: impl } = await import("./commands/create.js");
        return await impl(name);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  promptCmd
    .command("add <spec> [localFile]")
    .description("Add a prompt dependency (e.g., 'agent/foo', 'agent/bar@5') or local file")
    .action(async (spec: string, localFile?: string) => {
      try {
        if (localFile) {
          await addCommand(spec, { localFile });
        } else {
          const { name, version } = parsePromptSpec(spec);
          await addCommand(name, { version });
        }
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });

  promptCmd
    .command("remove <name>")
    .description("Remove a prompt dependency")
    .action(async (name: string) => {
      try {
        await removeCommand(name);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });

  emitsResult(
    promptCmd
      .command("list")
      .description("List all available prompts on the server")
      .option("-f, --format <format>", "Output format: table (default) or json", "table")
      .option("--limit <n>", "Maximum prompts to return (default: all)"),
    async (options: { limit?: string }) => {
      try {
        const { listCommand: impl } = await import("./commands/list.js");
        return await impl(options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  registerPromptSyncCommands(promptCmd);

  emitsResult(
    promptCmd
      .command("get <handle>")
      .description("Show one prompt, with its model and messages")
      .option("--version <version>", "Read a specific version instead of the latest")
      .option("--tag <name>", "Read the version this tag points at")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (handle: string, options: { version?: string; tag?: string }) => {
      const { promptGetCommand: impl } = await import("./commands/prompt/get.js");
      return impl(handle, options);
    },
  );

  emitsResult(
    promptCmd
      .command("versions <handle>")
      .description("List all versions of a prompt")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (handle: string) => {
      const { promptVersionsCommand: impl } = await import("./commands/prompt/versions.js");
      return impl(handle);
    },
  );

  emitsResult(
    promptCmd
      .command("restore <handle> <versionId>")
      .description(
        "Restore a prompt to a previous version (creates a new version with that config)",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (handle: string, versionId: string) => {
      const { promptRestoreCommand: impl } = await import("./commands/prompt/restore.js");
      return impl(handle, versionId);
    },
  );

  registerPromptTags(promptCmd);
}

function registerStatusCommands(program: Command): void {
  // Status command - project overview
  rendersOwnResult(
    program
      .command("status")
      .description("Show project resource counts and available commands")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
  ).action(async (_options: unknown, command: Command) => {
    const { statusCommand: impl } = await import("./commands/status.js");
    await impl(command.optsWithGlobals());
  });
}

function registerDoctorCommands(program: Command): void {
  // Doctor: the checkup of a self-hosted install, the same rows and the same
  // usage report the Settings page shows, printed from a terminal.
  emitsResult(
    program
      .command("doctor")
      .description(
        "Check whether a self-hosted install is correctly wired, and print what it sends to LangWatch",
      )
      .option(
        "--run",
        "Also run the checks that open a connection or spend money (reach the LangWatch hosts, storage write, SMTP, model provider, canaries)",
      )
      .option(
        "--scenario-run-plan-id <id>",
        "The run plan the scenario canary launches, with --run",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { run?: boolean; scenarioRunPlanId?: string }) => {
      const { doctorCommand: impl } = await import("./commands/doctor.js");
      return impl(options);
    },
  );
}

function registerCommandCatalog(program: Command): void {
  // Discoverability — the machine-readable catalog + compact help tree agents
  // use to learn the CLI without human docs (gcx `commands` / `help-tree`).
  emitsResult(
    program
      .command("commands")
      .description(
        "Machine-readable catalog of every CLI command: path, args, flags, hints, skill annotations, token costs",
      )
      .option("--flat", "Flatten the command tree to a single list"),
    async (options: { flat?: boolean }) => {
      const { commandsCommand: impl } = await import("./commands/commands.js");
      return impl(options);
    },
  );
}

function registerHelpTreeCommands(program: Command): void {
  emitsResult(
    program
      .command("help-tree")
      .description(
        "Compact indented tree of all commands with # hint:/# skill: annotations (for agent context injection)",
      ),
    async (_options: RawOutputFlags, command: Command) => {
      const { helpTreeCommand: impl } = await import("./commands/help-tree.js");
      // Merged globals, not the leaf's own opts: `lw --output json help-tree`
      // is the root-position spelling the help text teaches, and commander puts
      // those only on the ROOT — so reading the leaf would miss the very flag
      // that decides tree-vs-catalog here.
      return impl(command.optsWithGlobals());
    },
  );
}

function registerHelpCommands(program: Command): void {
  // Help TOPICS (`gh help formatting` style). Registered as a real command: a command named
  // `help` suppresses commander's implicit one (whose dispatch is internal and could never
  // reach a topic page), so `langwatch help agent-mode` lands in this action. A REAL command
  // always wins the lookup — `help agent` reaches the `agent` group — and topics are never
  // named after a command (asserted in commands/__tests__); see commands/help.ts.
  program
    .command("help [topic...]")
    .description(
      "Show help for a command or a help topic (`langwatch help agent-mode` is the agent-mode guide)",
    )
    .action(async (topic: string[] = []) => {
      const { helpCommand: impl } = await import("./commands/help.js");
      impl(program, topic);
    });
}

function registerSkillsCommands(program: Command): void {
  // `langwatch skills *` — the bundled agent skills (compiled from skills/ at
  // the repo root into the CLI at build time): list/get/install them into
  // ~/.agents/skills, gcx `agent skills` semantics. Named `skills`, not
  // `agent skills` — the top-level `agent` group is agent definitions.
  const skillsCmd = program
    .command("skills")
    .description(
      "List, inspect, and install LangWatch's bundled agent skills (default install root: ~/.agents/skills)",
    );

  rendersOwnResult(
    skillsCmd
      .command("list")
      .description("List every bundled skill with its installed state")
      .option("--dir <root>", "Install root to check (default ~/.agents)"),
  ).action(async (_options: unknown, command: Command) => {
    try {
      const { skillsListCommand: impl } = await import("./commands/skills/list.js");
      await impl(command.optsWithGlobals());
    } catch (error) {
      const { reportCommandError } = await import("./utils/errorOutput.js");
      reportCommandError({ error });
      process.exit(1);
    }
  });

  rendersOwnResult(
    skillsCmd
      .command("get <name>")
      .description(
        "Print a skill's full body on stdout (raw markdown, for piping into agent context)",
      ),
  ).action(async (name: string, _options: unknown, command: Command) => {
    try {
      const { skillsGetCommand: impl } = await import("./commands/skills/get.js");
      await impl(name, command.optsWithGlobals());
    } catch (error) {
      const { reportCommandError } = await import("./utils/errorOutput.js");
      reportCommandError({ error });
      process.exit(1);
    }
  });

  rendersOwnResult(
    skillsCmd
      .command("install [names...]")
      .description(
        "Install skills into <dir>/skills/<slug>/SKILL.md (recipes nest under recipes/<slug>/)",
      )
      .option("--all", "Install every skill in the bundle")
      .option("--dir <root>", "Install root (default ~/.agents)")
      .option("--dry-run", "Report what would happen without writing anything")
      .option("--force", "Overwrite files that differ from the bundle")
      .option(
        "-y, --yes",
        "Confirm overwriting files the bundle does not manage (required in non-TTY/agent contexts)",
      ),
  ).action(async (names: string[], _options: unknown, command: Command) => {
    try {
      const { skillsInstallCommand: impl } = await import("./commands/skills/install.js");
      await impl(names, command.optsWithGlobals());
    } catch (error) {
      const { reportCommandError } = await import("./utils/errorOutput.js");
      reportCommandError({ error });
      process.exit(1);
    }
  });

  rendersOwnResult(
    skillsCmd
      .command("uninstall [names...]")
      .description(
        "Remove installed skills (only files the bundle manages; never prompts non-interactively)",
      )
      .option("--all", "Uninstall every skill in the bundle")
      .option("--dir <root>", "Install root (default ~/.agents)")
      .option("--dry-run", "Report what would happen without removing anything")
      .option("-y, --yes", "Skip the confirmation prompt (required in non-TTY/agent contexts)"),
  ).action(async (names: string[], _options: unknown, command: Command) => {
    try {
      const { skillsUninstallCommand: impl } = await import("./commands/skills/uninstall.js");
      await impl(names, command.optsWithGlobals());
    } catch (error) {
      const { reportCommandError } = await import("./utils/errorOutput.js");
      reportCommandError({ error });
      process.exit(1);
    }
  });

  rendersOwnResult(
    skillsCmd
      .command("update [names...]")
      .description(
        "Refresh installed skills whose content differs from the bundle (no names: all installed)",
      )
      .option("--dir <root>", "Install root (default ~/.agents)")
      .option("--dry-run", "Report what would happen without writing anything")
      .option("--force", "Overwrite managed files that carry local edits")
      .option(
        "-y, --yes",
        "Confirm overwriting files the bundle does not manage (required in non-TTY/agent contexts)",
      ),
  ).action(async (names: string[], _options: unknown, command: Command) => {
    try {
      const { skillsUpdateCommand: impl } = await import("./commands/skills/update.js");
      await impl(names, command.optsWithGlobals());
    } catch (error) {
      const { reportCommandError } = await import("./utils/errorOutput.js");
      reportCommandError({ error });
      process.exit(1);
    }
  });
}

function registerDocsCommands(program: Command): void {
  // Docs commands - fetch markdown documentation for LangWatch and Scenario
  program
    .command("docs [url]")
    .description(
      "Fetch LangWatch documentation as markdown. Pass no argument for the index (llms.txt), a path like 'integration/python/guide', or a full URL. Missing extensions default to .md.",
    )
    .action(async (url?: string) => {
      try {
        const { docsCommand: impl } = await import("./commands/docs.js");
        await impl(url);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

function registerScenarioDocsCommands(program: Command): void {
  program
    .command("scenario-docs [url]")
    .description(
      "Fetch LangWatch Scenario documentation as markdown. Pass no argument for the index, a path like 'advanced/red-teaming', or a full URL. Missing extensions default to .md.",
    )
    .action(async (url?: string) => {
      try {
        const { scenarioDocsCommand: impl } = await import("./commands/docs.js");
        await impl(url);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

const EVALUATOR_SETTINGS_HELP =
  'Settings of a built-in evaluator, as JSON, e.g. {"model":"openai/gpt-6-luna","prompt":"Did the agent help in {{conversation}}?"}. A prompt reads the query\'s AS names';
const EVALUATOR_FAIL_ON_HELP =
  "The answers of an LLM judge that count as a fail, comma-separated: true or false for langevals/llm_boolean, category names for langevals/llm_category";

const EVALUATOR_DECISION_ASKS_HELP =
  'Up to 4 extra questions, and reasons for a fail, that a judge on a decision model answers in the same call, as JSON: {"questions":[{"id":"tone","kind":"boolean","instructions":"Is the reply polite?"}],"reasons":{"options":[{"name":"wrong_order","description":"Changed the wrong order"}],"askWhen":"fail"}}. A question is boolean, score (with "range":{"min":1,"max":5}, 2 to 10 whole levels) or category (with "options")';

function registerEvaluatorCommands(program: Command): void {
  // Add evaluator command group
  const evaluatorCmd = program.command("evaluator").description("Manage evaluator definitions");

  emitsResult(
    evaluatorCmd
      .command("list")
      .description("List all evaluators in the project")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      try {
        const { listEvaluatorsCommand: impl } = await import("./commands/evaluators/list.js");
        return await impl();
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  emitsResult(
    evaluatorCmd
      .command("get <idSlugOrName>")
      .description(
        "Get evaluator details by ID, slug or display name, at the latest version unless --label or --version is given",
      )
      .option("--label <label>", "Read the version this deploy label points at, such as production")
      .option("--version <number>", "Read a specific version instead of the latest")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (idSlugOrName: string, options: { label?: string; version?: string }) => {
      try {
        const { getEvaluatorCommand: impl } = await import("./commands/evaluators/get.js");
        return await impl(idSlugOrName, options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  emitsResult(
    evaluatorCmd
      .command("versions <idSlugOrName>")
      .description("List an evaluator's versions, newest first, with their deploy labels")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (reference: string) => {
      const { evaluatorVersionsCommand: impl } = await import("./commands/evaluators/versions.js");
      return impl(reference);
    },
  );

  emitsResult(
    evaluatorCmd
      .command("test [idSlugOrName]")
      .description(
        "Run an evaluator on rows you pass and compare with the answers you expect. Name a saved one, or pass --type. Stores no result. The judge calls are paid, and running the command again pays again",
      )
      .option(
        "--row <json>",
        'A row to judge, e.g. {"variables":{"input":"Where is my order?"},"expected":"true"} (repeatable)',
        collectParam,
      )
      .option("--rows-file <path>", "Read the rows from a file: a JSON array, or one row a line")
      .option("--label <label>", "Run the version this deploy label points at")
      .option("--version <number>", "Run a specific version instead of the latest")
      .option("--type <evaluatorType>", "Run a built-in evaluator that is not saved")
      .option("--settings <json>", "The settings of --type as JSON, e.g. model and prompt")
      .option(
        "--limit-usd <usd>",
        "The spending limit of this run, in USD. Needed when the evaluator can cost money. A call can cost more than its estimate, so the total can end above it. It cannot stop calls that answer no cost, such as a workflow's, custom code's, your own decision model's or a model's with no known price: there only the number of rows caps the run",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (reference: string | undefined, options: EvaluatorTestFlags) => {
      const { testEvaluatorCommand: impl } = await import("./commands/evaluators/test.js");
      return impl(reference, options);
    },
  );

  emitsResult(
    evaluatorCmd
      .command("deploy <idSlugOrName> <label>")
      .description("Point a deploy label, such as production, at one of the evaluator's versions")
      .option("--version <number>", "Version to point the label at (defaults to the latest)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (reference: string, label: string, options: { version?: string }) => {
      const { evaluatorDeployCommand: impl } = await import("./commands/evaluators/deploy.js");
      return impl(reference, label, options);
    },
  );

  emitsResult(
    evaluatorCmd
      .command("restore <idSlugOrName> <version>")
      .description(
        "Bring a whole older version back as the newest one (list them with `evaluator versions`)",
      )
      .option("--commit-message <message>", 'What changed (default: "Restored version <version>")')
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (reference: string, version: string, options: { commitMessage?: string }) => {
      const { evaluatorRestoreCommand: impl } = await import("./commands/evaluators/restore.js");
      return impl(reference, version, options);
    },
  );

  emitsResult(
    evaluatorCmd
      .command("undeploy <idSlugOrName> <label>")
      .description("Remove a deploy label from an evaluator")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (reference: string, label: string) => {
      const { evaluatorUndeployCommand: impl } = await import("./commands/evaluators/undeploy.js");
      return impl(reference, label);
    },
  );

  emitsResult(
    evaluatorCmd
      .command("types")
      .description("List every evaluator type that `evaluator create --type` accepts")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      try {
        const { listEvaluatorTypesCommand: impl } = await import("./commands/evaluators/types.js");
        return impl();
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  emitsResult(
    evaluatorCmd
      .command("create <name>")
      .description(
        "Create a new evaluator: a built-in one (--type), a custom code one (--code) or a workflow (--workflow-id)",
      )
      .option(
        "--type <evaluatorType>",
        "Built-in evaluator type (e.g. langevals/llm_boolean; see `langwatch evaluator types`). langwatch/query judges by a column of the online evaluation's own query, with no model",
      )
      .option("--settings <json>", EVALUATOR_SETTINGS_HELP)
      .option("--fail-on <answers>", EVALUATOR_FAIL_ON_HELP)
      .option(
        "--code <file>",
        "Python file for a custom code evaluator (a class Code with __call__)",
      )
      .option(
        "--input <name[:type]>",
        "An input of the code evaluator, type defaulting to str (repeatable)",
        collectParam,
      )
      .option("--workflow-id <id>", "Workflow the evaluator runs (see `langwatch workflow list`)")
      .option("--decision-asks <json>", EVALUATOR_DECISION_ASKS_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      name: string,
      options: {
        type?: string;
        code?: string;
        input?: string[];
        settings?: string;
        failOn?: string;
        workflowId?: string;
        decisionAsks?: string;
      },
    ) => {
      try {
        const { createEvaluatorCommand: impl } = await import("./commands/evaluators/create.js");
        return await impl(name, options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  emitsResult(
    evaluatorCmd
      .command("update <idOrSlug>")
      .description("Update an evaluator by id or slug (find the id with `evaluator get <name>`)")
      .option("--name <name>", "New evaluator name")
      .option("--settings <json>", "Evaluator config settings as JSON")
      .option("--fail-on <answers>", `${EVALUATOR_FAIL_ON_HELP}. none clears them`)
      .option("--decision-asks <json>", `${EVALUATOR_DECISION_ASKS_HELP}. none clears them`)
      .option("--code <file>", "New Python file of a custom code evaluator")
      .option(
        "--input <name[:type]>",
        "An input of the code evaluator (repeatable). Replaces the saved inputs",
        collectParam,
      )
      .option("--commit-message <message>", "What changed, kept on the version this update creates")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      idOrSlug: string,
      options: {
        name?: string;
        settings?: string;
        failOn?: string;
        decisionAsks?: string;
        code?: string;
        input?: string[];
        commitMessage?: string;
      },
    ) => {
      try {
        const { updateEvaluatorCommand: impl } = await import("./commands/evaluators/update.js");
        return await impl(idOrSlug, options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  emitsResult(
    evaluatorCmd
      .command("delete <idOrSlug>")
      .description(
        "Archive (soft-delete) an evaluator by id or slug (find the id with `evaluator get <name>`)",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (idOrSlug: string) => {
      try {
        const { deleteEvaluatorCommand: impl } = await import("./commands/evaluators/delete.js");
        return await impl(idOrSlug);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );
}

function registerExperimentCommands(program: Command): void {
  // Add experiment command group — run, monitor, list, and inspect experiments
  const experimentCmd = program
    .command("experiment")
    .description("Run, monitor, list, and inspect experiments");

  emitsResult(
    experimentCmd
      .command("list")
      .description("List experiments in the project")
      .option("-f, --format <format>", "Output format: table (default) or json", "table")
      .option("--limit <n>", "Maximum experiments to fetch (default 50, max 200)", "50"),
    async (options: { limit?: string }) => {
      const { experimentListCommand: impl } = await import("./commands/experiment/list.js");
      return impl(options);
    },
  );

  emitsResult(
    experimentCmd
      .command("run <slug>")
      .description("Start an experiment run by slug")
      .option("--wait", "Wait for the experiment to complete before returning")
      .option(
        "--fail-on-evaluator-failures",
        "With --wait, exit 1 when an evaluation fails or errors, a cell errors, or the server reports no evaluator results (the summary still prints)",
      )
      .option("--param <pair>", PARAM_FLAG_HELP, collectParam)
      .option(
        "--concurrency <n>",
        "Cells (one row against one target) to run at once for this run only, 1 to 24 (default: the server's setting; 1 runs them in order)",
      )
      .option(
        "--dataset-version <n>",
        "Version of the experiment's saved dataset to run, overriding the version the experiment pins",
        parseDatasetVersionFlag,
      )
      .option("--repeat <n>", EXPERIMENT_REPEAT_FLAG_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      slug: string,
      options: {
        wait?: boolean;
        failOnEvaluatorFailures?: boolean;
        param?: string[];
        concurrency?: string;
        datasetVersion?: number;
        repeat?: string;
      },
    ) => {
      const { runExperimentCommand: impl } = await import("./commands/experiment/run.js");
      return impl(slug, options);
    },
  );

  emitsResult(
    experimentCmd
      .command("status <experiment>")
      .description("Check the status of an experiment run (defaults to the latest run)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table")
      .option("--run-id <id>", "Specific run id to check (defaults to the latest run)")
      .option(
        "--wait",
        "Keep reading until the run finishes, or until the limit is up. Answers with the progress either way",
      )
      .option(
        "--timeout <seconds>",
        "How long --wait waits before answering with the progress so far (default: 60)",
      ),
    async (experiment: string, options: { runId?: string; wait?: boolean; timeout?: string }) => {
      const { experimentStatusCommand: impl } = await import("./commands/experiment/status.js");
      return impl(experiment, options);
    },
  );

  emitsResult(
    experimentCmd
      .command("list-runs <experiment>")
      .description("List experiment runs for an experiment by slug")
      .option("-f, --format <format>", "Output format: table (default) or json", "table")
      .option("--limit <n>", "Maximum runs to fetch (default 50, max 200)", "50"),
    async (
      experiment: string,
      options: {
        limit?: string;
      },
    ) => {
      const { experimentListRunsCommand: impl } =
        await import("./commands/experiment/list-runs.js");
      return impl({ experiment, ...options });
    },
  );

  emitsResult(
    experimentCmd
      .command("results <experiment>")
      .description(
        "Fetch per-row results for an experiment run, defaulting to the latest run (debug evaluator scores and missed rows)",
      )
      .option("--run-id <id>", "Specific run id to fetch (defaults to the latest run)")
      .option("--filter <filter>", "Filter rows: failed | all (default)", "all")
      .option("--evaluator <name>", "Show only this evaluator's column")
      .option(
        "--index <list>",
        "Keep only these dataset row indices, comma-separated (e.g. 3,7,12), with their evaluations and every repetition; the answer gives each row as datasetRow, and meta.missingIndex lists named rows that some target or repetition holds no entry for",
      )
      .option(
        "--exclude-index <list>",
        "Drop these dataset row indices, comma-separated (e.g. 3,7,12), with their evaluations and every repetition; the answer gives each row as datasetRow",
      )
      .option(
        "--target <targetId>",
        "Keep only dataset entries and evaluations of this target, for a run that compares several",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table")
      .option(
        "--limit <n>",
        "Maximum rows to print in the table; the JSON answer always carries every row (default 20)",
        "20",
      )
      .option(
        "--require-complete",
        "Exit with status 2 when the run has not ended or its results are still being stored",
      )
      .option(
        "--wait <seconds>",
        "Keep reading until the run has ended and every result it reported is stored, including a run just reported that is not stored at all yet; exit with status 2 if it is still partial after this many seconds",
      ),
    async (
      experiment: string,
      options: {
        runId?: string;
        filter?: string;
        evaluator?: string;
        limit?: string;
        requireComplete?: boolean;
        wait?: string;
        index?: string;
        excludeIndex?: string;
        target?: string;
      },
    ) => {
      const { experimentResultsCommand: impl } = await import("./commands/experiment/results.js");
      return impl({ experimentSlug: experiment, options });
    },
  );

  emitsResult(
    experimentCmd
      .command("create")
      .description("Create an experiment")
      .option("--name <name>", "Name for the experiment")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { name?: string }) => {
      const { experimentCreateCommand: impl } = await import("./commands/experiment/create.js");
      return impl(options);
    },
  );

  emitsResult(
    experimentCmd
      .command("get-state <experiment>")
      .description(
        "Read an experiment's whole setup, every row stored in it included, with the version to save it back at. A saved dataset is named by id only. For the columns, three sample rows and the scores, use `workbench get-state`",
      )
      .option("--fields <fields>", "Set to `version` to read the version only, without the setup")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (experiment: string, options: { fields?: string }) => {
      const { experimentGetStateCommand: impl } =
        await import("./commands/experiment/get-state.js");
      return impl(experiment, options);
    },
  );

  emitsResult(
    experimentCmd
      .command("set-state <experiment>")
      .description("Save an experiment's setup from a file, or from stdin with --file -")
      .option("--file <path>", "File holding the setup as JSON, or - to read stdin")
      .option(
        "--expected-version <n>",
        "Refuse the save if someone else already wrote on top of this version",
      )
      .option("--message <text>", "Name this version in the history")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      experiment: string,
      options: { file?: string; expectedVersion?: string; message?: string },
    ) => {
      const { experimentSetStateCommand: impl } =
        await import("./commands/experiment/set-state.js");
      return impl(experiment, options);
    },
  );

  emitsResult(
    experimentCmd
      .command("versions <experiment>")
      .description("List the saved versions of an experiment's setup")
      .option("--limit <n>", "Maximum versions to fetch (default 50, max 100)", "50")
      .option("--cursor <version>", "The nextCursor of the previous page")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (experiment: string, options: { limit?: string; cursor?: string }) => {
      const { experimentVersionsCommand: impl } = await import("./commands/experiment/versions.js");
      return impl(experiment, options);
    },
  );

  emitsResult(
    experimentCmd
      .command("restore <experiment> <version>")
      .description("Restore an experiment to one of its saved versions")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (experiment: string, version: string) => {
      const { experimentRestoreCommand: impl } = await import("./commands/experiment/restore.js");
      return impl(experiment, version);
    },
  );
}

function registerWorkflowCommands(program: Command): void {
  // Add workflow command group
  const workflowCmd = program.command("workflow").description("Manage workflows");

  emitsResult(
    workflowCmd
      .command("list")
      .description("List all workflows in the project")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listWorkflowsCommand: impl } = await import("./commands/workflows/list.js");
      return impl();
    },
  );

  emitsResult(
    workflowCmd
      .command("get <id>")
      .description("Get workflow details by ID")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { getWorkflowCommand: impl } = await import("./commands/workflows/get.js");
      return impl(id);
    },
  );

  emitsResult(
    workflowCmd
      .command("update <id>")
      .description("Update a workflow's metadata (name, icon, description)")
      .option("--name <name>", "New workflow name")
      .option("--icon <icon>", "New workflow icon")
      .option("--description <desc>", "New workflow description")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { name?: string; icon?: string; description?: string }) => {
      const { updateWorkflowCommand: impl } = await import("./commands/workflows/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    workflowCmd
      .command("run <id>")
      .description("Execute a workflow with JSON input")
      .option("--input <json>", "Input data as JSON string")
      .option("--param <pair>", WORKFLOW_PARAM_FLAG_HELP, collectParam)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { input?: string; param?: string[] }) => {
      const { runWorkflowCommand: impl } = await import("./commands/workflows/run.js");
      return impl({ id, options });
    },
  );

  emitsResult(
    workflowCmd
      .command("delete <id>")
      .description("Archive (soft-delete) a workflow")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { deleteWorkflowCommand: impl } = await import("./commands/workflows/delete.js");
      return impl(id);
    },
  );
}

function registerLangyCommands(program: Command): void {
  // A live, human-only session that never returns a CommandResult or prints
  // a table. Registered as rendering its own result so agent mode does not
  // warn about a table nobody printed; the command refuses `-o json` itself.
  rendersOwnResult(
    program
      .command("langy")
      .description(
        "Share this folder with the Langy conversation that asked for it. Langy then reads, edits and runs commands here, with your toolchain, and asks you in the terminal, or on the card in LangWatch, before anything that is not read-only",
      )
      .option(
        "--share-control",
        "Share control of this folder with the Langy session that requested it (what a bare `langwatch langy` does today)",
      )
      .option(
        "--as <email>",
        "The email of the person who asked Langy, as the card's command names it; a login that is someone else's offers to sign in as them",
      )
      .option(
        "-o, --output <format>",
        "Not available: this command is an interactive session and prints as it goes",
      ),
  ).action(
    async (options: { shareControl?: boolean; as?: string; output?: string }, command: Command) => {
      // `--json` and `--jq` are global, so they never reach the command's own
      // options. They are read here and passed on, or the refusal below would
      // miss them now that the format gate lets this command through.
      const globals: { json?: unknown; jq?: unknown } = command.optsWithGlobals();
      const { langyCommand: impl } = await import("./commands/langy/index.js");
      return impl({
        ...options,
        ...(globals.json !== undefined ? { json: true } : {}),
        ...(globals.jq !== undefined ? { jq: true } : {}),
      });
    },
  );
}

function registerAgentCommands(program: Command): void {
  // Add agent command group
  const agentCmd = program.command("agent").description("Manage agent definitions");

  emitsResult(
    agentCmd
      .command("list")
      .description("List all agents in the project")
      .option("-f, --format <format>", "Output format: table (default) or json", "table")
      .option(
        "--wait-online <agent>",
        "Read the list again every few seconds until the agent with this name or id reports online, then print it",
      )
      .option("--timeout <seconds>", "How long --wait-online waits before failing", "120")
      .option(
        "--all",
        "List every row, including offline rows of a name and environment that a newer row replaced",
      )
      // No positional argument here, so a stray word is a name with a space
      // passed bare after --wait-online: the refusal says to quote it.
      .configureOutput({
        outputError: (message, write) => write(withQuotedNameHint(message)),
      }),
    async (options: { waitOnline?: string; timeout?: string; all?: boolean }) => {
      const { listAgentsCommand: impl } = await import("./commands/agents/list.js");
      return impl(options);
    },
  );

  emitsResult(
    agentCmd
      .command("get <id>")
      .description(
        "Get agent details by ID, at the latest version unless --label or --version is given",
      )
      .option("--label <label>", "Read the version this deploy label points at, such as production")
      .option("--version <number>", "Read a specific version instead of the latest")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { label?: string; version?: string }) => {
      const { getAgentCommand: impl } = await import("./commands/agents/get.js");
      return impl(id, options);
    },
  );

  emitsResult(
    agentCmd
      .command("versions <id>")
      .description("List an agent's versions, newest first, with their deploy labels")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { agentVersionsCommand: impl } = await import("./commands/agents/versions.js");
      return impl(id);
    },
  );

  emitsResult(
    agentCmd
      .command("deploy <id> <label>")
      .description("Point a deploy label, such as production, at one of the agent's versions")
      .option("--version <number>", "Version to point the label at (defaults to the latest)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, label: string, options: { version?: string }) => {
      const { agentDeployCommand: impl } = await import("./commands/agents/deploy.js");
      return impl(id, label, options);
    },
  );

  emitsResult(
    agentCmd
      .command("undeploy <id> <label>")
      .description("Remove a deploy label from an agent")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, label: string) => {
      const { agentUndeployCommand: impl } = await import("./commands/agents/undeploy.js");
      return impl(id, label);
    },
  );

  emitsResult(
    agentCmd
      .command("create <name>")
      .description(
        "Create a new agent. A connected agent is not created here: it registers itself from code with connectAgent (langwatch/agent) or connect_agent (Python)",
      )
      .requiredOption("--type <type>", "Agent type: signature, code, workflow, or http")
      .option("--config <json>", "Agent config as JSON")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (name: string, options: { type: string; config?: string }) => {
      const { createAgentCommand: impl } = await import("./commands/agents/create.js");
      return impl(name, options);
    },
  );

  emitsResult(
    agentCmd
      .command("run <id>")
      .description(
        "Run one turn of an agent. A connected agent runs through the platform relay on a live instance; an HTTP agent is called at its URL; a workflow-linked agent runs on the workflow engine",
      )
      .option("--message <text>", "One user message to send (connected agents)")
      .option(
        "--input <json>",
        "The request body as JSON. For a connected agent it carries messages, and may carry threadId, session and params",
      )
      .option(
        "--param <key=value>",
        "A run parameter value for a connected agent, repeatable",
        (value: string, previous?: string[]) => [...(previous ?? []), value],
      )
      .option("--thread-id <id>", "Continue a conversation on a connected agent")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      id: string,
      options: { input?: string; message?: string; param?: string[]; threadId?: string },
    ) => {
      const { runAgentCommand: impl } = await import("./commands/agents/run.js");
      return impl(id, options);
    },
  );

  emitsResult(
    agentCmd
      .command("test <id>")
      .description(
        'Test an agent with one scripted scenario run on the platform: the user sends "ping", the agent answers, and the run succeeds when the answer arrives. No model is used, and no scenario, run plan or test suite is added to the project',
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { testAgentCommand: impl } = await import("./commands/agents/test.js");
      return impl(id);
    },
  );

  // A live, human-only session: never returns a CommandResult, so the format
  // gate honestly refuses `-o json`. `agent dev` is the same command under
  // its earlier name, registered as its own hidden command since Commander
  // cannot hide an alias from help.
  interface AgentTunnelFlags {
    port?: string;
    url?: string;
    agent?: string;
    tunnelUrl?: string;
    updateUrl?: boolean;
    auth?: boolean;
    apiKey?: string;
  }
  const runAgentTunnel = async (options: AgentTunnelFlags) => {
    const { agentTunnelCommand: impl } = await import("./commands/agents/tunnel.js");
    return impl(options);
  };
  const withTunnelFlags = (command: Command): Command =>
    command
      .option("--port <number>", "Local port to expose (tunnels http://localhost:<number>)")
      .option("--url <url>", "Local URL to expose (mutually exclusive with --port)")
      .option(
        "--agent <idOrName>",
        "Which registered HTTP agent to point at the tunnel (when omitted: picker, and in an interactive terminal it creates one if the project has none)",
      )
      .option("--tunnel-url <url>", "Bring your own tunnel URL and skip tunnel provisioning")
      .option("--no-update-url", "Print the tunnel URL without changing the agent")
      .option(
        "--no-auth",
        "Skip the local auth proxy (for servers that already authenticate requests)",
      )
      .option("--api-key <key>", "API key to use for this run");

  withTunnelFlags(
    agentCmd
      .command("tunnel")
      .description(
        "For HTTP agents: expose a local agent server through a public tunnel and point a registered HTTP agent at it (Ctrl-C restores the previous URL). An agent written in code needs no tunnel: wrap it with connectAgent (langwatch/agent) or connect_agent (Python) and it connects itself",
      ),
  ).action(runAgentTunnel);

  withTunnelFlags(
    agentCmd
      .command("dev", { hidden: true })
      .description("The earlier name of `agent tunnel`, kept so existing scripts keep working"),
  ).action(runAgentTunnel);

  emitsResult(
    agentCmd
      .command("update <id>")
      .description("Update an agent name, type, or configuration")
      .option("--name <name>", "New agent name")
      .option("--type <type>", "New agent type: signature, code, workflow, or http")
      .option("--config <json>", "Updated configuration as JSON")
      .option("--commit-message <message>", "What changed, kept on the version this update creates")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      id: string,
      options: { name?: string; type?: string; config?: string; commitMessage?: string },
    ) => {
      const { updateAgentCommand: impl } = await import("./commands/agents/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    agentCmd
      .command("delete <id>")
      .description("Archive (soft-delete) an agent")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { deleteAgentCommand: impl } = await import("./commands/agents/delete.js");
      return impl(id);
    },
  );
}

/** `langwatch analytics-report`: the Analytics Reports, over /api/v1/analytics/reports. */
function registerAnalyticsReportCommands(program: Command): void {
  const reportsCmd = program
    .command("analytics-report")
    .description("Manage Analytics Reports (the older analytics dashboards)");

  emitsResult(
    reportsCmd
      .command("list")
      .description("List all Analytics Reports in the project")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listAnalyticsReportsCommand: impl } =
        await import("./commands/analytics-reports/list.js");
      return impl();
    },
  );

  emitsResult(
    reportsCmd
      .command("get <id>")
      .description("Get an Analytics Report by ID")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { getAnalyticsReportCommand: impl } =
        await import("./commands/analytics-reports/get.js");
      return impl(id);
    },
  );

  emitsResult(
    reportsCmd
      .command("update <id>")
      .description("Rename an Analytics Report")
      .requiredOption("--name <name>", "New report name")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { name?: string }) => {
      const { updateAnalyticsReportCommand: impl } =
        await import("./commands/analytics-reports/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    reportsCmd
      .command("create <name>")
      .description("Create a new Analytics Report")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (name: string) => {
      const { createAnalyticsReportCommand: impl } =
        await import("./commands/analytics-reports/create.js");
      return impl(name);
    },
  );

  emitsResult(
    reportsCmd
      .command("delete <id>")
      .description("Delete an Analytics Report and its graphs")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { deleteAnalyticsReportCommand: impl } =
        await import("./commands/analytics-reports/delete.js");
      return impl(id);
    },
  );
}

function registerDashboardCommands(program: Command): void {
  // The project comes from the API key, over /api/v1/dashboards.
  const dashboardsCmd = program
    .command("dashboard")
    .description("Manage dashboards and the widgets on them");
  const format = (command: Command) =>
    command.option("-f, --format <format>", "Output format: table (default) or json", "table");

  emitsResult(
    format(dashboardsCmd.command("list").description("List the project's dashboards")),
    async () => {
      const { listDashboardsCommand: impl } = await import("./commands/dashboards/dashboards.js");
      return impl();
    },
  );

  emitsResult(
    format(dashboardsCmd.command("get <dashboardId>").description("Get a dashboard by ID")),
    async (dashboardId: string) => {
      const { getDashboardCommand: impl } = await import("./commands/dashboards/dashboards.js");
      return impl(dashboardId);
    },
  );

  emitsResult(
    format(dashboardsCmd.command("create <name>").description("Create an empty dashboard")),
    async (name: string) => {
      const { createDashboardCommand: impl } = await import("./commands/dashboards/dashboards.js");
      return impl(name);
    },
  );

  emitsResult(
    format(
      dashboardsCmd
        .command("update <dashboardId>")
        .description("Rename a dashboard or change its description")
        .option("--name <name>", "New dashboard name")
        .option("--description <description>", "New dashboard description")
        .addOption(
          new Option("--clear-description", "Remove the dashboard's description").conflicts(
            "description",
          ),
        ),
    ),
    async (
      dashboardId: string,
      options: { name?: string; description?: string; clearDescription?: boolean },
    ) => {
      const { updateDashboardCommand: impl } = await import("./commands/dashboards/dashboards.js");
      return impl(dashboardId, options);
    },
  );

  emitsResult(
    format(
      dashboardsCmd
        .command("delete <dashboardId>")
        .description("Delete a dashboard and its widgets"),
    ),
    async (dashboardId: string) => {
      const { deleteDashboardCommand: impl } = await import("./commands/dashboards/dashboards.js");
      return impl(dashboardId);
    },
  );

  const widgetCmd = dashboardsCmd
    .command("widget")
    .description("Manage the widgets on a dashboard");

  emitsResult(
    format(
      widgetCmd
        .command("schema")
        .description(
          "Discover the LangWatchQL analytics datasets and columns to write a widget's queries against",
        )
        .option("--project <slug-or-id>", "Project to run against"),
    ),
    async (options: { project?: string }) => {
      const { dashboardWidgetSchemaCommand: impl } =
        await import("./commands/dashboards/schema.js");
      return impl(options);
    },
  );

  emitsResult(
    format(widgetCmd.command("list <dashboardId>").description("List the widgets on a dashboard")),
    async (dashboardId: string) => {
      const { listWidgetsOnDashboardCommand: impl } =
        await import("./commands/dashboards/widgets.js");
      return impl(dashboardId);
    },
  );

  emitsResult(
    format(
      widgetCmd
        .command("get <dashboardId> <widgetId>")
        .description("Get a widget on a dashboard — its React source and named queries"),
    ),
    async (dashboardId: string, widgetId: string) => {
      const { getWidgetOnDashboardCommand: impl } =
        await import("./commands/dashboards/widgets.js");
      return impl(dashboardId, widgetId);
    },
  );

  const definitionOptions = (command: Command) =>
    command
      .option("--description <description>", "What the widget shows")
      .option("--code <code>", "The widget's React source")
      .option("--code-file <path>", "Read the widget's React source from a file")
      .option(
        "--queries-file <path>",
        "JSON file: an array of { name, sql, parameters?, sources? }",
      )
      .option(
        "--sources <list>",
        `Comma list of the trace origins every query counts: ${TRACE_SOURCES.join(", ")}`,
      )
      .option(
        "--projects <ids>",
        "Comma list of the project ids every query reads (default: the board's project)",
      );

  emitsResult(
    format(
      definitionOptions(
        widgetCmd
          .command("add <dashboardId>")
          .description("Add a widget to a dashboard from a React source file and its queries")
          .requiredOption("--name <name>", "Widget name"),
      ),
    ),
    async (dashboardId: string, options: Record<string, string | undefined>) => {
      const { addWidgetToDashboardCommand: impl } =
        await import("./commands/dashboards/widgets.js");
      return impl(dashboardId, options);
    },
  );

  emitsResult(
    format(
      definitionOptions(
        widgetCmd
          .command("update <dashboardId> <widgetId>")
          .description("Update a widget on a dashboard")
          .option("--name <name>", "New widget name"),
      ),
    ),
    async (dashboardId: string, widgetId: string, options: Record<string, string | undefined>) => {
      const { updateWidgetOnDashboardCommand: impl } =
        await import("./commands/dashboards/widgets.js");
      return impl(dashboardId, widgetId, options);
    },
  );

  emitsResult(
    format(widgetCmd.command("delete <dashboardId> <widgetId>").description("Delete a widget")),
    async (dashboardId: string, widgetId: string) => {
      const { deleteWidgetOnDashboardCommand: impl } =
        await import("./commands/dashboards/widgets.js");
      return impl(dashboardId, widgetId);
    },
  );
}

function registerModelsCommands(program: Command): void {
  const modelsCmd = program
    .command("models")
    .description("LangWatch's own models: list them with prices, read your credits, try one");

  emitsResult(
    modelsCmd
      .command("list")
      .description("List the LangWatch models this key can call, with their prices")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listModelsCommand: impl } = await import("./commands/models/models.js");
      return impl();
    },
  );

  emitsResult(
    modelsCmd
      .command("credits")
      .description("Show the organization's credits, auto top-up and monthly limit")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { modelsCreditsCommand: impl } = await import("./commands/models/models.js");
      return impl();
    },
  );

  emitsResult(
    modelsCmd
      .command("try <model> <question>")
      .description("Ask a LangWatch model one yes or no question (the PII model redacts the text)")
      .option("--input <text>", "The text the question is about (default: the question itself)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (model: string, question: string, options: TryModelOptions) => {
      const { tryModelCommand: impl } = await import("./commands/models/models.js");
      return impl(model, question, options);
    },
  );
}
function registerModelProviderCommands(program: Command): void {
  // Add model-provider command group
  const modelProviderCmd = program
    .command("model-provider")
    .description("Manage LLM model provider configurations");

  emitsResult(
    modelProviderCmd
      .command("list")
      .description("List all configured model providers and when each was last updated")
      .option(
        "--scope <scope>",
        "project (default): what the key's project runs on; organization: the organization-level rows",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: ListModelProvidersOptions) => {
      const { listModelProvidersCommand: impl } =
        await import("./commands/model-providers/list.js");
      return impl(options);
    },
  );

  emitsResult(
    modelProviderCmd
      .command("create <provider>")
      .description(
        "Add a model provider next to any the organization already has (needs organization:manage)",
      )
      .requiredOption(
        "--scope <scope>",
        "Who can use it: organization, team or project (team and project need --scope-id)",
      )
      .option("--scope-id <id>", "The team or project id, with --scope team or --scope project")
      .option("--name <name>", "Name that tells it apart (default: the provider's own name)")
      .option("--enabled <boolean>", "Create it enabled (default) or disabled", (v) => v === "true")
      .option(
        "--custom-key <NAME=VALUE>",
        "A credential field, repeatable (e.g. AWS_REGION_NAME=eu-central-1)",
        (value: string, previous: string[] | undefined) => [...(previous ?? []), value],
      )
      .option(
        "--custom-keys-from-env <names>",
        "Comma-separated variable names whose values are read from the environment",
      )
      .option("--custom-keys-stdin", "Read KEY=value lines from standard input")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (provider: string, options: CreateModelProviderOptions) => {
      const { createModelProviderCommand: impl } =
        await import("./commands/model-providers/create.js");
      return impl(provider, options);
    },
  );

  emitsResult(
    modelProviderCmd
      .command("set <provider>")
      .description("Configure a model provider (e.g. openai, anthropic)")
      .option("--enabled <boolean>", "Enable or disable the provider", (v) => v === "true")
      .option("--api-key <key>", "API key for the provider")
      .option("--default-model <model>", "Default model to use (e.g. gpt-6-luna)")
      .option(
        "--scope <scope>",
        "project (default): the key's project; organization: the organization-level row",
      )
      .option(
        "--id <id>",
        "With --scope organization, the row to update when the organization has several of this provider",
      )
      .option(
        "--custom-key <NAME=VALUE>",
        "A credential field, repeatable (e.g. AWS_REGION_NAME=eu-central-1)",
        (value: string, previous: string[] | undefined) => [...(previous ?? []), value],
      )
      .option(
        "--custom-keys-from-env <names>",
        "Comma-separated variable names whose values are read from the environment",
      )
      .option("--custom-keys-stdin", "Read KEY=value lines from standard input")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (provider: string, options: SetModelProviderOptions) => {
      const { setModelProviderCommand: impl } = await import("./commands/model-providers/set.js");
      return impl(provider, options);
    },
  );
}

function registerModelDefaultCommands(program: Command): void {
  // Add model-default command group (cascading default models)
  const modelDefaultCmd = program
    .command("model-default")
    .description(
      "Manage cascading default models (per role/feature, per scope: project/team/organization)",
    );

  emitsResult(
    modelDefaultCmd
      .command("list")
      .description("Show the effective resolution + every config you can read")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listModelDefaultsCommand: impl } = await import("./commands/model-defaults/list.js");
      return impl();
    },
  );

  emitsResult(
    modelDefaultCmd
      .command("set <key> <model>")
      .description(
        "Set a default model for a role (DEFAULT|FAST|EMBEDDINGS) or registered feature key. Defaults to project scope; pass --scope team|organization for higher tiers.",
      )
      .option("--scope <scope>", "Scope tier: project (default), team, or organization", "project")
      .option(
        "--scope-id <id>",
        "Explicit scope id. Defaults to the API key's project / its team / its organization.",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (
      key: string,
      model: string,
      options: { scope?: "project" | "team" | "organization"; scopeId?: string },
    ) => {
      const { setModelDefaultCommand: impl } = await import("./commands/model-defaults/set.js");
      return impl(key, model, options);
    },
  );

  emitsResult(
    modelDefaultCmd
      .command("unset <key>")
      .description("Remove a default model for a role or feature key at the chosen scope")
      .option("--scope <scope>", "Scope tier: project (default), team, or organization", "project")
      .option(
        "--scope-id <id>",
        "Explicit scope id. Defaults to the API key's project / its team / its organization.",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (
      key: string,
      options: { scope?: "project" | "team" | "organization"; scopeId?: string },
    ) => {
      const { unsetModelDefaultCommand: impl } = await import("./commands/model-defaults/unset.js");
      return impl(key, options);
    },
  );
}

/** Help for `--project` on the virtual key commands, where it narrows instead of selecting. */
const VIRTUAL_KEY_PROJECT_FLAG_HELP =
  "Project to act in, by id or slug. Without it the command answers for every virtual key your login can see, and a key created with no --scope lands in your personal project";

function registerVirtualKeysCommands(program: Command): void {
  // Add virtual-keys command group (AI Gateway)
  const virtualKeysCmd = program
    .command("virtual-keys")
    .alias("vk")
    .description("Manage AI Gateway virtual keys (list, create, rotate, revoke)");

  emitsResult(
    virtualKeysCmd
      .command("list")
      .description("List every virtual key your login can see, or one project's with --project")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listVirtualKeysCommand: impl } = await import("./commands/virtual-keys/list.js");
      return impl();
    },
  );

  emitsResult(
    virtualKeysCmd
      .command("get <id>")
      .description("Show details for a single virtual key")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { getVirtualKeyCommand: impl } = await import("./commands/virtual-keys/get.js");
      return impl(id);
    },
  );

  emitsResult(
    virtualKeysCmd
      .command("create")
      .description("Create a new virtual key (secret is shown once)")
      .requiredOption("--name <name>", "Human-readable name for the key")
      .option("--description <desc>", "Optional description")
      .option(
        "--scope <typeAndId>",
        "Scope row in type:id form (repeat the flag for several). Types: org | team | project. Defaults to the calling project when omitted. Example: --scope org:acme --scope team:platform",
        (value: string, previous?: string[]) => [...(previous ?? []), value],
      )
      .option(
        "--trace-project <id>",
        "Explicit trace destination project for org- or team-scoped keys (needs virtualKeys:manage there)",
      )
      .option("--routing-policy <id>", "RoutingPolicy id to pin (pairs with --routing-mode policy)")
      .option("--routing-mode <mode>", "none (default: no silent failover) | fallback_all | policy")
      .option(
        "--principal-user <userId>",
        "Mark this VK as personal and attribute spend to the named principal user",
      )
      .option(
        "--budget-limit <usd>",
        "Cap the key's own spend (creates a VK-scoped budget atomically with the key)",
      )
      .option("--budget-window <w>", "Budget window for --budget-limit: day | week | month")
      .option("--budget-breach <action>", "block (default) or warn when the key's budget is hit")
      .option(
        "--providers-allowed <ids>",
        "Comma-separated ModelProvider ids the key may dispatch to (default: every provider in scope)",
      )
      .option(
        "--reveal-once",
        "Do not print the secret; print a one-time reveal id instead, which shows the secret once through the app to the person the key is for",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      name: string;
      description?: string;
      scope?: string[];
      traceProject?: string;
      routingPolicy?: string;
      routingMode?: string;
      principalUser?: string;
      budgetLimit?: string;
      budgetWindow?: string;
      budgetBreach?: "block" | "warn";
      providersAllowed?: string;
      revealOnce?: boolean;
    }) => {
      const { createVirtualKeyCommand: impl } = await import("./commands/virtual-keys/create.js");
      return impl(options);
    },
  );

  emitsResult(
    virtualKeysCmd
      .command("spend <id>")
      .description("Read a key's aggregate spend (default window: current UTC month)")
      .option("--from <iso>", "Window start (ISO-8601, e.g. 2026-07-01T00:00:00Z)")
      .option("--to <iso>", "Window end (ISO-8601, exclusive)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string, options: { from?: string; to?: string }) => {
      const { virtualKeySpendCommand: impl } = await import("./commands/virtual-keys/spend.js");
      return impl(id, options);
    },
  );

  emitsResult(
    virtualKeysCmd
      .command("update <id>")
      .description("Update a virtual key's name/description/scopes/routing/budget/config")
      .option("--name <name>", "New display name")
      .option("--description <desc>", "New description")
      .option("--clear-description", "Clear the description")
      .option(
        "--scope <typeAndId>",
        "Replace the scope set (repeat the flag for several; supplies the full set). Same TYPE:id form as create.",
        (value: string, previous?: string[]) => [...(previous ?? []), value],
      )
      .option(
        "--trace-project <id>",
        "Re-point the key's trace destination project (needs virtualKeys:manage there)",
      )
      .option(
        "--clear-trace-project",
        "Clear the explicit trace destination (falls back to project scope or governance project)",
      )
      .option("--routing-policy <id>", "Switch to a different RoutingPolicy (pass id)")
      .option(
        "--clear-routing-policy",
        "Unpin the routing policy; VK falls back to the org default ordering",
      )
      .option("--routing-mode <mode>", "none | fallback_all | policy")
      .option("--budget-limit <usd>", "Upsert the key's own cap (pairs with --budget-window)")
      .option("--budget-window <w>", "Budget window for --budget-limit: day | week | month")
      .option("--budget-breach <action>", "block or warn when the key's budget is hit")
      .option("--clear-budget", "Archive the key's own budget (spend history is retained)")
      .option(
        "--config-json <json>",
        "Inline partial config JSON (model_aliases/cache/fallback/rate_limits/policy_rules). Merges with existing config",
      )
      .option("--config-file <path>", "Read partial config JSON from a file")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (
      id: string,
      options: {
        name?: string;
        description?: string;
        clearDescription?: boolean;
        scope?: string[];
        traceProject?: string;
        clearTraceProject?: boolean;
        routingPolicy?: string;
        clearRoutingPolicy?: boolean;
        routingMode?: string;
        budgetLimit?: string;
        budgetWindow?: string;
        budgetBreach?: "block" | "warn";
        clearBudget?: boolean;
        configJson?: string;
        configFile?: string;
      },
    ) => {
      const { updateVirtualKeyCommand: impl } = await import("./commands/virtual-keys/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    virtualKeysCmd
      .command("rotate <id>")
      .description("Rotate a virtual key's secret (the old one keeps working for 24 hours)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { rotateVirtualKeyCommand: impl } = await import("./commands/virtual-keys/rotate.js");
      return impl(id);
    },
  );

  emitsResult(
    virtualKeysCmd
      .command("disable <id>")
      .description(
        "Disable a virtual key (reversible; requests get a distinct virtual_key_disabled error)",
      )
      .option("--reason <text>", "Audit-logged note shown on the key's detail view")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string, options: { reason?: string }) => {
      const { disableVirtualKeyCommand: impl } = await import("./commands/virtual-keys/disable.js");
      return impl(id, options);
    },
  );

  emitsResult(
    virtualKeysCmd
      .command("enable <id>")
      .description("Re-enable a disabled virtual key, restoring it exactly as it was")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { enableVirtualKeyCommand: impl } = await import("./commands/virtual-keys/disable.js");
      return impl(id);
    },
  );

  emitsResult(
    virtualKeysCmd
      .command("revoke <id>")
      .description("Revoke a virtual key (cannot be reactivated)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { revokeVirtualKeyCommand: impl } = await import("./commands/virtual-keys/revoke.js");
      return impl(id);
    },
  );

  // A virtual key lives in the scopes it names, not in one project, so the flag narrows here.
  for (const leaf of virtualKeysCmd.commands) {
    leaf.option("--project <idOrSlug>", VIRTUAL_KEY_PROJECT_FLAG_HELP);
  }
}

function registerGatewayBudgetsCommands(program: Command): void {
  // Add gateway-budgets command group (AI Gateway)
  const gatewayBudgetsCmd = program
    .command("gateway-budgets")
    .description("Manage AI Gateway spend budgets (hierarchical scopes)");

  emitsResult(
    gatewayBudgetsCmd
      .command("list")
      .description("List all budgets across scopes")
      .option(
        "--scope-type <kinds>",
        "Comma-separated filter: organization,team,project,virtual-key,principal,group (default: all)",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { scopeType?: string }) => {
      const { listGatewayBudgetsCommand: impl } =
        await import("./commands/gateway-budgets/list.js");
      return impl(options);
    },
  );

  emitsResult(
    gatewayBudgetsCmd
      .command("create")
      .description("Create a new budget (scope + window + limit)")
      .requiredOption("--name <name>", "Human-readable budget name")
      .option("--description <desc>", "Optional description")
      .requiredOption(
        "--scope <kind>",
        "Budget scope: organization|team|project|virtual-key|principal|group",
      )
      .option("--organization <id>", "Organization id (for scope=organization)")
      .option("--team <id>", "Team id (for scope=team)")
      .option("--project <id>", "Project id (for scope=project)")
      .option("--virtual-key <id>", "Virtual key id (for scope=virtual-key)")
      .option("--principal <id>", "Principal user id (for scope=principal)")
      .option(
        "--group <id>",
        "Group id (for scope=group; --limit becomes the PER-MEMBER allowance)",
      )
      .requiredOption("--window <w>", "Budget window: minute|hour|day|week|month|total|manual")
      .requiredOption(
        "--limit <usd>",
        "Hard cap in USD (e.g. 100 or 49.99). Per member for scope=group",
      )
      .option("--on-breach <action>", "block (default) or warn", "block")
      .option(
        "--timezone <tz>",
        "IANA timezone recorded on the budget for your own reporting. Window boundaries are UTC (e.g. Europe/Amsterdam)",
      )
      .option(
        "--provider-key <id>",
        "Pin the budget to one ModelProvider id (default: counts every provider)",
      )
      .option(
        "--cycle-anchor-at <rfc3339>",
        "Start the budget's cycle at this instant instead of the calendar (e.g. 2026-01-17T09:00:00Z). Not valid on total or manual windows",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      name: string;
      description?: string;
      scope: "organization" | "team" | "project" | "virtual-key" | "principal" | "group";
      organization?: string;
      team?: string;
      project?: string;
      virtualKey?: string;
      principal?: string;
      group?: string;
      window: string;
      limit: string;
      onBreach?: "block" | "warn";
      timezone?: string;
      providerKey?: string;
      cycleAnchorAt?: string;
    }) => {
      const { createGatewayBudgetCommand: impl } =
        await import("./commands/gateway-budgets/create.js");
      return impl(options);
    },
  );

  emitsResult(
    gatewayBudgetsCmd
      .command("reset <id>")
      .description("Move a budget's period boundary to now (never mutates recorded spend)")
      .option("--end-user <id>", "Reset only this end user's bucket (attributed-user templates)")
      .option("--reason <text>", "Audit-logged note for the reset")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string, options: { endUser?: string; reason?: string }) => {
      const { resetGatewayBudgetCommand: impl } =
        await import("./commands/gateway-budgets/reset.js");
      return impl(id, options);
    },
  );

  emitsResult(
    gatewayBudgetsCmd
      .command("update <id>")
      .description("Update a budget's name/description/limit/on-breach/timezone")
      .option("--name <name>", "New display name")
      .option("--description <desc>", "New description")
      .option("--clear-description", "Clear the description")
      .option("--limit <usd>", "New hard-cap in USD")
      .option("--on-breach <action>", "block or warn")
      .option(
        "--timezone <tz>",
        "New IANA timezone. Recorded on the budget; window boundaries stay UTC",
      )
      .option("--clear-timezone", "Clear the timezone override")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (
      id: string,
      options: {
        name?: string;
        description?: string;
        clearDescription?: boolean;
        limit?: string;
        onBreach?: "block" | "warn";
        timezone?: string;
        clearTimezone?: boolean;
      },
    ) => {
      const { updateGatewayBudgetCommand: impl } =
        await import("./commands/gateway-budgets/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    gatewayBudgetsCmd
      .command("archive <id>")
      .description("Archive a budget (stops enforcement; does not delete history)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { archiveGatewayBudgetCommand: impl } =
        await import("./commands/gateway-budgets/archive.js");
      return impl(id);
    },
  );
}

function registerWebhooksCommands(program: Command): void {
  // Add webhooks command group (org-anchored webhook platform)
  const webhooksCmd = program
    .command("webhooks")
    .description("Manage outbound webhook endpoints (org API key; enterprise)");

  emitsResult(
    webhooksCmd
      .command("list")
      .description("List the organization's webhook endpoints")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listWebhooksCommand: impl } = await import("./commands/webhooks/list.js");
      return impl();
    },
  );

  emitsResult(
    webhooksCmd
      .command("get <id>")
      .description("Get one webhook endpoint")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { getWebhookCommand: impl } = await import("./commands/webhooks/get.js");
      return impl(id);
    },
  );

  emitsResult(
    webhooksCmd
      .command("create")
      .description("Create an endpoint; prints the signing secret ONCE")
      .option("--url <url>", "HTTPS receiver URL")
      .option(
        "--queue-url <url>",
        "Amazon SQS queue URL to deliver to instead of a receiver URL (standard queues only)",
      )
      .option(
        "--role-arn <arn>",
        "IAM role to assume to write to the queue; the printed external id goes in its trust policy",
      )
      .option(
        "--access-key-id <id>",
        "Static access key id for the queue, as an alternative to a role. Its secret is read from LANGWATCH_SQS_SECRET_ACCESS_KEY, never from an argument",
      )
      .requiredOption(
        "--events <types>",
        "Comma-separated event types (see: langwatch webhooks event-types)",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      url?: string;
      queueUrl?: string;
      roleArn?: string;
      accessKeyId?: string;
      events: string;
    }) => {
      const { createWebhookCommand: impl } = await import("./commands/webhooks/create.js");
      return impl(options);
    },
  );

  emitsResult(
    webhooksCmd
      .command("update <id>")
      .description("Update an endpoint's address, event subscriptions, or delivery controls")
      .option("--url <url>", "New HTTPS receiver URL")
      .option(
        "--queue-url <url>",
        "New Amazon SQS queue URL (an endpoint keeps the destination kind it was created with)",
      )
      .option("--role-arn <arn>", "New IAM role to assume to write to the queue")
      .option(
        "--access-key-id <id>",
        "New static access key id for the queue. Its secret is read from LANGWATCH_SQS_SECRET_ACCESS_KEY, never from an argument",
      )
      .option("--events <types>", "New comma-separated event types (replaces the set)")
      .option("--max-batch-size <n>", "Envelopes per POST, 1-100")
      .option(
        "--max-batch-delay <ms>",
        "Coalescing window in ms before a partial batch ships, 0-60000",
      )
      .option("--max-in-flight <n>", "Concurrent POSTs to the receiver, 1-8")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (
      id: string,
      options: {
        url?: string;
        queueUrl?: string;
        roleArn?: string;
        accessKeyId?: string;
        events?: string;
        maxBatchSize?: string;
        maxBatchDelay?: string;
        maxInFlight?: string;
      },
    ) => {
      const { updateWebhookCommand: impl } = await import("./commands/webhooks/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    webhooksCmd
      .command("enable <id>")
      .description("Re-enable a disabled endpoint")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { enableWebhookCommand: impl } = await import("./commands/webhooks/update.js");
      return impl(id);
    },
  );

  emitsResult(
    webhooksCmd
      .command("disable <id>")
      .description("Disable an endpoint (queued deliveries drain without sending)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { disableWebhookCommand: impl } = await import("./commands/webhooks/update.js");
      return impl(id);
    },
  );

  emitsResult(
    webhooksCmd
      .command("archive <id>")
      .description("Archive an endpoint (deliveries stop; history stays readable)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { archiveWebhookCommand: impl } = await import("./commands/webhooks/archive.js");
      return impl(id);
    },
  );

  emitsResult(
    webhooksCmd
      .command("roll-secret <id>")
      .description("Roll the signing secret; prints the new one ONCE")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { rollWebhookSecretCommand: impl } = await import("./commands/webhooks/roll-secret.js");
      return impl(id);
    },
  );

  emitsResult(
    webhooksCmd
      .command("test <id>")
      .description("Send a signed test event and report the receiver's answer")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { testWebhookCommand: impl } = await import("./commands/webhooks/test.js");
      return impl(id);
    },
  );

  emitsResult(
    webhooksCmd
      .command("deliveries <id>")
      .description("The endpoint's delivery log with receiver status codes")
      .option("--cursor <cursor>", "Page cursor from the previous call")
      .option("--limit <n>", "Attempts per page (default 50)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { cursor?: string; limit?: string }) => {
      const { webhookDeliveriesCommand: impl } = await import("./commands/webhooks/deliveries.js");
      return impl(id, options);
    },
  );

  emitsResult(
    webhooksCmd
      .command("health <id>")
      .description("Delivery health: status, failure streak, last success")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { webhookHealthCommand: impl } = await import("./commands/webhooks/health.js");
      return impl(id);
    },
  );

  emitsResult(
    webhooksCmd
      .command("event-types")
      .description("The subscribable event catalog, grouped by family")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { webhookEventTypesCommand: impl } = await import("./commands/webhooks/events.js");
      return impl();
    },
  );

  emitsResult(
    webhooksCmd
      .command("events")
      .description("The org's emitted-events log (Stripe /v1/events parity)")
      .option("--type <type>", "Filter by event type")
      .option("--from <instant>", "ISO-8601 or epoch ms lower bound")
      .option("--to <instant>", "ISO-8601 or epoch ms upper bound")
      .option("--cursor <cursor>", "Page cursor from the previous call")
      .option("--limit <n>", "Events per page (default 50)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: {
      type?: string;
      from?: string;
      to?: string;
      cursor?: string;
      limit?: string;
    }) => {
      const { webhookEventsCommand: impl } = await import("./commands/webhooks/events.js");
      return impl(options);
    },
  );
}

function registerSpendEventsCommands(program: Command): void {
  // Add spend-events command group (billing reconciliation pull)
  const spendEventsCmd = program
    .command("spend-events")
    .description("Pull the per-request spend record (org API key; enterprise)");

  emitsResult(
    spendEventsCmd
      .command("list")
      .description("Cursor-paged spend events with filters")
      .option("--from <instant>", "ISO-8601 or epoch ms lower bound (occurred-at)")
      .option("--to <instant>", "ISO-8601 or epoch ms upper bound (occurred-at)")
      .option("--cursor <cursor>", "Page cursor from the previous call")
      .option("--limit <n>", "Events per page (default 50, max 200)")
      .option("--virtual-key <id>", "Filter by virtual key")
      .option("--end-user <id>", "Filter by external end-user id")
      .option("--project <id>", "Filter by project")
      .option("--model <model>", "Filter by model")
      .option("--status <status>", "Filter by status: success|error")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: {
      from?: string;
      to?: string;
      cursor?: string;
      limit?: string;
      virtualKey?: string;
      endUser?: string;
      project?: string;
      model?: string;
      status?: "success" | "error";
    }) => {
      const { listSpendEventsCommand: impl } = await import("./commands/spend-events/list.js");
      return impl(options);
    },
  );

  emitsResult(
    spendEventsCmd
      .command("replay")
      .description("Re-deliver a window's spend envelopes to one endpoint (7-day cap)")
      .requiredOption("--from <instant>", "ISO-8601 or epoch ms window start")
      .requiredOption("--to <instant>", "ISO-8601 or epoch ms window end")
      .requiredOption("--endpoint <id>", "Webhook endpoint id to replay to")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { from: string; to: string; endpoint: string }) => {
      const { spendReplayCommand: impl } = await import("./commands/spend-events/replay.js");
      return impl(options);
    },
  );

  emitsResult(
    spendEventsCmd
      .command("by-user <endUserId>")
      .description("Windowed spend rollup for one external end user")
      .option("--window <window>", "day|week|month (default month)")
      .option("--virtual-key <id>", "Narrow to one virtual key")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (
      endUserId: string,
      options: { window?: "day" | "week" | "month"; virtualKey?: string },
    ) => {
      const { spendByUserCommand: impl } = await import("./commands/spend-events/by-user.js");
      return impl(endUserId, options);
    },
  );

  emitsResult(
    spendEventsCmd
      .command("summary")
      .description(
        "Per-key spend rollups, the reconciliation checksum fast path (settled requests counted separately, never in cost sums)",
      )
      .option(
        "--group-by <keys>",
        "One or two of virtual_key, end_user, project, model, provider, principal, request_type (comma separated), default virtual_key",
      )
      .option("--bucket <size>", "Add a time column: none (default), hour or day")
      .option("--timezone <zone>", "Zone the time bucket falls on, default UTC")
      .option(
        "--allow-unstable",
        "Group by model, provider or time over a range still receiving outcomes, accepting approximate totals",
      )
      .option("--from <instant>", "Range start (ISO or unix ms), default 24h ago")
      .option("--to <instant>", "Range end (ISO or unix ms), default now")
      .option("--project <id>", "Narrow to one project")
      .option("--team <id>", "Narrow to the projects one team owns")
      .option("--model <name...>", "Narrow to these models")
      .option("--provider <id...>", "Narrow to these model providers")
      .option("--end-user <id...>", "Narrow to these end users")
      .option("--metadata <pair...>", "Narrow by your own request metadata, written key=value")
      .option(
        "--limit <n>",
        "Rows fetched per page, default 500. The walk always covers the whole window",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      groupBy?: string;
      bucket?: string;
      timezone?: string;
      allowUnstable?: boolean;
      from?: string;
      to?: string;
      project?: string;
      team?: string;
      model?: string[];
      provider?: string[];
      endUser?: string[];
      metadata?: string[];
      limit?: string;
    }) => {
      const { spendSummaryCommand: impl } = await import("./commands/spend-events/summary.js");
      return impl(options);
    },
  );
}

function registerAnnotationCommands(program: Command): void {
  // Add annotation command group
  const annotationCmd = program.command("annotation").description("Manage trace annotations");

  emitsResult(
    annotationCmd
      .command("list")
      .description("List all annotations (optionally filtered by trace)")
      .option("--trace-id <traceId>", "Filter by trace ID")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { traceId?: string }) => {
      const { listAnnotationsCommand: impl } = await import("./commands/annotations/list.js");
      return impl(options);
    },
  );

  emitsResult(
    annotationCmd
      .command("get <id>")
      .description("Get annotation details by ID")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { getAnnotationCommand: impl } = await import("./commands/annotations/get.js");
      return impl(id);
    },
  );

  emitsResult(
    annotationCmd
      .command("create <traceId>")
      .description("Create an annotation for a trace")
      .option("--comment <comment>", "Annotation comment (required)")
      .option("--thumbs-up", "Mark as thumbs up (exactly one of --thumbs-up/--thumbs-down)")
      .option("--thumbs-down", "Mark as thumbs down (exactly one of --thumbs-up/--thumbs-down)")
      .option("--email <email>", "Email of the annotator")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      traceId: string,
      options: { comment?: string; thumbsUp?: boolean; thumbsDown?: boolean; email?: string },
    ) => {
      const { createAnnotationCommand: impl } = await import("./commands/annotations/create.js");
      return impl(traceId, options);
    },
  );

  emitsResult(
    annotationCmd
      .command("delete <id>")
      .description("Delete an annotation")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { deleteAnnotationCommand: impl } = await import("./commands/annotations/delete.js");
      return impl(id);
    },
  );
}

function registerQueryCommands(program: Command): void {
  // `run` is the DEFAULT subcommand, so `langwatch query "SELECT …"` reaches it
  // with the statement as its argument while `langwatch query schema` still
  // resolves to the sibling. Without the default, commander would read the
  // statement as an unknown subcommand name.
  const queryCmd = program
    .command("query")
    .description("Run LangWatchQL analytics SQL and discover what can be queried");

  emitsResult(
    queryCmd
      .command("run [sql]", { isDefault: true })
      .description("Run one LangWatchQL statement, exactly as written")
      .option("--sql-file <path>", "Read the statement from a file instead of the argument")
      .option(
        "--start <datetime>",
        "Period start for statements declaring {dashboard_context_period_start:DateTime}",
      )
      .option(
        "--end <datetime>",
        "Period end for statements declaring {dashboard_context_period_end:DateTime}",
      )
      .option("--param <key=value>", "Bound parameter value (repeatable)", collectParam)
      .option("--limit <n>", "Rows to keep from the result")
      .option(
        "-f, --format <format>",
        "table (default), json, jsonl (one object per row, JSON columns parsed back) or csv",
        "table",
      )
      .option(
        "--page-by <mode>",
        "keyset: walk every page by rebinding the statement's {after_ts} and {after_id} parameters, without rewriting the statement",
      )
      .option("--out <file>", "Write the result to a file instead of stdout")
      .option("--project <idOrSlug>", QUERY_PROJECT_FLAG_HELP)
      .option(
        "--projects <ids>",
        'Project ids to read, comma separated, or "all" for every project the key can read. A login that reaches several projects must name them or pass all; one that reads a single project defaults to it',
      )
      .option(
        "--sources <list>",
        "Trace sources {dashboard_context_sources:Array(String)} is bound to, comma separated (default: application)",
      ),
    async (sql: string | undefined, options: Record<string, string>) => {
      const { runQueryCommand: impl } = await import("./commands/query/run.js");
      return impl(sql, options);
    },
  );

  emitsResult(
    queryCmd
      .command("schema")
      .description("List the analytics views and columns a statement can name")
      .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { project?: string }) => {
      const { queryLwqlSchemaCommand: impl } = await import("./commands/query/schema.js");
      return impl(options);
    },
  );

  emitsResult(
    queryCmd
      .command("reference")
      .description(
        "Describe both query languages: the analytics SQL, the trace filter, worked examples, and which one answers which question",
      )
      .option(
        "--section <section>",
        "Print one section only: lwql, trace-filter, examples or decisions",
      )
      .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { section?: string; project?: string }) => {
      const { queryReferenceCommand: impl } = await import("./commands/query/reference.js");
      return impl(options);
    },
  );

  emitsResult(
    queryCmd
      .command("examples")
      .description("Print worked queries in both languages, with their parameters")
      .option("--tag <tag>", "Only examples carrying this tag or intent")
      .option("--language <language>", "Only examples in this language: lwql or trace-filter")
      .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { tag?: string; language?: string; project?: string }) => {
      const { queryExamplesCommand: impl } = await import("./commands/query/examples.js");
      return impl(options);
    },
  );
}

function registerAnalyticsCommands(program: Command): void {
  // Add analytics command group
  const analyticsCmd = program.command("analytics").description("Query analytics and metrics");

  emitsResult(
    analyticsCmd
      .command("query")
      .description("Query timeseries analytics (costs, latency, token usage, etc.)")
      .option(
        "-m, --metric <metric>",
        "Metric to query (preset name or raw metric path, default: trace-count)",
      )
      .option(
        "-a, --aggregation <aggregation>",
        "Aggregation type: cardinality, avg, sum, min, max, p95, p99",
      )
      .option("--start-date <date>", startDateHelp())
      .option("--end-date <date>", endDateHelp())
      .option("--since <lookback>", SINCE_HELP)
      .option("--group-by <field>", "Group by field (e.g. metadata.model)")
      .option("--time-scale <scale>", "Time scale: 'full' for aggregate, or interval in seconds")
      .option(
        "--include-langy",
        "Count Langy's own turns too (left out by default, as in the Trace Explorer)",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: {
      metric?: string;
      aggregation?: string;
      startDate?: string;
      endDate?: string;
      since?: string;
      groupBy?: string;
      timeScale?: string;
      includeLangy?: boolean;
    }) => {
      const { queryAnalyticsCommand: impl } = await import("./commands/analytics/query.js");
      const { includeLangy, ...rest } = options;
      return impl({ ...rest, shouldIncludeLangy: includeLangy });
    },
  );
}

function registerInstantEvalCommands(program: Command): void {
  // Instant Evals. One question, asked of every trace, conversation or model
  // call in a window. The input is a LangWatchQL statement; `--target` writes
  // one for the caller and the run hands it back so they can edit it.
  const instantEvalCmd = program
    .command("instant-eval")
    .description("Ask one question of every trace, conversation or model call you have");

  const INSTANT_EVAL_ASK_HELP =
    "The question, in your own words. Repeat it to ask several questions of the same text: one classification answers them all, so three questions cost about what one does";
  const INSTANT_EVAL_CRITERIA_HELP =
    "For a yes or no question: what counts as yes, then what counts as no. Write it twice, after the --ask it describes";
  const INSTANT_EVAL_SCORE_HELP =
    "Ask for a rating instead of a yes or no, on the whole-numbered scale given as min..max, for example 1..5";
  const INSTANT_EVAL_CATEGORY_HELP =
    "Ask which option fits, written name=what it means. Repeat it for each option, after the --ask it describes";
  const INSTANT_EVAL_THRESHOLD_HELP =
    "For a yes or no question: the probability at or above which the answer counts as yes. Without one the column carries the probability itself";
  const INSTANT_EVAL_ID_HELP =
    "What to call the question before it, which becomes its column and the name its judgements are filed under (default: q1, q2 and so on)";
  const INSTANT_EVAL_QUESTIONS_FILE_HELP =
    "Read the questions from a JSON or YAML file, which is how several questions each carry their own criteria, scale or options";
  const INSTANT_EVAL_TARGET_HELP =
    "What one judged row is: traces, threads or llm-spans (default: traces)";
  const INSTANT_EVAL_FILTER_HELP =
    'Narrow the rows with a trace filter, in the language the trace explorer\'s search bar speaks, for example "service:checkout AND cost:>0.01"';
  const INSTANT_EVAL_LAST_HELP =
    "How far back to look, as a number and a unit: 7d, 24h, 30m, 2w (default: 7d)";
  const INSTANT_EVAL_SQL_HELP =
    "Run a LangWatchQL statement of your own instead of a target. It must project TraceId and at least one eval function column";
  const INSTANT_EVAL_LIMIT_HELP =
    "Rows the run may judge (default: 1000). Ten thousand is allowed on every plan and a hundred thousand on a plan that lifts the cap";
  // Hidden on `run`, where waiting is the default. `status` still offers it.
  const INSTANT_EVAL_WAIT_HELP =
    "Wait for the run to finish, up to 45 minutes or the number of minutes given, and exit non-zero when it failed";
  const INSTANT_EVAL_START_HELP = "Oldest instant to judge (ISO-8601 or epoch ms)";
  const INSTANT_EVAL_END_HELP = "Newest instant to judge (ISO-8601 or epoch ms)";
  const INSTANT_EVAL_PARAM_HELP = "Bind one of your statement's parameters, written key=value";

  const instantEvalRunCmd = instantEvalCmd
    .command("run [question]")
    .description("Ask your question of every row it finds, and print the matches when it is done");
  const readInstantEvalRunQuestions = trackQuestionFlags(instantEvalRunCmd);

  rendersOwnResult(
    instantEvalRunCmd
      .option("--ask <question>", INSTANT_EVAL_ASK_HELP, collectParam)
      .option("--criteria <text>", INSTANT_EVAL_CRITERIA_HELP, collectParam)
      .option("--score <min..max>", INSTANT_EVAL_SCORE_HELP)
      .option("--category <name=description>", INSTANT_EVAL_CATEGORY_HELP, collectParam)
      .option("--threshold <probability>", INSTANT_EVAL_THRESHOLD_HELP)
      .option("--id <name>", INSTANT_EVAL_ID_HELP)
      .option("--questions-file <path>", INSTANT_EVAL_QUESTIONS_FILE_HELP)
      .option("--target <target>", INSTANT_EVAL_TARGET_HELP)
      .option("--filter <filter>", INSTANT_EVAL_FILTER_HELP)
      .option("--last <window>", INSTANT_EVAL_LAST_HELP)
      .option("--start <instant>", INSTANT_EVAL_START_HELP)
      .option("--end <instant>", INSTANT_EVAL_END_HELP)
      .option("--sql <statement>", INSTANT_EVAL_SQL_HELP)
      .option("--sql-file <path>", "Read the statement from a file")
      .option("--param <pair>", INSTANT_EVAL_PARAM_HELP, collectParam)
      .option("--limit <n>", INSTANT_EVAL_LIMIT_HELP)
      .option("--name <name>", "What to call the run. Yours to choose")
      .option("--estimate", "Price the run and exit without starting it")
      .option("--detach", "Create the run and return its id instead of waiting for it")
      .option("--show <n>", "Rows to print when the run finishes (default 20, at most 25)")
      // A run waits by default now, so --wait asks for what already happens.
      // Kept and hidden so a line written against the old shape still runs.
      .addOption(new Option("--wait [minutes]", INSTANT_EVAL_WAIT_HELP).hideHelp())
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
  ).action(async (question: string | undefined, _options: unknown, command: Command) => {
    // Merged globals: a root-position `--output` only lands on the ROOT
    // command, so the leaf's own opts would silently drop it. The question
    // flags are dropped here because the tracker read them in the order they
    // were written, which is what attaches a modifier to its own question.
    const {
      ask: _ask,
      criteria: _criteria,
      category: _category,
      score: _score,
      threshold: _threshold,
      id: _id,
      ...rest
    } = command.optsWithGlobals();
    const drafts = readInstantEvalRunQuestions();
    const { runInstantEvalCommand: impl } = await import("./commands/instant-evals/run.js");
    await impl(question, rest, drafts);
  });

  const instantEvalEstimateCmd = instantEvalCmd
    .command("estimate [question]")
    .description("Price a run without starting it");
  const readInstantEvalEstimateQuestions = trackQuestionFlags(instantEvalEstimateCmd);

  emitsResult(
    instantEvalEstimateCmd
      .option("--ask <question>", INSTANT_EVAL_ASK_HELP, collectParam)
      .option("--criteria <text>", INSTANT_EVAL_CRITERIA_HELP, collectParam)
      .option("--score <min..max>", INSTANT_EVAL_SCORE_HELP)
      .option("--category <name=description>", INSTANT_EVAL_CATEGORY_HELP, collectParam)
      .option("--threshold <probability>", INSTANT_EVAL_THRESHOLD_HELP)
      .option("--id <name>", INSTANT_EVAL_ID_HELP)
      .option("--questions-file <path>", INSTANT_EVAL_QUESTIONS_FILE_HELP)
      .option("--target <target>", INSTANT_EVAL_TARGET_HELP)
      .option("--filter <filter>", INSTANT_EVAL_FILTER_HELP)
      .option("--last <window>", INSTANT_EVAL_LAST_HELP)
      .option("--start <instant>", INSTANT_EVAL_START_HELP)
      .option("--end <instant>", INSTANT_EVAL_END_HELP)
      .option("--sql <statement>", INSTANT_EVAL_SQL_HELP)
      .option("--sql-file <path>", "Read the statement from a file")
      .option("--param <pair>", INSTANT_EVAL_PARAM_HELP, collectParam)
      .option("--limit <n>", INSTANT_EVAL_LIMIT_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (question: string | undefined, _options: unknown, command: Command) => {
      const {
        ask: _ask,
        criteria: _criteria,
        category: _category,
        score: _score,
        threshold: _threshold,
        id: _id,
        ...rest
      } = command.optsWithGlobals();
      const drafts = readInstantEvalEstimateQuestions();
      const { estimateInstantEvalCommand: impl } =
        await import("./commands/instant-evals/estimate.js");
      return impl(question, rest, drafts);
    },
  );

  rendersOwnResult(
    instantEvalCmd
      .command("status <id>")
      .description("Read one run: where it is, what it matched, what it cost")
      .option("--wait [minutes]", INSTANT_EVAL_WAIT_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
  ).action(async (id: string, _options: unknown, command: Command) => {
    const { statusInstantEvalCommand: impl } = await import("./commands/instant-evals/status.js");
    await impl(id, command.optsWithGlobals());
  });

  emitsResult(
    instantEvalCmd
      .command("list")
      .description("List the project's runs, newest first")
      .option("--limit <n>", "Runs to list, at most one hundred (default: 20)")
      .option("--before <instant>", "List runs accepted before this instant (ISO-8601)")
      .option("--before-id <id>", "The id of the last run of the previous page")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { limit?: string; before?: string; beforeId?: string }) => {
      const { listInstantEvalsCommand: impl } = await import("./commands/instant-evals/list.js");
      return impl(options);
    },
  );

  emitsResult(
    instantEvalCmd
      .command("results <id>")
      .description("Read a page of the run's judgements")
      .option("--question <id>", "Only this question's judgements")
      .option("--matched", "Only judgements that matched")
      .option("--unmatched", "Only judgements that did not match")
      .option("--status <status>", "Only judgements in this state: judged, skipped or failed")
      .option("--limit <n>", "Judgements per page, at most one thousand (default: 100)")
      .option("--cursor <cursor>", "The cursor the previous page answered with")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      id: string,
      options: {
        question?: string;
        matched?: boolean;
        unmatched?: boolean;
        status?: string;
        limit?: string;
        cursor?: string;
      },
    ) => {
      const { resultsInstantEvalCommand: impl } =
        await import("./commands/instant-evals/results.js");
      return impl(id, options);
    },
  );

  emitsResult(
    instantEvalCmd
      .command("sample <id>")
      .description("Read a few rows with the text that was judged beside the verdict")
      .option("-n, --number <n>", "Rows to read, at most twenty five (default: 5)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { number?: string }) => {
      const { sampleInstantEvalCommand: impl } = await import("./commands/instant-evals/sample.js");
      return impl(id, options);
    },
  );

  emitsResult(
    instantEvalCmd
      .command("cancel <id>")
      .description("Ask a run to stop before its next page")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { cancelInstantEvalCommand: impl } = await import("./commands/instant-evals/cancel.js");
      return impl(id);
    },
  );
}

function registerTraceCommands(program: Command): void {
  // Add trace command group
  const traceCmd = program.command("trace").description("Search and inspect traces");

  rendersOwnResult(
    traceCmd
      .command("search")
      .description(
        `Search traces by text, filter and time window. Reads the last ${DEFAULT_LOOKBACK} by default; when that finds nothing and no window was given, it searches the last ${WIDENED_LOOKBACK} once and says so. An empty answer names the project, window and filters it read`,
      )
      .option(
        "-q, --query <query>",
        "Text search over the trace input, output and span names; no filter field holds the input or output text. Plain text only: AND, OR and NOT are matched as words, not as operators",
      )
      .option(
        "--filter <filter>",
        'Trace filter, the language the Trace Explorer search bar speaks: "status:error AND model:gpt-*", "label:production" (the metadata labels), "trace.attribute.langwatch.user_id:alice", "evaluatorVerdict:fail", and a quoted phrase with no field for the input and output text. Combined with -q and the other flags. `langwatch trace fields` lists every field',
      )
      .option("--start-date <date>", startDateHelp())
      .option("--end-date <date>", endDateHelp())
      .option("--since <lookback>", SINCE_HELP)
      .option("--limit <n>", "Max results to return (default: 25)")
      .option(
        "--origin <origins>",
        "Filter by trace origin, comma-separated (e.g. application,evaluation,simulation,playground,langy); 'application' includes traces with no recorded origin",
      )
      .option(
        "--errors-only",
        "Only traces that contain an error. The error is on the span, not in the searchable text, so this is the way to find failures",
      )
      .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
  ).action(async (_options: unknown, command: Command) => {
    const { searchTracesCommand: impl } = await import("./commands/traces/search.js");
    // Merged globals: `printResult` resolves the format from what it is handed,
    // and commander puts a root-position `--output` only on the ROOT, so the
    // leaf's own opts would silently drop the flag the caller passed.
    await impl(command.optsWithGlobals());
  });

  traceCmd
    .command("export")
    .description(
      `Export traces as CSV, JSONL, or JSON. Reads the last ${DEFAULT_LOOKBACK} by default; an empty export says on stderr what it read`,
    )
    .option("--start-date <date>", startDateHelp())
    .option("--end-date <date>", endDateHelp())
    .option("--since <lookback>", SINCE_HELP)
    .option(
      "-q, --query <query>",
      "Text search query to filter traces. Plain text only: AND, OR and NOT are matched as words, not as operators",
    )
    .option(
      "--origin <origins>",
      "Filter by trace origin, comma-separated (e.g. application,evaluation,simulation,playground,langy); 'application' includes traces with no recorded origin",
    )
    .option(
      "--errors-only",
      "Only traces that contain an error. The error is on the span, not in the searchable text, so this is the way to find failures",
    )
    .option("-f, --format <format>", "Output format: jsonl (default), csv, or json", "jsonl")
    .option("-o, --output <file>", "Write output to file instead of stdout")
    .option(
      "--limit <n>",
      "Max traces to export (default: 1000); limits above one server page are fetched by cursor paging",
    )
    .option("--include-spans", "Include full span data for each trace (slower, larger output)")
    .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
    .action(
      async (options: {
        startDate?: string;
        endDate?: string;
        since?: string;
        query?: string;
        origin?: string;
        format?: string;
        output?: string;
        limit?: string;
        includeSpans?: boolean;
        project?: string;
      }) => {
        const { exportTracesCommand: impl } = await import("./commands/traces/export.js");
        await impl(options);
      },
    );

  rendersOwnResult(
    traceCmd
      .command("get <traceId>")
      .description(
        "Get full trace details by ID. Also accepts a span ID or a scenario run ID, any case. Retries briefly while a just-sent trace is still being stored.",
      )
      .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
      .option(
        "-f, --format <format>",
        "Output format: digest (default, human-readable) or json",
        "digest",
      ),
  ).action(async (traceId: string, _options: unknown, command: Command) => {
    const { getTraceCommand: impl } = await import("./commands/traces/get.js");
    await impl(traceId, command.optsWithGlobals());
  });

  rendersOwnResult(
    traceCmd
      .command("transcript <traceId>")
      .description("Print the coding-agent transcript of a trace (what the agent did, in order)")
      .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
      .option(
        "-f, --format <format>",
        "Output format: table (default, human-readable) or json",
        "table",
      ),
  ).action(async (traceId: string, _options: unknown, command: Command) => {
    const { transcriptTraceCommand: impl } = await import("./commands/traces/transcript.js");
    await impl(traceId, command.optsWithGlobals());
  });

  emitsResult(
    traceCmd
      .command("facets [field]")
      .description(
        "Discover what the filter fields actually hold in this project. With no field, every facet and its top values; with a field, that field's values and counts",
      )
      .option("--prefix <prefix>", "Only values starting with this. Needs a field")
      .option("--limit <n>", "Values to return, 1 to 1000 (default: 50). Needs a field")
      .option("--start-date <date>", startDateHelp())
      .option("--end-date <date>", endDateHelp())
      .option("--since <lookback>", SINCE_HELP)
      .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (field: string | undefined, options: Record<string, string>) => {
      const { traceFacetsCommand: impl } = await import("./commands/traces/facets.js");
      return impl(field, options);
    },
  );

  emitsResult(
    traceCmd
      .command("fields")
      .description("List every field a trace filter can name, with its value type and group")
      .option("--syntax", "Print the filter language's syntax instead of the field list")
      .option("--examples", "Print worked filter queries instead of the field list")
      .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: Record<string, string>) => {
      const { traceFieldsCommand: impl } = await import("./commands/traces/fields.js");
      return impl(options);
    },
  );
}

function registerSessionCommands(program: Command): void {
  // Add session command group
  const sessionCmd = program.command("session").description("Inspect coding-agent sessions");

  rendersOwnResult(
    sessionCmd
      .command("events <sessionId>")
      .description(
        "List a coding-agent session's events (model calls, compactions, rate limits, tool runs) in time order",
      )
      .option(
        "--kinds <kinds>",
        "Comma-separated event kinds to include (e.g. model_call,compaction,rate_limit)",
      )
      .option(
        "--limit <n>",
        "Max events to return (default: 500); larger limits are fetched by cursor paging",
      )
      .option(
        "--from <date>",
        "Start date (ISO string or epoch ms); with --to, prunes storage partitions for faster reads",
      )
      .option("--to <date>", "End date (ISO string or epoch ms)")
      .option("--project <idOrSlug>", PROJECT_FLAG_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
  ).action(async (sessionId: string, _options: unknown, command: Command) => {
    const { sessionEventsCommand: impl } = await import("./commands/sessions/events.js");
    await impl(sessionId, command.optsWithGlobals());
  });
}

function registerScenarioCommands(program: Command): void {
  // Add scenario command group
  const scenarioCmd = program.command("scenario").description("Manage scenarios");

  emitsResult(
    scenarioCmd
      .command("list")
      .description("List all scenarios in the project")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listScenariosCommand: impl } = await import("./commands/scenarios/list.js");
      return impl();
    },
  );

  emitsResult(
    scenarioCmd
      .command("get <reference>")
      .description("Get scenario details by ID or name")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { getScenarioCommand: impl } = await import("./commands/scenarios/get.js");
      return impl(id);
    },
  );

  emitsResult(
    scenarioCmd
      .command("create <name>")
      .description(`Create a new scenario. ${SCENARIO_CREATE_SUITE_PICK}`)
      .requiredOption("--situation <situation>", "The situation/context for the scenario")
      .option("--criteria <criteria>", "Comma-separated list of evaluation criteria")
      .option("--labels <labels>", "Comma-separated list of labels")
      .option("--test-suite <test-suite>", SCENARIO_CREATE_TEST_SUITE_FLAG_HELP)
      .option("--field <pair>", SCENARIO_FIELD_FLAG_HELP, collectParam)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      name: string,
      options: {
        situation: string;
        criteria?: string;
        labels?: string;
        testSuite?: string;
        field?: string[];
      },
    ) => {
      const { createScenarioCommand: impl } = await import("./commands/scenarios/create.js");
      return impl(name, options);
    },
  );

  const scenarioUpdateCmd = scenarioCmd
    .command("update <reference>")
    .description("Update an existing scenario, named by ID or name")
    .option("--name <name>", "New scenario name")
    .option("--situation <situation>", "New situation/context")
    .option("--criteria <criteria>", "New comma-separated list of criteria (replaces existing)")
    .option("--labels <labels>", "New comma-separated list of labels (replaces existing)")
    .option("--test-suite <test-suite>", TEST_SUITE_FLAG_HELP)
    .option("--no-test-suite", "Take the scenario out of its test suite")
    .option("--field <pair>", SCENARIO_FIELD_FLAG_HELP, collectParam)
    .option("-f, --format <format>", "Output format: table (default) or json", "table");

  const readScenarioTestSuiteFlags = trackTestSuiteFlags(scenarioUpdateCmd);

  emitsResult(
    scenarioUpdateCmd,
    async (
      id: string,
      options: {
        name?: string;
        situation?: string;
        criteria?: string;
        labels?: string;
        field?: string[];
      },
    ) => {
      const { testSuite, noTestSuite } = readScenarioTestSuiteFlags();
      const { updateScenarioCommand: impl } = await import("./commands/scenarios/update.js");
      return impl(id, {
        name: options.name,
        situation: options.situation,
        criteria: options.criteria,
        labels: options.labels,
        testSuite,
        noTestSuite,
        field: options.field,
      });
    },
  );

  rendersOwnResult(
    scenarioCmd
      .command("run <reference>")
      .description("Run one scenario, named by ID or name, against one or more targets")
      .option("--target <target>", TARGET_FLAG_HELP, collectParam)
      .option("--name <name>", RUN_NAME_FLAG_HELP)
      .option("--repeat <n>", REPEAT_FLAG_HELP)
      .option("--param <pair>", PARAM_FLAG_HELP, collectParam)
      .option("--note <text>", NOTE_FLAG_HELP)
      .option("--idempotency-key <key>", IDEMPOTENCY_KEY_FLAG_HELP)
      .option(
        "--wait [minutes]",
        "Wait for the run to complete, up to 45 minutes or the number of minutes given, and exit non-zero when a run failed",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
  ).action(async (id: string, _options: unknown, command: Command) => {
    const { runScenarioCommand: impl } = await import("./commands/scenarios/run.js");
    // Merged globals: a root-position `--output` only lands on the ROOT
    // command, so the leaf's own opts would silently drop it.
    await impl(id, command.optsWithGlobals());
  });

  // Version history of a scenario. Nested under `scenario` because a version
  // is a state of one case, never a resource of its own.
  const scenarioVersionCmd = scenarioCmd
    .command("version")
    .description("Read the saved versions of a scenario");

  emitsResult(
    scenarioVersionCmd
      .command("list <scenarioId>")
      .description("List the saved versions of a scenario, newest first")
      .option("--limit <n>", "Max versions to read (default: 20)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (scenarioId: string, options: { limit?: string }) => {
      const { listScenarioVersionsCommand: impl } =
        await import("./commands/scenarios/versions/list.js");
      return impl(scenarioId, options);
    },
  );

  emitsResult(
    scenarioVersionCmd
      .command("get <scenarioId> <version>")
      .description("Read one saved version of a scenario")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (scenarioId: string, version: string) => {
      const { getScenarioVersionCommand: impl } =
        await import("./commands/scenarios/versions/get.js");
      return impl(scenarioId, version);
    },
  );

  emitsResult(
    scenarioCmd
      .command("delete <reference>")
      .description("Archive (soft-delete) a scenario, named by ID or name")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { deleteScenarioCommand: impl } = await import("./commands/scenarios/delete.js");
      return impl(id);
    },
  );
}

function registerRunPlanCommands(program: Command): void {
  // Run plans. A run plan is a named configuration: a scope, targets, a repeat
  // count and the two models. The name is its identity, so running under a
  // name already in use joins that plan's history.
  const runPlanCmd = program
    .command("run-plan")
    .description("Run scenarios and read the plans those runs are filed under");

  const runPlanRunCmd = runPlanCmd.command("run").description("Run a configuration under a name");
  const readRunPlanEvaluatorFlags = trackEvaluatorFlags(runPlanRunCmd);

  rendersOwnResult(
    runPlanRunCmd
      .option("--target <target>", TARGET_FLAG_HELP, collectParam)
      .option("--all", SCOPE_ALL_FLAG_HELP)
      .option("--test-suite <name-or-id>", SCOPE_TEST_SUITE_FLAG_HELP, collectParam)
      // `--suite` is the name this flag shipped under. It is kept as an alias so
      // a saved command line still runs, and it is left out of the help so the
      // canonical spelling is the one a reader learns.
      .addOption(
        new Option("--suite <name-or-id>", SCOPE_TEST_SUITE_FLAG_HELP)
          .argParser(collectParam)
          .hideHelp(),
      )
      .option("--label <label>", SCOPE_LABEL_FLAG_HELP, collectParam)
      .option("--scenario <id>", SCOPE_SCENARIO_FLAG_HELP, collectParam)
      .option("--name <name>", RUN_NAME_FLAG_HELP)
      .option("--repeat <n>", REPEAT_FLAG_HELP)
      .option("--max-parallel <n>", MAX_PARALLEL_FLAG_HELP)
      .option("--one-at-a-time", ONE_AT_A_TIME_FLAG_HELP)
      .option("--simulator-model <model>", SIMULATOR_MODEL_FLAG_HELP)
      .option("--judge-model <model>", JUDGE_MODEL_FLAG_HELP)
      .option("--evaluator <id-or-slug>", PLAN_EVALUATOR_FLAG_HELP, collectParam)
      .option("--required", EVALUATOR_REQUIRED_FLAG_HELP)
      .option("--not-required", EVALUATOR_NOT_REQUIRED_FLAG_HELP)
      .option("--evaluators-json <file-or-json>", EVALUATORS_JSON_FLAG_HELP)
      .option("--param <pair>", PARAM_FLAG_HELP, collectParam)
      .option("--note <text>", NOTE_FLAG_HELP)
      .option("--idempotency-key <key>", IDEMPOTENCY_KEY_FLAG_HELP)
      .option(
        "--wait [minutes]",
        "Wait for the run to complete, up to 45 minutes or the number of minutes given, and exit non-zero when a run failed",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
  ).action(async (_options: unknown, command: Command) => {
    // Merged globals: a root-position `--output` only lands on the ROOT
    // command, so the leaf's own opts would silently drop it.
    const {
      suite,
      evaluator: _evaluator,
      required: _required,
      notRequired: _notRequired,
      ...rest
    } = command.optsWithGlobals();
    const testSuite: string[] = [...(rest.testSuite ?? []), ...(suite ?? [])];
    const evaluators = readRunPlanEvaluatorFlags();
    const { runRunPlanCommand: impl } = await import("./commands/run-plans/run.js");
    await impl({
      ...rest,
      ...(testSuite.length > 0 ? { testSuite } : {}),
      ...(evaluators ? { evaluators } : {}),
    });
  });

  emitsResult(
    runPlanCmd
      .command("list")
      .description("List the run plans of the project")
      .option("--archived", "Include archived run plans")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { archived?: boolean }) => {
      const { listRunPlansCommand: impl } = await import("./commands/run-plans/list.js");
      return impl(options);
    },
  );

  emitsResult(
    runPlanCmd
      .command("get <id>")
      .description("Read one run plan")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { getRunPlanCommand: impl } = await import("./commands/run-plans/get.js");
      return impl(id);
    },
  );

  emitsResult(
    runPlanCmd
      .command("archive <id>")
      .description("Archive a run plan, keeping its run history")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { archiveRunPlanCommand: impl } = await import("./commands/run-plans/archive.js");
      return impl(id);
    },
  );
}

function registerTestSuiteCommands(program: Command): void {
  // Test suites. A test suite is a group of scenarios: a name and the
  // scenarios filed in it. It holds no targets, so a run carries them.
  // `suite` is the name the group shipped under and stays as an alias.
  const testSuiteCmd = program
    .command("test-suite")
    .alias("suite")
    .description("Manage test suites, the groups a scenario is filed in");

  emitsResult(
    testSuiteCmd
      .command("list")
      .description("List the test suites of the project")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listTestSuitesCommand: impl } = await import("./commands/test-suites/list.js");
      return impl();
    },
  );

  const testSuiteCreateCmd = testSuiteCmd
    .command("create <name>")
    .description("Create a test suite, with the fields and evaluators it declares")
    .option("--field <definition>", SUITE_FIELD_FLAG_HELP, collectParam)
    .option("--evaluator <id-or-slug>", EVALUATOR_FLAG_HELP, collectParam)
    .option("--required", EVALUATOR_REQUIRED_FLAG_HELP)
    .option("--not-required", EVALUATOR_NOT_REQUIRED_FLAG_HELP)
    .option("--evaluators-json <file-or-json>", EVALUATORS_JSON_FLAG_HELP)
    .option("-f, --format <format>", "Output format: table (default) or json", "table");
  const readSuiteCreateEvaluatorFlags = trackEvaluatorFlags(testSuiteCreateCmd);

  emitsResult(
    testSuiteCreateCmd,
    async (name: string, options: { field?: string[]; evaluatorsJson?: string }) => {
      const evaluators = readSuiteCreateEvaluatorFlags();
      const { createTestSuiteCommand: impl } = await import("./commands/test-suites/create.js");
      return impl(name, {
        field: options.field,
        evaluators,
        evaluatorsJson: options.evaluatorsJson,
      });
    },
  );

  const testSuiteUpdateCmd = testSuiteCmd
    .command("update <suite>")
    .description("Edit a test suite: its name, its fields or its evaluators")
    .option("--name <name>", "The new name. The slug is kept.")
    .option("--field <definition>", SUITE_FIELD_FLAG_HELP, collectParam)
    .option("--evaluator <id-or-slug>", EVALUATOR_FLAG_HELP, collectParam)
    .option("--required", EVALUATOR_REQUIRED_FLAG_HELP)
    .option("--not-required", EVALUATOR_NOT_REQUIRED_FLAG_HELP)
    .option("--evaluators-json <file-or-json>", EVALUATORS_JSON_FLAG_HELP)
    .option("-f, --format <format>", "Output format: table (default) or json", "table");
  const readSuiteUpdateEvaluatorFlags = trackEvaluatorFlags(testSuiteUpdateCmd);

  emitsResult(
    testSuiteUpdateCmd,
    async (
      suite: string,
      options: { name?: string; field?: string[]; evaluatorsJson?: string },
    ) => {
      const evaluators = readSuiteUpdateEvaluatorFlags();
      const { updateTestSuiteCommand: impl } = await import("./commands/test-suites/update.js");
      return impl(suite, {
        name: options.name,
        field: options.field,
        evaluators,
        evaluatorsJson: options.evaluatorsJson,
      });
    },
  );

  emitsResult(
    testSuiteCmd
      .command("get <suite>")
      .description("Read one test suite, named by ID or by name")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (suite: string) => {
      const { getTestSuiteCommand: impl } = await import("./commands/test-suites/get.js");
      return impl(suite);
    },
  );

  emitsResult(
    testSuiteCmd
      .command("rename <suite> <name>")
      .description("Rename a test suite, keeping its slug")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (suite: string, name: string) => {
      const { renameTestSuiteCommand: impl } = await import("./commands/test-suites/rename.js");
      return impl(suite, name);
    },
  );

  emitsResult(
    testSuiteCmd
      .command("archive <suite>")
      .description("Archive a test suite and every scenario filed in it")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (suite: string) => {
      const { archiveTestSuiteCommand: impl } = await import("./commands/test-suites/archive.js");
      return impl(suite);
    },
  );

  emitsResult(
    testSuiteCmd
      .command("templates")
      .description("List the suite templates: everyday archetypes and red team packs")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listSuiteTemplatesCommand: impl } =
        await import("./commands/test-suites/templates.js");
      return impl();
    },
  );

  emitsResult(
    testSuiteCmd
      .command("apply-template <templateId>")
      .description("Create a test suite from a template, fitted to the agent under test")
      .requiredOption("--agent-name <name>", "The name of the agent under test")
      .option("--tool <tool>", "A tool the agent can call. Repeat for more.", collectParam)
      .option(
        "--must-never <rule>",
        "Something the agent must never do. Repeat for more.",
        collectParam,
      )
      .option("--name <name>", "The suite name. Defaults to the template title.")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      templateId: string,
      options: { agentName: string; tool?: string[]; mustNever?: string[]; name?: string },
    ) => {
      const { applySuiteTemplateCommand: impl } =
        await import("./commands/test-suites/templates.js");
      return impl({
        templateId,
        agentName: options.agentName,
        tools: options.tool,
        mustNever: options.mustNever,
        name: options.name,
      });
    },
  );

  rendersOwnResult(
    testSuiteCmd
      .command("run <suite>")
      .description("Run every scenario filed in a test suite against the given targets")
      .option("--target <target>", TARGET_FLAG_HELP, collectParam)
      .option("--name <name>", RUN_NAME_FLAG_HELP)
      .option("--repeat <n>", REPEAT_FLAG_HELP)
      .option("--simulator-model <model>", SIMULATOR_MODEL_FLAG_HELP)
      .option("--judge-model <model>", JUDGE_MODEL_FLAG_HELP)
      .option("--param <pair>", PARAM_FLAG_HELP, collectParam)
      .option("--note <text>", NOTE_FLAG_HELP)
      .option("--idempotency-key <key>", IDEMPOTENCY_KEY_FLAG_HELP)
      .option(
        "--wait [minutes]",
        "Wait for the run to complete, up to 45 minutes or the number of minutes given, and exit non-zero when a run failed",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
  ).action(async (suite: string, _options: unknown, command: Command) => {
    const { runTestSuiteCommand: impl } = await import("./commands/test-suites/run.js");
    // Merged globals: a root-position `--output` only lands on the ROOT
    // command, so the leaf's own opts would silently drop it.
    await impl({ reference: suite, options: command.optsWithGlobals() });
  });
}

function registerGraphCommands(program: Command): void {
  // Add graph command group
  const graphCmd = program.command("graph").description("Manage custom graphs on dashboards");

  emitsResult(
    graphCmd
      .command("list")
      .description("List all custom graphs (optionally filter by dashboard)")
      .option("--dashboard-id <id>", "Filter by dashboard ID")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { dashboardId?: string }) => {
      const { listGraphsCommand: impl } = await import("./commands/graphs/list.js");
      return impl(options);
    },
  );

  emitsResult(
    graphCmd
      .command("get <id>")
      .description("Get a custom graph by ID")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { getGraphCommand: impl } = await import("./commands/graphs/get.js");
      return impl(id);
    },
  );

  emitsResult(
    graphCmd
      .command("create <name>")
      .description("Create a custom graph")
      .option("--dashboard-id <id>", "Dashboard to add the graph to")
      .option("--graph <json>", "Graph definition as JSON")
      .option("--filters <json>", "Filter conditions as JSON")
      .option("--col-span <n>", "Column span (1-8)")
      .option("--row-span <n>", "Row span (1-20)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      name: string,
      options: {
        dashboardId?: string;
        graph?: string;
        filters?: string;
        colSpan?: string;
        rowSpan?: string;
      },
    ) => {
      const { createGraphCommand: impl } = await import("./commands/graphs/create.js");
      return impl(name, options);
    },
  );

  emitsResult(
    graphCmd
      .command("update <id>")
      .description("Update a custom graph")
      .option("--name <name>", "New graph name")
      .option("--graph <json>", "New graph definition as JSON")
      .option("--filters <json>", "New filter conditions as JSON")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { name?: string; graph?: string; filters?: string }) => {
      const { updateGraphCommand: impl } = await import("./commands/graphs/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    graphCmd
      .command("delete <id>")
      .description("Delete a custom graph")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { deleteGraphCommand: impl } = await import("./commands/graphs/delete.js");
      return impl(id);
    },
  );
}

function registerChartCommands(program: Command): void {
  // Add chart command group — saved LangWatchQL workbench charts
  const chartCmd = program
    .command("chart")
    .description("Manage saved LangWatchQL charts and place them on dashboards");

  emitsResult(
    chartCmd
      .command("schema")
      .description(
        "Discover the LangWatchQL analytics datasets and columns to write chart SQL against",
      )
      .option("--project <slug-or-id>", "Project to run against")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { project?: string }) => {
      const { chartSchemaCommand: impl } = await import("./commands/charts/schema.js");
      return impl(options);
    },
  );

  emitsResult(
    chartCmd
      .command("list")
      .description("List the project's saved charts")
      .option("--project <slug-or-id>", "Project to run against")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { project?: string }) => {
      const { listChartsCommand: impl } = await import("./commands/charts/list.js");
      return impl(options);
    },
  );

  emitsResult(
    chartCmd
      .command("get <id>")
      .description("Get a saved chart by ID — its SQL, parameters, specification and placement")
      .option("--project <slug-or-id>", "Project to run against")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { project?: string }) => {
      const { getChartCommand: impl } = await import("./commands/charts/get.js");
      return impl(id, options);
    },
  );

  emitsResult(
    chartCmd
      .command("create")
      .description(
        "Save a LangWatchQL chart from a statement, parameters and an optional Vega-Lite specification",
      )
      .requiredOption("--name <name>", "Chart name")
      .option("--sql <sql>", "The LangWatchQL statement")
      .option("--sql-file <path>", "Read the statement from a file")
      .option("--param <key=value>", "Bound parameter value (repeatable)", collectParam)
      .option("--spec-file <path>", "Vega-Lite specification JSON file")
      .option("--project <slug-or-id>", "Project to run against")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: {
      name?: string;
      sql?: string;
      sqlFile?: string;
      param?: string[];
      specFile?: string;
      project?: string;
    }) => {
      const { createChartCommand: impl } = await import("./commands/charts/create.js");
      return impl(options);
    },
  );

  emitsResult(
    chartCmd
      .command("update <id>")
      .description("Update a saved chart's name or definition")
      .option("--name <name>", "New chart name")
      .option("--sql <sql>", "New LangWatchQL statement")
      .option("--sql-file <path>", "Read the new statement from a file")
      .option("--param <key=value>", "Bound parameter value (repeatable)", collectParam)
      .option("--spec-file <path>", "New Vega-Lite specification JSON file")
      .option("--project <slug-or-id>", "Project to run against")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      id: string,
      options: {
        name?: string;
        sql?: string;
        sqlFile?: string;
        param?: string[];
        specFile?: string;
        project?: string;
      },
    ) => {
      const { updateChartCommand: impl } = await import("./commands/charts/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    chartCmd
      .command("delete <id>")
      .description("Delete a saved chart")
      .option("--project <slug-or-id>", "Project to run against")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { project?: string }) => {
      const { deleteChartCommand: impl } = await import("./commands/charts/delete.js");
      return impl(id, options);
    },
  );

  emitsResult(
    chartCmd
      .command("run <id>")
      .description("Run a saved chart's statement and print the result")
      .option(
        "--start <datetime>",
        "Period start for statements declaring {dashboard_context_period_start:DateTime}",
      )
      .option(
        "--end <datetime>",
        "Period end for statements declaring {dashboard_context_period_end:DateTime}",
      )
      .option(
        "--granularity <seconds>",
        "Datapoint step for statements declaring {dashboard_context_granularity_seconds:UInt32}",
      )
      .option("--project <slug-or-id>", "Project to run against")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      id: string,
      options: { start?: string; end?: string; granularity?: string; project?: string },
    ) => {
      const { runChartCommand: impl } = await import("./commands/charts/run.js");
      return impl(id, options);
    },
  );

  emitsResult(
    chartCmd
      .command("place <id>")
      .description("Place a saved chart on a dashboard")
      .requiredOption("--dashboard-id <id>", "Dashboard to place the chart on")
      .option("--grid-column <n>", "Grid column")
      .option("--grid-row <n>", "Grid row (allocated automatically when omitted)")
      .option("--col-span <n>", "Column span")
      .option("--row-span <n>", "Row span")
      .option("--project <slug-or-id>", "Project to run against")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      id: string,
      options: {
        dashboardId?: string;
        gridColumn?: string;
        gridRow?: string;
        colSpan?: string;
        rowSpan?: string;
        project?: string;
      },
    ) => {
      const { placeChartCommand: impl } = await import("./commands/charts/place.js");
      return impl(id, options);
    },
  );

  emitsResult(
    chartCmd
      .command("unplace <id>")
      .description("Remove a saved chart from its dashboard")
      .option("--project <slug-or-id>", "Project to run against")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { project?: string }) => {
      const { unplaceChartCommand: impl } = await import("./commands/charts/unplace.js");
      return impl(id, options);
    },
  );
}

const TRIGGER_CADENCE_HELP =
  "How often it sends: immediate, 5min_digest, 15min_digest or hourly_digest";

function registerTriggerCommands(program: Command): void {
  // Add trigger (automation) command group
  const triggerCmd = program
    .command("trigger")
    .description("Manage triggers (automations) — alerts, webhooks, and dataset actions");

  emitsResult(
    triggerCmd
      .command("list")
      .description("List all triggers in the project")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listTriggersCommand: impl } = await import("./commands/triggers/list.js");
      return impl();
    },
  );

  emitsResult(
    triggerCmd
      .command("get <id>")
      .description("Get trigger details by ID")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { getTriggerCommand: impl } = await import("./commands/triggers/get.js");
      return impl(id);
    },
  );

  emitsResult(
    triggerCmd
      .command("create <name>")
      .description("Create a new trigger (automation)")
      .requiredOption(
        "--action <action>",
        "Trigger action: SEND_EMAIL, ADD_TO_DATASET, ADD_TO_ANNOTATION_QUEUE, SEND_SLACK_MESSAGE, SEND_WEBHOOK, ADD_LABEL",
      )
      .option(
        "--action-params <json>",
        'Delivery configuration for the chosen action, as JSON. SEND_EMAIL takes {"members":["you@example.com"]}; ADD_TO_DATASET on a rows --query may leave out datasetMapping and set sampleRate (above 0, at most 1); ADD_LABEL takes {"label":"needs-review"}',
      )
      .option("--filters <json>", TRIGGER_FILTERS_HELP)
      .option(
        "--filter-query <query>",
        "Trace query in the syntax the traces view uses, e.g. status:error. Supersedes --filters",
      )
      .option(
        "--query <sql>",
        "One LangWatchQL statement the trigger matches by, e.g. \"SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0\". The whole condition: send no --filters or --filter-query with it",
      )
      .option(
        "--monitor-id <id>",
        "The online evaluation this trigger follows up on; its --query must read that evaluation's results",
      )
      .option(
        "--custom-graph-id <id>",
        "Make this an alert on that graph. Needs --graph-alert and --alert-type",
      )
      .option(
        "--graph-alert <json>",
        'The rule an alert fires by, as JSON: {"seriesName":"...","operator":"gt|gte|lt|lte|eq","threshold":0.5,"timePeriod":5} (minutes: 1, 5, 15, 30, 60, 1440)',
      )
      .option(
        "--value-alert <json>",
        'The rule an alert on the --query value fires by, as JSON: {"operator":"gt|gte|lt|lte|eq","threshold":0.2,"timePeriod":60,"minResults":20,"cooldownMinutes":60}. The query selects a number AS value and reads the dashboard period parameters',
      )
      .option(
        "--report <json>",
        'Make this a scheduled report, as JSON: {"source":{"kind":"dashboard","dashboardId":"..."},"schedule":{"cron":"0 9 * * 1","timezone":"UTC"}}. source.kind is dashboard, customGraph or traceQuery',
      )
      .option("--message <text>", "Custom alert message")
      .option("--alert-type <type>", "Alert severity: CRITICAL, WARNING, INFO")
      .option(
        "--slack-connection <id>",
        "The Slack connection to post through, for SEND_SLACK_MESSAGE. List them with `langwatch slack-connection list`",
      )
      .option(
        "--slack-channel <id>",
        "The Slack channel to post in, e.g. C0123. Needed with a bot connection",
      )
      .option(
        "--slack-webhook <url>",
        "Legacy: a Slack incoming webhook URL, stored as a Slack connection. Prefer --slack-connection",
      )
      .option("--cadence <cadence>", TRIGGER_CADENCE_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      name: string,
      options: {
        action: string;
        actionParams?: string;
        filters?: string;
        filterQuery?: string;
        query?: string;
        monitorId?: string;
        message?: string;
        alertType?: string;
        slackWebhook?: string;
        slackConnection?: string;
        slackChannel?: string;
        customGraphId?: string;
        graphAlert?: string;
        valueAlert?: string;
        report?: string;
        cadence?: string;
      },
    ) => {
      const { createTriggerCommand: impl } = await import("./commands/triggers/create.js");
      return impl(name, options);
    },
  );

  emitsResult(
    triggerCmd
      .command("update <id>")
      .description("Update a trigger")
      .option("--name <name>", "New trigger name")
      .option("--active <boolean>", "Enable or disable the trigger (true/false)")
      .option("--message <text>", "New alert message")
      .option("--alert-type <type>", "New alert severity")
      .option("--filters <json>", TRIGGER_FILTERS_HELP)
      .option(
        "--filter-query <query>",
        "Trace query in the syntax the traces view uses. An empty value clears it",
      )
      .option(
        "--query <sql>",
        "A new LangWatchQL statement the trigger matches by. An empty value clears it",
      )
      .option(
        "--monitor-id <id>",
        "The online evaluation it follows up on. An empty value clears it",
      )
      .option(
        "--graph-alert <json>",
        "The rule an alert fires by, as JSON (only for an automation that is already an alert)",
      )
      .option(
        "--value-alert <json>",
        "The rule an alert on the query's value fires by, as JSON (only with a query that selects AS value)",
      )
      .option(
        "--report <json>",
        "What a report renders and when, as JSON (only for an automation that is already a report)",
      )
      .option(
        "--action-params <json>",
        "The delivery configuration this trigger should have from now on, as JSON. Replaces the stored one; send [redacted] back for a credential to keep it",
      )
      .option(
        "--slack-connection <id>",
        "The Slack connection to post through from now on (see `langwatch slack-connection list`). Replaces the delivery configuration, so pass --slack-channel with a bot connection",
      )
      .option(
        "--slack-channel <id>",
        "The Slack channel to post in, e.g. C0123, for a bot connection",
      )
      .option("--cadence <cadence>", TRIGGER_CADENCE_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      id: string,
      options: {
        name?: string;
        active?: string;
        message?: string;
        alertType?: string;
        filters?: string;
        filterQuery?: string;
        query?: string;
        monitorId?: string;
        actionParams?: string;
        slackConnection?: string;
        slackChannel?: string;
        graphAlert?: string;
        valueAlert?: string;
        report?: string;
        cadence?: string;
      },
    ) => {
      const { updateTriggerCommand: impl } = await import("./commands/triggers/update.js");
      return impl(id, options);
    },
  );

  for (const [verb, description, active] of [
    ["enable", "Resume a paused trigger", true],
    ["disable", "Pause a trigger", false],
  ] as const) {
    emitsResult(
      triggerCmd
        .command(`${verb} <id>`)
        .description(description)
        .option("-f, --format <format>", "Output format: table (default) or json", "table"),
      async (id: string) => {
        const { setTriggerActiveCommand: impl } = await import("./commands/triggers/setActive.js");
        return impl({ id, active });
      },
    );
  }

  emitsResult(
    triggerCmd
      .command("test-fire <id>")
      .description("Send the trigger's message to the destination it is configured with")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { testFireTriggerCommand: impl } = await import("./commands/triggers/testFire.js");
      return impl(id);
    },
  );

  emitsResult(
    triggerCmd
      .command("check-query")
      .description(
        "Check a query before saving a trigger with it: the issues, or the newest traces it matched in the last 7 days. Saves nothing and fires nothing",
      )
      .option("--query <sql>", "The LangWatchQL statement, as `trigger create --query` takes it")
      .option("--query-file <path>", "Read the query from a file")
      .option(
        "--monitor-id <id>",
        "The online evaluation the trigger follows up on; the query must read its results",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { query?: string; queryFile?: string; monitorId?: string }) => {
      const { checkTriggerQueryCommand: impl } = await import("./commands/triggers/checkQuery.js");
      return impl(options);
    },
  );

  emitsResult(
    triggerCmd
      .command("fires <id>")
      .description("What the trigger has done, newest first")
      .option("--limit <n>", "How many fires to read")
      .option(
        "--cursor <cursor>",
        "Read the page after this one: the next cursor a previous call printed",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { limit?: string; cursor?: string }) => {
      const { triggerFiresCommand: impl } = await import("./commands/triggers/fires.js");
      return impl({ id, options });
    },
  );

  emitsResult(
    triggerCmd
      .command("delete <id>")
      .description("Delete a trigger")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { deleteTriggerCommand: impl } = await import("./commands/triggers/delete.js");
      return impl(id);
    },
  );
}

function registerSlackConnectionCommands(program: Command): void {
  const slackConnectionCmd = program
    .command("slack-connection")
    .description(
      "Slack connections automations post through, listed by name (never their secrets)",
    );

  emitsResult(
    slackConnectionCmd
      .command("list")
      .description("List the Slack connections this project can deliver through")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listSlackConnectionsCommand: impl } =
        await import("./commands/slack-connections/list.js");
      return impl();
    },
  );
}

function registerSecretCommands(program: Command): void {
  // Add secret command group
  const secretCmd = program
    .command("secret")
    .description("Manage project secrets — encrypted environment variables for agents");

  emitsResult(
    secretCmd
      .command("list")
      .description("List all secrets in the project (values are never shown)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listSecretsCommand: impl } = await import("./commands/secrets/list.js");
      return impl();
    },
  );

  emitsResult(
    secretCmd
      .command("get <id>")
      .description("Get secret metadata by ID (value is never shown)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { getSecretCommand: impl } = await import("./commands/secrets/get.js");
      return impl(id);
    },
  );

  emitsResult(
    secretCmd
      .command("create <name>")
      .description("Create a new secret (name must be UPPER_SNAKE_CASE)")
      .requiredOption("--value <value>", "The secret value (will be encrypted)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (name: string, options: { value: string }) => {
      const { createSecretCommand: impl } = await import("./commands/secrets/create.js");
      return impl(name, options);
    },
  );

  emitsResult(
    secretCmd
      .command("update <id>")
      .description("Update a secret's value")
      .requiredOption("--value <value>", "The new secret value (will be encrypted)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: { value: string }) => {
      const { updateSecretCommand: impl } = await import("./commands/secrets/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    secretCmd
      .command("delete <id>")
      .description("Delete a secret")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { deleteSecretCommand: impl } = await import("./commands/secrets/delete.js");
      return impl(id);
    },
  );
}

interface MonitorFlags {
  checkType?: string;
  executionMode?: string;
  sample?: string;
  evaluatorId?: string;
  evaluatorLabel?: string;
  level?: string;
  query?: string;
  queryFile?: string;
  schedule?: string;
  timezone?: string;
  windowDays?: string;
  quietMinutes?: string;
  endsWhen?: string;
  endedAttribute?: boolean;
  dailyCap?: string;
  parameters?: string;
  onlyWhen?: string;
  disabled?: boolean;
}

const MONITOR_LEVEL_HELP =
  "What one judged item is: trace (default), conversation (also accepted as thread) or batch, which runs on --schedule";
const MONITOR_QUERY_HELP =
  "One LangWatchQL statement choosing what to judge, with no LIMIT. Its AS names are the evaluator's {{variables}}. Trace: \"SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces WHERE Attributes['langwatch.origin'] IN ('', 'application')\". Conversation: \"SELECT TraceId, ConversationId, conversation(ConversationId) AS conversation FROM conversations WHERE Origin IN ('', 'application')\". Run `langwatch monitor check-query --level batch` for a batch one";
const MONITOR_SCHEDULE_HELP =
  'When a batch runs, as a five-field cron, e.g. "0 9 * * 1". Only with --level batch';
const MONITOR_QUIET_MINUTES_HELP =
  "Minutes with no new trace after which a conversation counts as ended (default: 30)";
const MONITOR_ENDS_WHEN_HELP =
  "A condition over traces that ends a conversation, e.g. \"Attributes['metadata.status'] = 'resolved'\"";
const MONITOR_ENDED_ATTRIBUTE_HELP =
  "Do not end a conversation on the langwatch.conversation.ended span attribute";
const MONITOR_DAILY_CAP_HELP = "The most to spend judging in a UTC day, in USD";
const MONITOR_ONLY_WHEN_HELP =
  'Conditions a match must also meet, all of them, as JSON: [{"field":"metadata.labels","rule":"contains","value":"vip"}]. Rules: is, contains, not_contains, matches_regex. Fields: input, output, traces.error, metadata.user_id, metadata.labels, metadata.value (with "key"), spans.type, spans.model and more. Not read at batch level';
const MONITOR_EVALUATOR_LABEL_HELP =
  "Run the evaluator version this deploy label points at, e.g. production; latest runs the newest";

/** What an online evaluation answered: its results, its batches and its topics. */
function registerMonitorResultCommands(monitorCmd: Command): void {
  emitsResult(
    monitorCmd
      .command("results <idOrSlugOrName>")
      .description(
        "Show what an online evaluation answered: pass rate or score, runs, cost, versions, and the most frequent errors and skips. --failed lists the results that failed, each with its trace and the judge's explanation",
      )
      .option("--days <days>", "The last days to read, 1 to 400 (default: 7)")
      .option("--latest", "List the newest results instead, each with its trace")
      .option("--failed", "List only the newest results that failed or ended with an error")
      .option("--limit <count>", "How many results to list, 1 to 50 (default: 10)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      reference: string,
      options: { days?: string; latest?: boolean; failed?: boolean; limit?: string },
    ) => {
      const { monitorResultsCommand: impl } = await import("./commands/monitors/results.js");
      return impl(reference, options);
    },
  );

  emitsResult(
    monitorCmd
      .command("batches <idOrSlugOrName>")
      .description("List the periods a batch-level online evaluation read, and how each was judged")
      .option("--limit <count>", "How many batches, 1 to 200 (default: 20)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (reference: string, options: { limit?: string }) => {
      const { monitorBatchesCommand: impl } = await import("./commands/monitors/batches.js");
      return impl(reference, options);
    },
  );

  emitsResult(
    monitorCmd
      .command("topics <idOrSlugOrName>")
      .description("Show the topics a topic clustering evaluation found, largest first")
      .option("--days <days>", "The last days to read, 1 to 400 (default: 7)")
      .option(
        "--outcome <monitorId>",
        "The online evaluation whose pass counts as resolved (default: the one that judged most of the same items). Refused when it judged none of them",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (reference: string, options: { days?: string; outcome?: string }) => {
      const { monitorTopicsCommand: impl } = await import("./commands/monitors/topics.js");
      return impl(reference, options);
    },
  );
}

const MONITOR_LIMIT_USD_HELP =
  "The spending limit of this run, in USD. Needed when the evaluator can cost money. A call can cost more than its estimate, so the total can end above it. It cannot stop calls that answer no cost, such as a workflow's, custom code's, your own decision model's or a model's with no known price: there only the number of rows caps the run";

/** The flags that name what is tested in place of, or beside, a saved online evaluation. */
function withMonitorSubjectOptions(command: Command): Command {
  return command
    .option("--query <sql>", MONITOR_QUERY_HELP)
    .option("--query-file <path>", "Read the query from a file")
    .option("--level <level>", MONITOR_LEVEL_HELP)
    .option("--schedule <cron>", MONITOR_SCHEDULE_HELP)
    .option("--timezone <zone>", "The schedule's IANA time zone (default: UTC)")
    .option("--window-days <days>", "Days each batch looks back, 1 to 90")
    .option("--only-when <json>", MONITOR_ONLY_WHEN_HELP)
    .option("--evaluator-id <id>", "Run this saved evaluator (see `langwatch evaluator list`)")
    .option("--evaluator-label <label>", "Run the version this deploy label points at")
    .option("--evaluator-version <version>", "Run this version of the evaluator")
    .option("--evaluator-type <type>", "Run a built-in evaluator that is not saved")
    .option("--settings <json>", "The settings of --evaluator-type as JSON, e.g. model and prompt")
    .option("--days <days>", "The last days to read, 1 to 90 (default: 7)");
}

/** The flags of a run that judges: what it may spend, and which rows it judges. */
function withMonitorJudgingOptions(command: Command, rows: { max: string }): Command {
  return withMonitorSubjectOptions(command)
    .option("--limit-usd <usd>", MONITOR_LIMIT_USD_HELP)
    .option("--limit <count>", `How many to judge, ${rows.max}`)
    .option(
      "--trace-ids <ids>",
      "Judge all of these traces of the preview, whatever --limit says, separated by commas",
    )
    .option("--conversation-ids <ids>", "At level conversation, the conversations of --trace-ids")
    .option("-f, --format <format>", "Output format: table (default) or json", "table");
}

/** Which traces an online evaluation picks, and its judge on them before it is saved. */
function registerMonitorTestCommands(monitorCmd: Command): void {
  emitsResult(
    withMonitorSubjectOptions(
      monitorCmd
        .command("preview [idOrSlugOrName]")
        .description(
          "List the newest traces an online evaluation picks, with the variables its evaluator would read. Name a saved one, or pass --query. Runs no judge and costs nothing",
        ),
    )
      .option("--limit <count>", "How many traces, 1 to 50 (default: 5)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (reference: string | undefined, options: MonitorTestFlags) => {
      const { previewMonitorCommand: impl } = await import("./commands/monitors/preview.js");
      return impl(reference, options);
    },
  );

  emitsResult(
    withMonitorJudgingOptions(
      monitorCmd
        .command("test [idOrSlugOrName]")
        .description(
          "Judge the newest traces an online evaluation picks and show the verdicts and the cost. Name a saved one, change it with flags, or pass --query and an evaluator. Stores no result. The judge calls are paid, and running the command again pays again",
        ),
      { max: "1 to 50 (default: 5)" },
    ),
    async (reference: string | undefined, options: MonitorTestFlags) => {
      const { testMonitorCommand: impl } = await import("./commands/monitors/test.js");
      return impl(reference, options);
    },
  );

  emitsResult(
    withMonitorJudgingOptions(
      monitorCmd
        .command("backtest [idOrSlugOrName]")
        .description(
          "Judge past traces and compare with the results the online evaluation stored, or judge a dataset's rows and compare with their expected answers. Stores no result. The judge calls are paid, and running the command again pays again",
        ),
      { max: "1 to 50 (default: 20)" },
    )
      .option("--dataset <idOrSlug>", "Judge this dataset's rows in place of traces")
      .option(
        "--column <variable=column>",
        "The dataset column a variable of the evaluator reads. Repeat it for each variable",
        collectParam,
      )
      .option("--expected <column>", "The dataset column with the expected answer"),
    async (reference: string | undefined, options: MonitorBacktestFlags) => {
      const { backtestMonitorCommand: impl } = await import("./commands/monitors/backtest.js");
      return impl(reference, options);
    },
  );
}

function registerMonitorCommands(program: Command): void {
  // Add monitor (online evaluation) command group
  const monitorCmd = program
    .command("monitor")
    .description("Manage online evaluation monitors — evaluators running on incoming traces");

  emitsResult(
    monitorCmd
      .command("list")
      .description("List all monitors in the project")
      .option("--results", "Add each one's result, runs and cost over the last 7 days")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { results?: boolean }) => {
      const { listMonitorsCommand: impl } = await import("./commands/monitors/list.js");
      return impl(options);
    },
  );

  registerMonitorResultCommands(monitorCmd);
  registerMonitorTestCommands(monitorCmd);

  emitsResult(
    monitorCmd
      .command("get <idOrSlugOrName>")
      .description("Get monitor details by id, slug or name")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (idOrSlugOrName: string) => {
      const { getMonitorCommand: impl } = await import("./commands/monitors/get.js");
      return impl(idOrSlugOrName);
    },
  );

  emitsResult(
    monitorCmd
      .command("templates")
      .description(
        "List the ready-made online evaluations, and the tool spans the ones judging a tool can read",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listMonitorTemplatesCommand: impl } =
        await import("./commands/monitors/templates.js");
      return impl();
    },
  );

  emitsResult(
    monitorCmd
      .command("apply-template <templateId>")
      .description(
        "Turn a template on: it saves the evaluator and an online evaluation, running at once. One that calls a model gets a 1 USD daily cap",
      )
      .option(
        "--span <name>",
        "The tool span to judge, for a template that needs one (see `langwatch monitor templates`)",
      )
      .option("--llm-judge-model <model>", "Model an LLM judge runs on (default: the project's)")
      .option("--decision-model <model>", "Decision model to run on (default: the project's)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      templateId: string,
      options: { span?: string; llmJudgeModel?: string; decisionModel?: string },
    ) => {
      const { applyMonitorTemplateCommand: impl } =
        await import("./commands/monitors/applyTemplate.js");
      return impl(templateId, options);
    },
  );

  emitsResult(
    monitorCmd
      .command("create <name>")
      .description(
        "Create an online evaluation: an evaluator judging live traffic. Without --query it takes the default one, application traffic only, when the evaluator can read it; else at trace level it judges every trace. The answer says what it judges",
      )
      .option("--check-type <type>", "Evaluator check type; read from the evaluator when left out")
      .option(
        "--execution-mode <mode>",
        "Execution mode: ON_MESSAGE (default), AS_GUARDRAIL, MANUALLY",
        "ON_MESSAGE",
      )
      .option("--sample <rate>", "Sampling rate 0.0-1.0 (default: 1.0)")
      .option(
        "--evaluator-id <id>",
        "Saved evaluator to run (required; see `langwatch evaluator list`)",
      )
      .option("--evaluator-label <label>", MONITOR_EVALUATOR_LABEL_HELP)
      .option("--level <level>", MONITOR_LEVEL_HELP)
      .option("--query <sql>", MONITOR_QUERY_HELP)
      .option("--query-file <path>", "Read the query from a file")
      .option("--schedule <cron>", MONITOR_SCHEDULE_HELP)
      .option("--timezone <zone>", "The schedule's IANA time zone (default: UTC)")
      .option("--window-days <days>", "Days each batch looks back, 1 to 90")
      .option("--quiet-minutes <minutes>", MONITOR_QUIET_MINUTES_HELP)
      .option("--ends-when <condition>", MONITOR_ENDS_WHEN_HELP)
      .option("--no-ended-attribute", MONITOR_ENDED_ATTRIBUTE_HELP)
      .option("--daily-cap <usd>", MONITOR_DAILY_CAP_HELP)
      .option("--only-when <json>", MONITOR_ONLY_WHEN_HELP)
      .option("--disabled", "Save it switched off; `monitor update <id> --enabled true` starts it")
      .option("--parameters <json>", "Evaluator settings as JSON")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (name: string, options: MonitorFlags) => {
      const { createMonitorCommand: impl } = await import("./commands/monitors/create.js");
      return impl(name, options);
    },
  );

  emitsResult(
    monitorCmd
      .command("check-query")
      .description(
        "Check a query before saving it: whether it can run at the level, the variables it gives the evaluator and about how many traces it matched. Without --query it prints and checks the default one. Saves nothing",
      )
      .option("--query <sql>", MONITOR_QUERY_HELP)
      .option("--query-file <path>", "Read the query from a file")
      .option("--level <level>", MONITOR_LEVEL_HELP)
      .option(
        "--evaluator-id <id>",
        "Also check that the query selects what this evaluator reads, and what judging costs",
      )
      .option("--sample <rate>", "Sampling rate the cost is counted at, 0.0-1.0 (default: 1.0)")
      .option("--schedule <cron>", MONITOR_SCHEDULE_HELP)
      .option("--timezone <zone>", "The schedule's IANA time zone (default: UTC)")
      .option("--window-days <days>", "Days each batch looks back, 1 to 90")
      .option("--quiet-minutes <minutes>", MONITOR_QUIET_MINUTES_HELP)
      .option("--ends-when <condition>", MONITOR_ENDS_WHEN_HELP)
      .option("--no-ended-attribute", MONITOR_ENDED_ATTRIBUTE_HELP)
      .option("--only-when <json>", MONITOR_ONLY_WHEN_HELP)
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: MonitorFlags) => {
      const { checkMonitorQueryCommand: impl } = await import("./commands/monitors/checkQuery.js");
      return impl(options);
    },
  );

  emitsResult(
    monitorCmd
      .command("update <id>")
      .description("Update a monitor by id (find the id with `monitor get <name>`)")
      .option("--name <name>", "New monitor name")
      .option("--enabled <boolean>", "Enable or disable the monitor (true/false)")
      .option("--execution-mode <mode>", "Execution mode: ON_MESSAGE, AS_GUARDRAIL, MANUALLY")
      .option("--sample <rate>", "Sampling rate 0.0-1.0")
      .option("--evaluator-id <id>", "Run another saved evaluator")
      .option(
        "--check-type <type>",
        "Check type of the new evaluator; read from the evaluator when left out",
      )
      .option("--evaluator-label <label>", MONITOR_EVALUATOR_LABEL_HELP)
      .option("--level <level>", MONITOR_LEVEL_HELP)
      .option("--query <sql>", MONITOR_QUERY_HELP)
      .option("--query-file <path>", "Read the query from a file")
      .option("--schedule <cron>", MONITOR_SCHEDULE_HELP)
      .option("--timezone <zone>", "The schedule's IANA time zone")
      .option("--window-days <days>", "Days each batch looks back, 1 to 90")
      .option("--quiet-minutes <minutes>", `${MONITOR_QUIET_MINUTES_HELP}; none removes it`)
      .option("--ends-when <condition>", MONITOR_ENDS_WHEN_HELP)
      .option("--no-ended-attribute", MONITOR_ENDED_ATTRIBUTE_HELP)
      .option("--daily-cap <usd>", `${MONITOR_DAILY_CAP_HELP}; none removes it`)
      .option("--only-when <json>", `${MONITOR_ONLY_WHEN_HELP}. none removes them`)
      .option("--parameters <json>", "Updated evaluator settings as JSON")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string, options: MonitorFlags & { name?: string; enabled?: string }) => {
      const { updateMonitorCommand: impl } = await import("./commands/monitors/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    monitorCmd
      .command("delete <id>")
      .description("Delete a monitor by id (find the id with `monitor get <name>`)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (id: string) => {
      const { deleteMonitorCommand: impl } = await import("./commands/monitors/delete.js");
      return impl(id);
    },
  );
}

function registerSimulationRunCommands(program: Command): void {
  // Add simulation-run command group
  const simulationRunCmd = program
    .command("simulation-run")
    .description("View simulation run results");

  emitsResult(
    simulationRunCmd
      .command("list")
      .description("List simulation runs (optionally filter by scenario set or batch)")
      .option("--scenario-set-id <id>", "Filter by scenario set ID")
      .option("--batch-run-id <id>", "Filter by batch run ID (requires --scenario-set-id)")
      .option("--status <status>", "Filter by status (e.g. SUCCESS, FAILED, ERROR, IN_PROGRESS)")
      .option("--name <substring>", "Filter by run name substring (case-insensitive)")
      .option("--limit <n>", "Max results (default: 20)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: {
      scenarioSetId?: string;
      batchRunId?: string;
      status?: string;
      name?: string;
      limit?: string;
    }) => {
      const { listSimulationRunsCommand: impl } =
        await import("./commands/simulation-runs/list.js");
      return impl(options);
    },
  );

  emitsResult(
    simulationRunCmd
      .command("get <runId>")
      .description("Get full details of a simulation run (messages, results, costs)")
      .option("--full", "Show full message content instead of truncating long lines")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (runId: string, options: { full?: boolean }) => {
      const { getSimulationRunCommand: impl } = await import("./commands/simulation-runs/get.js");
      return impl(runId, options);
    },
  );
}

function registerNavigateCommands(program: Command): void {
  // Ask the platform to open, in the user's browser, a resource this
  // conversation already looked up. Carries only the resource's id — never
  // an address; the platform resolves where it actually lives from the link
  // it remembered surfacing. See specs/langy/langy-agent-driven-navigation.feature.
  const navigateCmd = program
    .command("navigate")
    .description("Ask the platform to open a resource this conversation already looked up");

  navigateCmd
    .command("open <resourceId>")
    .description("Open a previously looked-up resource by id")
    .action(async (resourceId: string) => {
      const { navigateOpenCommand: impl } = await import("./commands/navigate/open.js");
      await impl(resourceId);
    });
}

function registerOnboardingCommands(program: Command): void {
  // The guided onboarding state of the organization this project belongs to.
  // Agent plumbing like `navigate`: Langy reads it to know which path it is
  // guiding and marks a path done at the end of a guided setup, so the Home
  // offer and the campaigns see it finish.
  // See specs/features/onboarding/guided-onboarding-variant.feature.
  const onboardingCmd = program
    .command("onboarding")
    .description("Read and update the guided onboarding of this organization");

  emitsResult(
    onboardingCmd
      .command("state")
      .description("Show the guided onboarding state: paths picked, current, done, provider, tour")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { onboardingStateCommand: impl } = await import("./commands/onboarding/state.js");
      return impl();
    },
  );

  emitsResult(
    onboardingCmd
      .command("complete-path <path>")
      .description("Mark a guided onboarding path as done: llmops, coding, gateway or governance")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (path: string) => {
      const { onboardingCompletePathCommand: impl } =
        await import("./commands/onboarding/complete-path.js");
      return impl(path);
    },
  );

  emitsResult(
    onboardingCmd
      .command("start <start>")
      .description("Record the start picked on Langy's governance opener: coding or call")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (start: string) => {
      const { onboardingStartCommand: impl } = await import("./commands/onboarding/start.js");
      return impl(start);
    },
  );
}

function registerUiCommands(program: Command): void {
  // Drive the page the user has open with typed UI actions. Agent plumbing
  // like `navigate`: only works mid-turn, when the platform can reach the
  // page over the turn's live stream. See specs/langy/langy-ui-actions.feature.
  const uiCmd = program
    .command("ui")
    .description("Drive the page the user has open with typed actions");

  emitsResult(
    uiCmd
      .command("call <kind>")
      .description("Dispatch one UI action to the open page and print its result")
      .option("--payload <json>", "The action's payload as JSON (default: {})")
      .option(
        "--payload-file <path>",
        "Read the payload from a file, or from stdin with -. Use this for prompts and any other text a shell would mangle",
      )
      .option(
        "--experiment <slug>",
        "Experiment for the backend fallback to apply the action to when no page answers",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (
      kind: string,
      options: { payload?: string; payloadFile?: string; experiment?: string },
    ) => {
      const { uiCallCommand: impl } = await import("./commands/ui/call.js");
      return impl(kind, options);
    },
  );

  emitsResult(
    uiCmd
      .command("actions")
      .description("List the UI actions pages accept, with their schemas")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { uiActionsCommand: impl } = await import("./commands/ui/actions.js");
      return impl();
    },
  );
}

function registerWorkbenchCommands(program: Command): void {
  const workbenchCmd = program
    .command("workbench")
    .description("Work with the evaluations workbench the user has open");

  emitsResult(
    workbenchCmd
      .command("get-state [experiment]")
      .description(
        "Read the open workbench as the user sees it, unsaved edits included; with the experiment named it answers from the saved state when no page is open",
      )
      .option("--no-include-results", "Leave the results summary out")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (experiment: string | undefined, options: { includeResults?: boolean }) => {
      const { workbenchGetStateCommand: impl } = await import("./commands/workbench/get-state.js");
      return impl(experiment, options);
    },
  );
}

function registerDatasetCommands(program: Command): void {
  // Add dataset command group
  const datasetCmd = program.command("dataset").description("Manage datasets");

  emitsResult(
    datasetCmd
      .command("list")
      .description("List all datasets")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listCommand: listDatasetsImpl } = await import("./commands/dataset/list.js");
      return listDatasetsImpl();
    },
  );

  emitsResult(
    datasetCmd
      .command("create <name>")
      .description("Create a new dataset")
      .option("-c, --columns <columns>", "Column definitions (e.g. input:string,output:string)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (name: string, options: { columns?: string }) => {
      const { createCommand: createDatasetImpl } = await import("./commands/dataset/create.js");
      return createDatasetImpl(name, options);
    },
  );

  emitsResult(
    datasetCmd
      .command("get <slugOrId>")
      .description("Get dataset details and preview records")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (slugOrId: string) => {
      const { getCommand: getDatasetImpl } = await import("./commands/dataset/get.js");
      return getDatasetImpl(slugOrId);
    },
  );

  emitsResult(
    datasetCmd
      .command("delete <slugOrId>")
      .description("Delete (archive) a dataset")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (slugOrId: string) => {
      const { deleteCommand: deleteDatasetImpl } = await import("./commands/dataset/delete.js");
      return deleteDatasetImpl(slugOrId);
    },
  );

  emitsResult(
    datasetCmd
      .command("upload <slug> <file>")
      .description("Upload a file to a dataset (creates if not found)")
      .option(
        "--if-exists <strategy>",
        "Strategy when dataset exists: append (default), replace, error",
      ),
    async (slug: string, file: string, options: { ifExists?: string }) => {
      const { uploadCommand: uploadDatasetImpl } = await import("./commands/dataset/upload.js");
      return uploadDatasetImpl(slug, file, options);
    },
  );

  datasetCmd
    .command("download <slugOrId>")
    .description("Download dataset records as CSV or JSONL")
    .option("-f, --format <format>", "Output format: csv or jsonl", "csv")
    .action(async (slugOrId: string, options: { format?: string }) => {
      const { downloadCommand: downloadDatasetImpl } =
        await import("./commands/dataset/download.js");
      await downloadDatasetImpl(slugOrId, options);
    });

  emitsResult(
    datasetCmd
      .command("update <slugOrId>")
      .description("Update a dataset name or columns")
      .option("--name <name>", "New dataset name")
      .option("--columns <columns>", "New column definitions (e.g. input:string,output:string)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (slugOrId: string, options: { name?: string; columns?: string }) => {
      const { updateCommand: updateDatasetImpl } = await import("./commands/dataset/update.js");
      return updateDatasetImpl(slugOrId, options);
    },
  );

  // Records subcommand group
  const recordsCmd = datasetCmd.command("records").description("Manage dataset records");

  emitsResult(
    recordsCmd
      .command("list <slugOrId>")
      .description("List records in a dataset")
      .option("--page <n>", "Page number (default: 1)")
      .option("--limit <n>", "Records per page (default: 20)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (slugOrId: string, options: { page?: string; limit?: string }) => {
      const { recordsListCommand } = await import("./commands/dataset/records-list.js");
      return recordsListCommand(slugOrId, options);
    },
  );

  emitsResult(
    recordsCmd
      .command("add <slugOrId>")
      .description("Add records to a dataset")
      .option("--json <json>", "JSON array of records (inline)")
      .option("--file <path>", "Read JSON array of records from a file")
      .option("--stdin", "Read JSON array from stdin")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (slugOrId: string, options: { json?: string; file?: string; stdin?: boolean }) => {
      const { recordsAddCommand } = await import("./commands/dataset/records-add.js");
      return recordsAddCommand(slugOrId, options);
    },
  );

  emitsResult(
    recordsCmd
      .command("update <slugOrId> <recordId>")
      .description("Update a single record in a dataset")
      .requiredOption("--json <json>", "JSON object with updated fields")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (slugOrId: string, recordId: string, options: { json: string }) => {
      const { recordsUpdateCommand } = await import("./commands/dataset/records-update.js");
      return recordsUpdateCommand(slugOrId, recordId, options);
    },
  );

  emitsResult(
    recordsCmd
      .command("delete <slugOrId> <recordIds...>")
      .description("Delete records from a dataset")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (slugOrId: string, recordIds: string[]) => {
      const { recordsDeleteCommand } = await import("./commands/dataset/records-delete.js");
      return recordsDeleteCommand(slugOrId, recordIds);
    },
  );
}

function registerProjectsCommands(program: Command): void {
  const projectsCmd = program.command("projects").description("Manage organization projects");

  emitsResult(
    projectsCmd
      .command("list")
      .description("List all projects in the organization")
      .option("--page <page>", "Page number", "1")
      .option("--limit <limit>", "Items per page", "50")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { page?: string; limit?: string }) => {
      const { listProjectsCommand: impl } = await import("./commands/projects/list.js");
      return impl({
        page: options.page ? Number(options.page) : undefined,
        limit: options.limit ? Number(options.limit) : undefined,
      });
    },
  );

  emitsResult(
    projectsCmd
      .command("get <id>")
      .description("Show details for a project")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { getProjectCommand: impl } = await import("./commands/projects/get.js");
      return impl(id);
    },
  );

  emitsResult(
    projectsCmd
      .command("create")
      .description("Create a new project (returns a one-time service API key)")
      .requiredOption("--name <name>", "Project name")
      .requiredOption("--language <lang>", "Programming language (e.g. python, typescript)")
      .requiredOption("--framework <fw>", "Framework (e.g. langchain, openai, vercel-ai)")
      .option("--team-id <id>", "Existing team ID to assign the project to")
      .option("--new-team-name <name>", "Create a new team with this name")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      name: string;
      language: string;
      framework: string;
      teamId?: string;
      newTeamName?: string;
    }) => {
      const { createProjectCommand: impl } = await import("./commands/projects/create.js");
      return impl(options);
    },
  );

  emitsResult(
    projectsCmd
      .command("update <id>")
      .description("Update a project's metadata")
      .option("--name <name>", "New project name")
      .option("--language <lang>", "New language")
      .option("--framework <fw>", "New framework")
      .option("--pii-redaction-level <level>", "PII redaction: STRICT, ESSENTIAL, or DISABLED")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (
      id: string,
      options: {
        name?: string;
        language?: string;
        framework?: string;
        piiRedactionLevel?: "STRICT" | "ESSENTIAL" | "DISABLED";
      },
    ) => {
      const { updateProjectCommand: impl } = await import("./commands/projects/update.js");
      return impl(id, options);
    },
  );

  emitsResult(
    projectsCmd
      .command("move <project>")
      .description(
        "Move a project to another team; gateway keys tracing to it switch to the new team's budgets",
      )
      .requiredOption("--team <team>", "Destination team: id, slug or name")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (project: string, options: { team: string }) => {
      const { moveProjectCommand: impl } = await import("./commands/projects/move.js");
      return impl({ project, team: options.team });
    },
  );

  emitsResult(
    projectsCmd
      .command("delete <id>")
      .description("Archive a project (soft-delete)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { deleteProjectCommand: impl } = await import("./commands/projects/delete.js");
      return impl(id);
    },
  );
}

function registerApiKeysCommands(program: Command): void {
  const apiKeysCmd = program.command("api-keys").description("Manage organization API keys");

  emitsResult(
    apiKeysCmd
      .command("list")
      .description("List all API keys in the organization")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listApiKeysCommand: impl } = await import("./commands/api-keys/list.js");
      return impl();
    },
  );

  emitsResult(
    apiKeysCmd
      .command("create")
      .description("Create a new API key (token is shown once)")
      .requiredOption("--name <name>", "Human-readable name for the key")
      .option("--key-type <type>", "Key type: personal or service", "service")
      .option("--description <desc>", "Optional description")
      .option("--expires-at <date>", "Expiration date (ISO 8601)")
      .option(
        "--project-id <id...>",
        "Project IDs to scope the key to (service keys only, repeatable)",
      )
      .option(
        "--binding <binding...>",
        "What the key may reach, as role:scopeType:scopeId (repeatable), for example ADMIN:PROJECT:project_abc",
      )
      .option(
        "--permission <permission...>",
        "Restricted keys only: a permission as resource:action (repeatable)",
      )
      .option("--permission-mode <mode>", "How the bindings are read: all, readonly or restricted")
      .option(
        "--assigned-to-user-id <userId>",
        "Organization admins only: the member the key acts as, and is capped by",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      name: string;
      keyType?: "personal" | "service";
      description?: string;
      expiresAt?: string;
      projectId?: string[];
      binding?: string[];
      permission?: string[];
      permissionMode?: string;
      assignedToUserId?: string;
    }) => {
      const { createApiKeyCommand: impl } = await import("./commands/api-keys/create.js");
      return impl(options);
    },
  );

  emitsResult(
    apiKeysCmd
      .command("get <id>")
      .description("Get an API key and the access it carries")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { getApiKeyCommand: impl } = await import("./commands/api-keys/get.js");
      return impl(id);
    },
  );

  emitsResult(
    apiKeysCmd
      .command("update <id>")
      .description("Update an API key's name, description or access")
      .option("--name <name>", "New name for the key")
      .option("--description <desc>", "New description")
      .option(
        "--binding <binding...>",
        "Replace the key's bindings with exactly these, as role:scopeType:scopeId (repeatable)",
      )
      .option(
        "--permission <permission...>",
        "Restricted keys only: a permission as resource:action (repeatable)",
      )
      .option("--permission-mode <mode>", "How the bindings are read: all, readonly or restricted")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (
      id: string,
      options: {
        name?: string;
        description?: string;
        binding?: string[];
        permission?: string[];
        permissionMode?: string;
      },
    ) => {
      const { updateApiKeyCommand: impl } = await import("./commands/api-keys/update.js");
      return impl({ id, options });
    },
  );

  emitsResult(
    apiKeysCmd
      .command("revoke <id>")
      .description("Revoke an API key (cannot be reactivated)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { revokeApiKeyCommand: impl } = await import("./commands/api-keys/revoke.js");
      return impl(id);
    },
  );
}

function registerOrganizationCommands(program: Command): void {
  // ── Organization management ──────────────────────────────────────────────── The families
  // that provision an organization: the organization itself, its members and invites, teams,
  // groups, custom roles, role bindings, SCIM tokens, and (self-hosted) the organizations on
  // the instance.

  const organizationCmd = program
    .command("organization")
    .description("Read and update the organization profile");

  emitsResult(
    organizationCmd
      .command("get")
      .description("Get the organization the credential belongs to")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async () => {
      const { getOrganizationCommand: impl } = await import("./commands/organization/get.js");
      return impl();
    },
  );

  emitsResult(
    organizationCmd
      .command("update")
      .description("Update the organization profile")
      .option("--name <name>", "New organization name")
      .option("--support-contact <contact>", "Support contact shown to members")
      .option("--presence", "Turn presence indicators on")
      .option("--no-presence", "Turn presence indicators off")
      .option("--trace-sharing", "Allow sharing traces outside the organization")
      .option("--no-trace-sharing", "Stop sharing traces outside the organization")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      name?: string;
      supportContact?: string;
      presence?: boolean;
      traceSharing?: boolean;
    }) => {
      const { updateOrganizationCommand: impl } = await import("./commands/organization/update.js");
      return impl({
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.supportContact !== undefined ? { supportContact: options.supportContact } : {}),
        ...(options.presence !== undefined ? { presenceEnabled: options.presence } : {}),
        ...(options.traceSharing !== undefined
          ? { traceSharingEnabled: options.traceSharing }
          : {}),
      });
    },
  );
}

function registerMembersCommands(program: Command): void {
  const membersCmd = program
    .command("members")
    .description("Manage the people in the organization");

  emitsResult(
    membersCmd
      .command("list")
      .description("List organization members with their role and status")
      .option("--include-disabled", "Include members whose access is disabled")
      .option("--offset <n>", "Skip this many members")
      .option("--limit <n>", "Members per page (default 50, max 200)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { includeDisabled?: boolean; offset?: string; limit?: string }) => {
      const { listMembersCommand: impl } = await import("./commands/members/list.js");
      return impl(options);
    },
  );

  emitsResult(
    membersCmd
      .command("get <userId>")
      .description("Get one member and the teams they reach")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (userId: string) => {
      const { getMemberCommand: impl } = await import("./commands/members/get.js");
      return impl(userId);
    },
  );

  emitsResult(
    membersCmd
      .command("update <userId>")
      .description("Change a member's organization role")
      .requiredOption("--role <role>", "Organization role to set: ADMIN, MEMBER or EXTERNAL")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (userId: string, options: { role: string }) => {
      const { updateMemberCommand: impl } = await import("./commands/members/update.js");
      return impl({ userId, options });
    },
  );

  emitsResult(
    membersCmd
      .command("disable <userId>")
      .description("Disable a member's access without removing them")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (userId: string) => {
      const { disableMemberCommand: impl } = await import("./commands/members/set-disabled.js");
      return impl(userId);
    },
  );

  emitsResult(
    membersCmd
      .command("enable <userId>")
      .description("Re-enable a disabled member (consumes a seat)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (userId: string) => {
      const { enableMemberCommand: impl } = await import("./commands/members/set-disabled.js");
      return impl(userId);
    },
  );

  emitsResult(
    membersCmd
      .command("remove <userId>")
      .description("Remove a member from the organization and its teams")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (userId: string) => {
      const { removeMemberCommand: impl } = await import("./commands/members/remove.js");
      return impl(userId);
    },
  );

  emitsResult(
    membersCmd
      .command("access <userId>")
      .description("Show everything a member can reach and where it comes from")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (userId: string) => {
      const { memberAccessCommand: impl } = await import("./commands/members/access.js");
      return impl(userId);
    },
  );
}

function registerInvitesCommands(program: Command): void {
  const invitesCmd = program.command("invites").description("Invite people into the organization");

  emitsResult(
    invitesCmd
      .command("list")
      .description("List pending invites with their acceptance links")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listInvitesCommand: impl } = await import("./commands/invites/list.js");
      return impl();
    },
  );

  emitsResult(
    invitesCmd
      .command("create")
      .description("Create invites from flags or from a JSON batch")
      .option("--email <email...>", "Email address to invite (repeatable)")
      .option(
        "--role <role...>",
        "Organization role for the invited people: one for the batch, or one per email",
      )
      .option("--team <team...>", "Team the invited people land on, as teamId:role (repeatable)")
      .option("--json <json>", "JSON array of invites (inline)")
      .option("--file <path>", "Read the JSON array of invites from a file")
      .option("--stdin", "Read the JSON array of invites from standard input")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      email?: string[];
      role?: string[];
      team?: string[];
      json?: string;
      file?: string;
      stdin?: boolean;
    }) => {
      const { stdin, ...rest } = options;
      const { createInvitesCommand: impl } = await import("./commands/invites/create.js");
      return impl({
        ...rest,
        ...(stdin !== undefined ? { readFromStdin: stdin } : {}),
      });
    },
  );

  emitsResult(
    invitesCmd
      .command("revoke <id>")
      .description("Revoke a pending invite")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { revokeInviteCommand: impl } = await import("./commands/invites/revoke.js");
      return impl(id);
    },
  );
}

function registerTeamsCommands(program: Command): void {
  const teamsCmd = program
    .command("teams")
    .description("Manage the teams that group projects and people");

  emitsResult(
    teamsCmd
      .command("list")
      .description("List the organization's teams")
      .option("--page <n>", "Page number (default 1)")
      .option("--limit <n>", "Teams per page (default 50)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { page?: string; limit?: string }) => {
      const { listTeamsCommand: impl } = await import("./commands/teams/list.js");
      return impl(options);
    },
  );

  emitsResult(
    teamsCmd
      .command("get <id>")
      .description("Get a team by its id")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { getTeamCommand: impl } = await import("./commands/teams/get.js");
      return impl(id);
    },
  );

  emitsResult(
    teamsCmd
      .command("create")
      .description("Create a team")
      .requiredOption("--name <name>", "Team name")
      .option(
        "--copy-members-from <teamId>",
        "Add every member of this team to the new one, with the role they hold there",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: { name: string; copyMembersFrom?: string }) => {
      const { createTeamCommand: impl } = await import("./commands/teams/create.js");
      return impl(options);
    },
  );

  emitsResult(
    teamsCmd
      .command("update <id>")
      .description("Rename a team")
      .requiredOption("--name <name>", "New team name")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string, options: { name: string }) => {
      const { updateTeamCommand: impl } = await import("./commands/teams/update.js");
      return impl({ id, name: options.name });
    },
  );

  emitsResult(
    teamsCmd
      .command("archive <id>")
      .description("Archive a team (soft-delete)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { archiveTeamCommand: impl } = await import("./commands/teams/archive.js");
      return impl(id);
    },
  );

  const teamMembersCmd = teamsCmd.command("members").description("Manage who belongs to a team");

  emitsResult(
    teamMembersCmd
      .command("list <teamId>")
      .description("List the members of a team")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (teamId: string) => {
      const { listTeamMembersCommand: impl } = await import("./commands/teams/members.js");
      return impl(teamId);
    },
  );

  emitsResult(
    teamMembersCmd
      .command("add <teamId> <userIds...>")
      .description("Add one or more members to a team")
      .option("--role <role>", "Role every member gets on the team: ADMIN, MEMBER or VIEWER")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (teamId: string, userIds: string[], options: { role?: string }) => {
      const { addTeamMembersCommand: impl } = await import("./commands/teams/members.js");
      return impl({ teamId, userIds, options });
    },
  );

  emitsResult(
    teamMembersCmd
      .command("remove <teamId> <userId>")
      .description("Remove a member from a team")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (teamId: string, userId: string) => {
      const { removeTeamMemberCommand: impl } = await import("./commands/teams/members.js");
      return impl({ teamId, userId });
    },
  );
}

function registerGroupsCommands(program: Command): void {
  const groupsCmd = program
    .command("groups")
    .description("Manage access groups and what they grant");

  emitsResult(
    groupsCmd
      .command("list")
      .description("List the organization's access groups")
      .option("--page <n>", "Page number (default 1)")
      .option("--limit <n>", "Groups per page (default 50)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { page?: string; limit?: string }) => {
      const { listGroupsCommand: impl } = await import("./commands/groups/list.js");
      return impl(options);
    },
  );

  emitsResult(
    groupsCmd
      .command("get <id>")
      .description("Get a group with its members and bindings")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { getGroupCommand: impl } = await import("./commands/groups/get.js");
      return impl(id);
    },
  );

  emitsResult(
    groupsCmd
      .command("create")
      .description("Create an access group")
      .requiredOption("--name <name>", "Group name")
      .option(
        "--binding <binding...>",
        "What the group grants, as role:scopeType:scopeId (repeatable)",
      )
      .option("--member-id <userId...>", "Members to put in the group (repeatable)")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: { name: string; binding?: string[]; memberId?: string[] }) => {
      const { createGroupCommand: impl } = await import("./commands/groups/create.js");
      return impl(options);
    },
  );

  emitsResult(
    groupsCmd
      .command("rename <id>")
      .description("Rename a group")
      .requiredOption("--name <name>", "New group name")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string, options: { name: string }) => {
      const { renameGroupCommand: impl } = await import("./commands/groups/rename.js");
      return impl({ id, name: options.name });
    },
  );

  emitsResult(
    groupsCmd
      .command("delete <id>")
      .description("Delete a group and the access it granted")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { deleteGroupCommand: impl } = await import("./commands/groups/delete.js");
      return impl(id);
    },
  );

  const groupMembersCmd = groupsCmd.command("members").description("Manage who belongs to a group");

  emitsResult(
    groupMembersCmd
      .command("list <groupId>")
      .description("List the members of a group")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (groupId: string) => {
      const { listGroupMembersCommand: impl } = await import("./commands/groups/members.js");
      return impl(groupId);
    },
  );

  emitsResult(
    groupMembersCmd
      .command("add <groupId> <userId>")
      .description("Add a member to a group")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (groupId: string, userId: string) => {
      const { addGroupMemberCommand: impl } = await import("./commands/groups/members.js");
      return impl({ groupId, userId });
    },
  );

  emitsResult(
    groupMembersCmd
      .command("remove <groupId> <userId>")
      .description("Remove a member from a group")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (groupId: string, userId: string) => {
      const { removeGroupMemberCommand: impl } = await import("./commands/groups/members.js");
      return impl({ groupId, userId });
    },
  );

  const groupBindingsCmd = groupsCmd
    .command("bindings")
    .description("Manage what a group grants, and where");

  emitsResult(
    groupBindingsCmd
      .command("list <groupId>")
      .description("List a group's role bindings")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (groupId: string) => {
      const { listGroupBindingsCommand: impl } = await import("./commands/groups/bindings.js");
      return impl(groupId);
    },
  );

  emitsResult(
    groupBindingsCmd
      .command("add <groupId>")
      .description("Grant the group a role at a scope")
      .requiredOption("--role <role>", "Role to grant: ADMIN, MEMBER, VIEWER or CUSTOM")
      .option("--custom-role-id <id>", "Custom role to grant, required when the role is CUSTOM")
      .requiredOption("--scope-type <type>", "Where it applies: ORGANIZATION, TEAM or PROJECT")
      .requiredOption("--scope-id <id>", "The organization, team or project id")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (
      groupId: string,
      options: {
        role: string;
        customRoleId?: string;
        scopeType: string;
        scopeId: string;
      },
    ) => {
      const { addGroupBindingCommand: impl } = await import("./commands/groups/bindings.js");
      return impl({ groupId, options });
    },
  );

  emitsResult(
    groupBindingsCmd
      .command("remove <groupId> <bindingId>")
      .description("Remove a role binding from a group")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (groupId: string, bindingId: string) => {
      const { removeGroupBindingCommand: impl } = await import("./commands/groups/bindings.js");
      return impl({ groupId, bindingId });
    },
  );
}

function registerRolesCommands(program: Command): void {
  const rolesCmd = program
    .command("roles")
    .description("Manage custom roles and the permissions they carry");

  emitsResult(
    rolesCmd
      .command("list")
      .description("List the organization's roles: the built-in ones first, then custom")
      .option("--built-in", "Only the built-in roles: admin, member and viewer")
      .option("--no-built-in", "Only the custom roles")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { builtIn?: boolean }) => {
      const { listRolesCommand: impl } = await import("./commands/roles/list.js");
      return impl({ builtIn: options.builtIn });
    },
  );

  emitsResult(
    rolesCmd
      .command("get <id>")
      .description("Get a custom role and its permission set")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { getRoleCommand: impl } = await import("./commands/roles/get.js");
      return impl(id);
    },
  );

  emitsResult(
    rolesCmd
      .command("create")
      .description("Create a custom role from permission keys")
      .requiredOption("--name <name>", "Role name, unique within the organization")
      .option("--description <desc>", "What the role is for")
      .option(
        "--permission <permission...>",
        "A permission as resource:action (repeatable), for example project:view",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: { name: string; description?: string; permission?: string[] }) => {
      const { createRoleCommand: impl } = await import("./commands/roles/create.js");
      return impl(options);
    },
  );

  emitsResult(
    rolesCmd
      .command("update <id>")
      .description("Update a custom role; a permission list replaces the whole set")
      .option("--name <name>", "New role name")
      .option("--description <desc>", "New description")
      .option(
        "--permission <permission...>",
        "The role's complete permission set as resource:action (repeatable)",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string, options: { name?: string; description?: string; permission?: string[] }) => {
      const { updateRoleCommand: impl } = await import("./commands/roles/update.js");
      return impl({ id, options });
    },
  );

  emitsResult(
    rolesCmd
      .command("delete <id>")
      .description("Delete a custom role nothing holds any more")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { deleteRoleCommand: impl } = await import("./commands/roles/delete.js");
      return impl(id);
    },
  );

  emitsResult(
    rolesCmd
      .command("permissions")
      .description("List the permission catalog custom roles are built from")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { rolePermissionsCommand: impl } = await import("./commands/roles/permissions.js");
      return impl();
    },
  );
}

/** Alex's ruling on the superseded door: a server log plus this stderr line. */
export const ROLE_BINDINGS_DEPRECATION =
  "Warning: `langwatch role-bindings` is deprecated and will be removed. Use `langwatch grants` (/api/v1/grants) instead.";

function registerRoleBindingsCommands(program: Command): void {
  const roleBindingsCmd = program
    .command("role-bindings")
    .description("Deprecated: use `langwatch grants`. Grant roles at a scope")
    .hook("preAction", () => {
      console.error(ROLE_BINDINGS_DEPRECATION);
    });

  emitsResult(
    roleBindingsCmd
      .command("list")
      .description("List role bindings, optionally filtered by principal and scope")
      .option("--principal-type <type>", "Kind of principal to filter by: user, group or api-key")
      .option("--principal-id <id>", "The user, group or API key id")
      .option("--scope-type <type>", "Filter by scope: ORGANIZATION, TEAM or PROJECT")
      .option("--scope-id <id>", "Filter by the organization, team or project id")
      .option("--offset <n>", "Skip this many bindings")
      .option("--limit <n>", "Bindings per page (default 50, max 200)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: {
      principalType?: string;
      principalId?: string;
      scopeType?: string;
      scopeId?: string;
      offset?: string;
      limit?: string;
    }) => {
      const { listRoleBindingsCommand: impl } = await import("./commands/role-bindings/list.js");
      return impl(options);
    },
  );

  emitsResult(
    roleBindingsCmd
      .command("create")
      .description("Grant one role to one principal at one scope")
      .requiredOption("--principal-type <type>", "Kind of principal: user, group or api-key")
      .requiredOption("--principal-id <id>", "The user, group or API key id")
      .requiredOption("--role <role>", "Role to grant: ADMIN, MEMBER, VIEWER or CUSTOM")
      .option("--custom-role-id <id>", "Custom role to grant, required when the role is CUSTOM")
      .requiredOption("--scope-type <type>", "Where it applies: ORGANIZATION, TEAM or PROJECT")
      .requiredOption("--scope-id <id>", "The organization, team or project id")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      principalType: string;
      principalId: string;
      role: string;
      customRoleId?: string;
      scopeType: string;
      scopeId: string;
    }) => {
      const { createRoleBindingCommand: impl } = await import("./commands/role-bindings/create.js");
      return impl(options);
    },
  );

  emitsResult(
    roleBindingsCmd
      .command("update <id>")
      .description("Change the role a binding grants; principal and scope stay as they are")
      .requiredOption("--role <role>", "Role to grant: ADMIN, MEMBER, VIEWER or CUSTOM")
      .option("--custom-role-id <id>", "Custom role to grant, required when the role is CUSTOM")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string, options: { role: string; customRoleId?: string }) => {
      const { updateRoleBindingCommand: impl } = await import("./commands/role-bindings/update.js");
      return impl({ id, options });
    },
  );

  emitsResult(
    roleBindingsCmd
      .command("delete <id>")
      .description("Delete a role binding")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { deleteRoleBindingCommand: impl } = await import("./commands/role-bindings/delete.js");
      return impl(id);
    },
  );
}

function registerGrantsCommands(program: Command): void {
  const grantsCmd = program
    .command("grants")
    .description("Grant roles to people, groups and API keys at a scope");

  emitsResult(
    grantsCmd
      .command("list")
      .description("List grants one page at a time, optionally filtered")
      .option("--principal-type <type>", "Kind of principal: user, group or api-key")
      .option("--principal-id <id>", "The user, group or API key id")
      .option("--role <roleId>", "A built-in role (admin, member, viewer) or a custom role id")
      .option("--scope-type <type>", "Filter by scope: organization, team or project")
      .option("--scope-id <id>", "Filter by the organization, team or project id")
      .option("--status <status>", "active or expired; both when omitted")
      .option("--limit <n>", "Grants per page (default 50, max 200)")
      .option("--cursor <cursor>", "The next-page cursor a previous page printed")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: {
      principalType?: string;
      principalId?: string;
      role?: string;
      scopeType?: string;
      scopeId?: string;
      status?: string;
      limit?: string;
      cursor?: string;
    }) => {
      const { listGrantsCommand: impl } = await import("./commands/grants/list.js");
      return impl(options);
    },
  );

  emitsResult(
    grantsCmd
      .command("get <id>")
      .description("Get one grant")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { getGrantCommand: impl } = await import("./commands/grants/get.js");
      return impl(id);
    },
  );

  emitsResult(
    grantsCmd
      .command("create")
      .description("Grant one role to one principal at one scope, up to what you hold yourself")
      .requiredOption("--principal-type <type>", "Kind of principal: user, group or api-key")
      .requiredOption("--principal-id <id>", "The user, group or API key id")
      .requiredOption(
        "--role <roleId>",
        "A built-in role (admin, member, viewer) or a custom role id",
      )
      .requiredOption("--scope-type <type>", "Where it applies: organization, team or project")
      .requiredOption("--scope-id <id>", "The organization, team or project id")
      .option("--expires-at <iso>", "When the grant stops granting, as an ISO-8601 time")
      .option(
        "--idempotency-key <key>",
        "Retry-safe key: a repeat with the same body makes one grant",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      principalType: string;
      principalId: string;
      role: string;
      scopeType: string;
      scopeId: string;
      expiresAt?: string;
      idempotencyKey?: string;
    }) => {
      const { createGrantCommand: impl } = await import("./commands/grants/create.js");
      return impl(options);
    },
  );

  emitsResult(
    grantsCmd
      .command("change-role <id>")
      .description("Change the role a grant carries; principal and scope stay as they are")
      .requiredOption(
        "--role <roleId>",
        "A built-in role (admin, member, viewer) or a custom role id",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string, options: { role: string }) => {
      const { changeGrantRoleCommand: impl } = await import("./commands/grants/change-role.js");
      return impl({ id, role: options.role });
    },
  );

  emitsResult(
    grantsCmd
      .command("revoke <id>")
      .description("Revoke a grant")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { revokeGrantCommand: impl } = await import("./commands/grants/revoke.js");
      return impl(id);
    },
  );
}

function registerScimTokensCommands(program: Command): void {
  const scimTokensCmd = program
    .command("scim-tokens")
    .description("Mint and revoke the bearer tokens an identity provider uses");

  emitsResult(
    scimTokensCmd
      .command("list")
      .description("List SCIM tokens (values are never returned)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      const { listScimTokensCommand: impl } = await import("./commands/scim-tokens/list.js");
      return impl();
    },
  );

  emitsResult(
    scimTokensCmd
      .command("create")
      .description("Create a SCIM token (the value is shown once)")
      .option("--description <desc>", "What this token is for, for example the provider's name")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: { description?: string }) => {
      const { createScimTokenCommand: impl } = await import("./commands/scim-tokens/create.js");
      return impl(options);
    },
  );

  emitsResult(
    scimTokensCmd
      .command("revoke <id>")
      .description("Revoke a SCIM token so it stops verifying")
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string) => {
      const { revokeScimTokenCommand: impl } = await import("./commands/scim-tokens/revoke.js");
      return impl(id);
    },
  );
}

function registerOrganizationsCommands(program: Command): void {
  // Self-hosted only, and the one family that authenticates against the
  // INSTANCE rather than an organization: it exists before any organization
  // does. On LangWatch Cloud these paths answer "not found".
  const organizationsCmd = program
    .command("organizations")
    .description(
      "Provision organizations on a self-hosted instance (instance administrator credential)",
    );

  emitsResult(
    organizationsCmd
      .command("create")
      .description("Create an organization and its bootstrap admin API key")
      .requiredOption("--name <name>", "Organization name")
      .option("--slug <slug>", "Organization slug; derived from the name when omitted")
      .option("--admin-api-key-name <name>", "Name for the bootstrap admin API key")
      .option(
        "--instance-key <key>",
        "Instance administrator credential; defaults to LANGWATCH_INSTANCE_ADMIN_API_KEY",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (options: {
      name: string;
      slug?: string;
      adminApiKeyName?: string;
      instanceKey?: string;
    }) => {
      const { createOrganizationCommand: impl } =
        await import("./commands/organizations/create.js");
      return impl(options);
    },
  );

  emitsResult(
    organizationsCmd
      .command("list")
      .description("List the organizations on this instance")
      .option(
        "--instance-key <key>",
        "Instance administrator credential; defaults to LANGWATCH_INSTANCE_ADMIN_API_KEY",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async (options: { instanceKey?: string }) => {
      const { listOrganizationsCommand: impl } = await import("./commands/organizations/list.js");
      return impl(options);
    },
  );

  emitsResult(
    organizationsCmd
      .command("get <id>")
      .description("Get one organization on this instance")
      .option(
        "--instance-key <key>",
        "Instance administrator credential; defaults to LANGWATCH_INSTANCE_ADMIN_API_KEY",
      )
      .option("-f, --format <format>", "Output format: text (default) or json", "text"),
    async (id: string, options: { instanceKey?: string }) => {
      const { getOrganizationByIdCommand: impl } = await import("./commands/organizations/get.js");
      return impl({ id, options });
    },
  );
}

function registerDaemonCommands(program: Command): void {
  // `langwatch daemon *` — the warm background process that serves commands
  // over a private Unix socket. Normally invisible: it is auto-spawned on first
  // use and self-exits when idle. These commands are for inspecting it, or for
  // opting a long-lived session into one explicitly.
  const daemonCmd = program
    .command("daemon")
    .description(
      "Manage the background daemon that serves CLI commands from a warm process (auto-spawned; set LANGWATCH_NO_DAEMON=1 to disable).",
    );

  daemonCmd
    .command("start")
    .description("Start the daemon (backgrounded unless --foreground)")
    .option("--foreground", "Run the daemon in this process instead of backgrounding it")
    .option("--idle-timeout <ms>", "Exit after this many ms with no requests (default 600000)")
    .action(async (options: { foreground?: boolean; idleTimeout?: string }) => {
      const { daemonStartCommand: impl } = await import("./commands/daemon.js");
      await impl(options);
    });

  daemonCmd
    .command("stop")
    .description("Stop the running daemon and remove its socket")
    .action(async () => {
      const { daemonStopCommand: impl } = await import("./commands/daemon.js");
      await impl();
    });

  daemonCmd
    .command("status")
    .description("Show the running daemon's pid, uptime, and request counts")
    .option("--json", "emit machine-readable JSON")
    .action(async (options: { json?: boolean }) => {
      const { daemonStatusCommand: impl } = await import("./commands/daemon.js");
      await impl(options);
    });
}

/** `--scope` repeats, one value per occurrence. */
const collectScope = (value: string, previous: string[] = []): string[] => [...previous, value];

function registerOpsCommands(program: Command): void {
  // `langwatch ops *`: the LangWatch ops agent's passkey-approved staff access (ADR-202).
  // Hidden: only LangWatch operators hold a requester key.
  const opsCmd = program
    .command("ops", { hidden: true })
    .description("LangWatch staff access for the ops agent, approved by an operator's passkey.");

  const run =
    <Args extends unknown[]>(
      load: () => Promise<(...args: Args) => Promise<CommandResult> | CommandResult>,
    ) =>
    async (...args: Args): Promise<CommandResult | void> => {
      try {
        const impl = await load();
        return await impl(...args);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    };

  emitsResult(
    opsCmd
      .command("setup")
      .description(
        "Store the requester key (from the Ops agents page) in a 0600 file beside the CLI config. Reads it from stdin (pbpaste | langwatch ops setup), or asks for it with hidden input in a terminal",
      ),
    run(async () => {
      const { opsSetupCommand } = await import("./commands/ops/setup.js");
      return () => opsSetupCommand();
    }),
  );

  const accessCmd = opsCmd
    .command("access")
    .description("Request, inspect and end a staff access session");

  emitsResult(
    accessCmd
      .command("request")
      .description(
        "Ask an operator to approve access, wait for the passkey approval and store the session in a 0600 file (never .env)",
      )
      .option(
        "--scope <scope>",
        "ops:read, ops:lease, org:metadata, org:content or org:support; repeat for more (copies use `ops copy`)",
        collectScope,
        [],
      )
      .option(
        "--function <name>",
        "An ops function the session may call (see `ops functions`); repeat for more. org:metadata needs at least one",
        collectScope,
        [],
      )
      .option("--org <idOrSlug>", "The organization an org:* scope applies to")
      .option("--reason <text>", "Why the access is needed; shown to the approver and the customer")
      .option(
        "--project <idOrSlug>",
        "Default project for commands run with --ops-session while the session lives",
      )
      .option(
        "--duration <time>",
        "How long a time-boxed operator lease lasts: 1h to 8h (4h, 90m, 1h30m); only with --scope ops:lease. One approval then covers repeated suspend and ban-domain calls",
      )
      .option(
        "--wait",
        "Poll until the request is decided and redeem it, instead of answering at once",
      ),
    run(async () => {
      const { opsAccessRequestCommand } = await import("./commands/ops/access.js");
      return (options: {
        scope?: string[];
        function?: string[];
        org?: string;
        reason?: string;
        project?: string;
        wait?: boolean;
        duration?: string;
      }) => opsAccessRequestCommand({ ...options, fn: options.function ?? [] });
    }),
  );

  emitsResult(
    accessCmd
      .command("redeem <requestId>")
      .description("Finish a request once it is approved")
      .option(
        "--project <idOrSlug>",
        "Default project for commands run with --ops-session while the session lives",
      ),
    run(async () => {
      const { opsAccessRedeemCommand } = await import("./commands/ops/access.js");
      return (requestId: string, options: { project?: string }) =>
        opsAccessRedeemCommand({ requestId, project: options.project });
    }),
  );

  emitsResult(
    accessCmd
      .command("status [requestId]")
      .description(
        "Show one request's state on the server, or the local ops session and the requests still waiting",
      ),
    run(async () => {
      const { opsAccessStatusCommand } = await import("./commands/ops/access.js");
      return (requestId?: string) => opsAccessStatusCommand({ requestId });
    }),
  );

  emitsResult(
    accessCmd
      .command("withdraw <requestId>")
      .description("Take back a request nobody approved yet"),
    run(async () => {
      const { opsAccessWithdrawCommand } = await import("./commands/ops/access.js");
      return (requestId: string) => opsAccessWithdrawCommand({ requestId });
    }),
  );

  emitsResult(
    accessCmd
      .command("end")
      .description("Revoke the ops session on the server and remove the local session file"),
    run(async () => {
      const { opsAccessEndCommand } = await import("./commands/ops/access.js");
      return () => opsAccessEndCommand();
    }),
  );

  emitsResult(
    opsCmd
      .command("orgs")
      .description("List organizations across the platform (needs the ops:read scope)")
      .option("--query <text>", "Filter by name, slug or id")
      .option("--limit <n>", "Page size, up to 200 (default 50)")
      .option("--cursor <cursor>", "The nextCursor of the previous page")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    run(async () => {
      const { opsOrgsCommand } = await import("./commands/ops/read.js");
      return (options: { query?: string; limit?: string; cursor?: string }) =>
        opsOrgsCommand(options);
    }),
  );

  emitsResult(
    opsCmd
      .command("functions")
      .description("List the ops functions the server offers, with what each answers")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    run(async () => {
      const { opsFunctionsCommand } = await import("./commands/ops/functions.js");
      return () => opsFunctionsCommand();
    }),
  );

  emitsResult(
    opsCmd
      .command("call <name>")
      .description("Run one ops function the session's approval named")
      .option("--input <json>", "The function's input as a JSON object")
      .option("--limit <n>", "Page size for a list answer")
      .option("--cursor <cursor>", "The nextCursor of the previous page")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    run(async () => {
      const { opsCallCommand } = await import("./commands/ops/functions.js");
      return (name: string, options: { input?: string; limit?: string; cursor?: string }) =>
        opsCallCommand({ name, ...options });
    }),
  );

  emitsResult(
    opsCmd
      .command("usage <organization>")
      .description("One organization's usage summary (needs the ops:read scope)")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    run(async () => {
      const { opsUsageCommand } = await import("./commands/ops/read.js");
      return (organization: string) => opsUsageCommand({ organization });
    }),
  );

  emitsResult(
    opsCmd
      .command("copy")
      .description(
        "Copy projects with their evaluators, monitors, prompts and datasets from one organization into another; asks one approval per organization",
      )
      .requiredOption("--from <idOrSlug>", "The source organization")
      .requiredOption("--to <idOrSlug>", "The target organization")
      .option(
        "--projects <idsOrSlugs>",
        "Comma-separated source projects; every project when left out",
      )
      .option("--reason <text>", "Why the copy is needed; shown to the approver and both customers")
      .option("--dry-run", "List what would be copied and copy nothing")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    run(async () => {
      const { opsCopyCommand } = await import("./commands/ops/copy.js");
      return (options: {
        from: string;
        to: string;
        projects?: string;
        reason?: string;
        dryRun?: boolean;
      }) => opsCopyCommand(options);
    }),
  );

  emitsResult(
    opsCmd
      .command("suspend <userIds...>")
      .description(
        "Suspend up to 25 accounts in one step after your passkey approval; asks one approval naming them. Under a live time-boxed operator lease it posts at once, up to 10 per call, with no new approval",
      )
      .option("--reason <text>", "Why; shown to the approver and written to the audit log")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    run(async () => {
      const { opsSuspendCommand } = await import("./commands/ops/suspend.js");
      return (userIds: string[], options: { reason?: string }) =>
        opsSuspendCommand({ userIds, reason: options.reason });
    }),
  );

  emitsResult(
    opsCmd
      .command("ban-domain <domains...>")
      .description(
        "Ban up to 25 sign-up email domains, and their subdomains, after your passkey approval; asks one approval naming them. Under a live time-boxed operator lease it posts at once, up to 10 per call, with no new approval",
      )
      .option("--reason <text>", "Why; shown to the approver and recorded with each ban")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    run(async () => {
      const { opsBanDomainCommand } = await import("./commands/ops/ban-domain.js");
      return (domains: string[], options: { reason?: string }) =>
        opsBanDomainCommand({ domains, reason: options.reason });
    }),
  );

  emitsResult(
    opsCmd
      .command("feature-flag-rule <flag>")
      .description(
        "Turn one product feature flag on or off for up to 50 organizations after your passkey approval; asks one approval naming the flag, the value and the organizations, keeps the flag's other rules",
      )
      .option("--on", "Turn the flag on for the organizations")
      .option("--off", "Turn the flag off for the organizations")
      .option("--org <ids...>", "The organization ids the rule applies to")
      .option("--reason <text>", "Why; shown to the approver and recorded on the trail")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    run(async () => {
      const { opsFeatureFlagRuleCommand } = await import("./commands/ops/feature-flag-rule.js");
      return (
        flagKey: string,
        options: { on?: boolean; off?: boolean; org?: string[]; reason?: string },
      ) =>
        opsFeatureFlagRuleCommand({
          flagKey,
          on: options.on,
          off: options.off,
          organizationIds: options.org,
          reason: options.reason,
        });
    }),
  );

  emitsResult(
    opsCmd
      .command("banned-domains")
      .description(
        "List the banned sign-up email domains (needs a session approved for signup.banned_domains)",
      )
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    run(async () => {
      const { opsBannedDomainsCommand } = await import("./commands/ops/ban-domain.js");
      return () => opsBannedDomainsCommand();
    }),
  );

  emitsResult(
    opsCmd
      .command("unban-domain <domain>")
      .description("Not available to agents: a person unbans from the Ops screen"),
    run(async () => {
      const { opsUnbanDomainCommand } = await import("./commands/ops/ban-domain.js");
      return () => opsUnbanDomainCommand();
    }),
  );
}

function registerPromptTags(promptCmd: Command): void {
  // Add prompt tag subcommand group
  const tagCmd = promptCmd.command("tag").description("Manage prompt tags");

  emitsResult(
    tagCmd
      .command("list")
      .description("List all tag definitions for the organization")
      .option("-f, --format <format>", "Output format: table (default) or json", "table"),
    async () => {
      try {
        const { tagListCommand: impl } = await import("./commands/tag/list.js");
        return await impl();
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  emitsResult(
    tagCmd.command("create <name>").description("Create a custom tag"),
    async (name: string) => {
      try {
        const { tagCreateCommand: impl } = await import("./commands/tag/create.js");
        return await impl(name);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  emitsResult(
    tagCmd.command("rename <oldName> <newName>").description("Rename a tag"),
    async (oldName: string, newName: string) => {
      try {
        const { tagRenameCommand: impl } = await import("./commands/tag/rename.js");
        return await impl(oldName, newName);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  emitsResult(
    tagCmd
      .command("assign <prompt> <tag>")
      .description("Assign a tag to a prompt version")
      .option("--version <number>", "Version number to assign (defaults to latest)"),
    async (prompt: string, tag: string, options: { version?: string }) => {
      try {
        const { tagAssignCommand: impl } = await import("./commands/tag/assign.js");
        return await impl(prompt, tag, options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );

  emitsResult(
    tagCmd
      .command("delete <name>")
      .description("Delete a tag and remove all its assignments")
      .option("--force", "Skip confirmation prompt"),
    async (name: string, options: { force?: boolean }) => {
      try {
        const { tagDeleteCommand: impl } = await import("./commands/tag/delete.js");
        return await impl(name, options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    },
  );
}

function registerPromptSyncCommands(promptCmd: Command): void {
  promptCmd
    .command("sync")
    .description("Sync prompts - fetch remote and push local")
    .action(async () => {
      try {
        await syncCommand();
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });

  promptCmd
    .command("pull")
    .description("Pull remote prompts and materialize locally")
    .option(
      "--tag <name>",
      "Pull the version pointed to by this tag instead of the configured version",
    )
    .action(async (options: { tag?: string }) => {
      try {
        await pullCommand(options);
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });

  promptCmd
    .command("push")
    .description("Push local prompts to the server")
    .option("--force-local", "Auto-resolve conflicts by keeping local version")
    .option("--force-remote", "Auto-resolve conflicts by keeping remote version")
    .action(async (options: { forceLocal?: boolean; forceRemote?: boolean }) => {
      try {
        await pushCommand({ forceLocal: options.forceLocal, forceRemote: options.forceRemote });
      } catch (error) {
        const { reportCommandError } = await import("./utils/errorOutput.js");
        reportCommandError({ error });
        process.exit(1);
      }
    });
}

/** `langwatch ingest attributes`, which never breaks the session or the tool that runs it. */
async function runIngestAttributes(
  pairs: string[],
  options: { clear?: boolean; sessionId?: string; agent?: string },
): Promise<void> {
  try {
    const { runAttributesProcess } = await import("./commands/ingestion/attributes.js");
    await runAttributesProcess({ pairs, ...options });
  } catch {
    void 0;
  }
}

async function runIngestContext(options: {
  sessionId?: string;
  agent?: string;
  settle?: string;
  callPid?: string;
}): Promise<void> {
  try {
    const { runContextProcess, settleContextDeclaration } =
      await import("./commands/ingestion/context.js");
    const { settle, sessionId, callPid } = options;
    if (settle && sessionId) {
      const pid = Number(callPid);
      await settleContextDeclaration({
        ref: settle,
        sessionId,
        callPid: Number.isInteger(pid) && pid > 1 ? pid : undefined,
      });
      return;
    }
    await runContextProcess(options);
  } catch {
    // Never break the session the agent runs this from.
    void 0;
  }
}

function registerIngestCaptureCommands(ingestCmd: Command): void {
  // `langwatch ingest codex` — recover codex conversation content. Codex
  // itself runs this after every completed turn (via its `notify` setting,
  // wired up when capture is enabled); the no-flag form backfills sessions
  // that ran before that.
  ingestCmd
    .command("codex")
    .description(
      "Recover conversation content (prompt, tool calls, reply) from codex session transcripts onto their traces. Codex exports none of it itself.",
    )
    .option("--since <hours>", "how far back to look for sessions (default: 24)")
    .option("--all", "recover every session on disk, not just recent ones")
    .option("--json", "emit machine-readable JSON")
    // Codex passes these; a human never does, so they stay out of the help.
    .addOption(
      new Option(
        "--chain <argv>",
        "JSON argv of a turn-completion program to run after this one",
      ).hideHelp(),
    )
    .addOption(
      new Option(
        "--notify <payload>",
        "the turn payload codex appends after a completed turn",
      ).hideHelp(),
    )
    .action(
      async (options: {
        since?: string;
        all?: boolean;
        json?: boolean;
        chain?: string;
        notify?: string;
      }) => {
        try {
          const { ingestCodexCommand } = await import("./commands/ingest/codex.js");
          await ingestCodexCommand(options);
        } catch (error) {
          // The turn-completion path must never fail a coding session, and it
          // is the only caller that passes these two flags.
          if (options.notify !== undefined || options.chain !== undefined) {
            return;
          }
          const { reportCommandError } = await import("./utils/errorOutput.js");
          reportCommandError({ error });
          process.exit(1);
        }
      },
    );

  // `langwatch ingest install <tool>` — hidden primitive used by CI / devcontainer /
  // scripted setups. The user surface is `langwatch <tool>` (the wrapper auto-resolves Path
  // A vs Path B per cfg.tool_mode + VK presence). Kept registered so existing scripts
  // continue to work and so reviewers can find the install helper from the help with `--help
  // --all` if needed.
  ingestCmd
    .command("install <tool>", { hidden: true })
    .description(
      "Hidden: low-level Path B install primitive. Normal users run `langwatch <tool>` which auto-installs when needed.",
    )
    .option("--env-only", "skip the tool's own config writes; print exports only")
    .option("--json", "emit machine-readable JSON")
    .action(async (tool: string, options: { envOnly?: boolean; json?: boolean }) => {
      const { installCommand } = await import("./commands/ingestion/install.js");
      await installCommand(tool, options);
    });

  // `langwatch ingest hook <tool>`: what the agent's own hook entries and
  // the Claude Code plugin's launcher run. Hidden: install/plugin write it
  // in; it always exits zero so a hook can never break a session. Unknown
  // options/arguments are accepted and ignored, here and on `ingest
  // guidance` below — the cross-version contract between any plugin and CLI version.
  rendersOwnResult(
    ingestCmd
      .command("hook <tool>", { hidden: true })
      .description(
        "Hidden: reports the session's repository, branch and worktree. Run by the coding agent's own hooks, reading the hook payload on stdin.",
      )
      .allowUnknownOption(true)
      .allowExcessArguments(true),
  ).action(async (tool: string) => {
    try {
      const { runHookProcess } = await import("./commands/ingestion/hook.js");
      await runHookProcess({ tool });
    } catch {
      // Same contract as the command itself: never break the session.
      void 0;
    }
  });

  // `langwatch ingest context`: the agent declares the repository and branch it is working
  // on, run from inside the checkout. Visible, because its audience IS the agent reading
  // `--help`: the always-loaded guidance the CLI installs names this command, and the agent
  // runs it when it switches repository, branch or worktree mid-session.
  rendersOwnResult(
    ingestCmd
      .command("context")
      .description(
        "Declare the repository and branch this coding-agent session is working on. Run it from inside the checkout after you switch repository, branch or worktree.",
      )
      .option("--session-id <id>", "declare for this session instead of resolving the live one")
      .option(
        "--agent <tool>",
        `the agent the session belongs to: ${sessionContextHookArguments().join(", ")}`,
      )
      .addOption(new Option("--settle <ref>").hideHelp())
      .addOption(new Option("--call-pid <pid>").hideHelp()),
  ).action(runIngestContext);

  // `langwatch ingest attributes`: a tool declares the custom attributes of the
  // turns that follow (the conversation or channel a message came from), for a
  // hand-over that is not a prompt. Prompts get theirs from attribute providers.
  rendersOwnResult(
    ingestCmd
      .command("attributes [pairs...]")
      .description(
        "Declare custom attributes (key=value, keys as <namespace>.<name>) for the turns that follow in this coding-agent session. Each declaration replaces the one before it.",
      )
      .option("--clear", "declare an empty set")
      .option("--session-id <id>", "declare for this session instead of resolving the live one")
      .option(
        "--agent <tool>",
        `the agent the session belongs to: ${sessionContextHookArguments().join(", ")}`,
      ),
  ).action(runIngestAttributes);

  // `langwatch ingest guidance <tool>` prints declare-your-context guidance
  // as SessionStart JSON. Hidden: only session-hooks install and the Claude
  // Code plugin's launcher run it, on every session start. Same contract as
  // `ingest hook`: unknown args ignored, exit always zero.
  rendersOwnResult(
    ingestCmd
      .command("guidance <tool>", { hidden: true })
      .description("Hidden: emits the session guidance as a SessionStart hook's additionalContext.")
      .allowUnknownOption(true)
      .allowExcessArguments(true),
  ).action(async (tool: string) => {
    try {
      const normalizedTool = tool.trim().toLowerCase().replace(/-/g, "_");
      if (normalizedTool !== "claude_code") return;
      const { SESSION_CONTEXT_GUIDANCE } = await import("./utils/governance/session-guidance.js");
      process.stdout.write(
        `${JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "SessionStart",
            additionalContext: SESSION_CONTEXT_GUIDANCE,
          },
        })}\n`,
      );
    } catch {
      // A hook is never allowed to be why a session broke.
      void 0;
    }
  });
}
