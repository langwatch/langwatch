/**
 * Drives one langy-worker process over its stdio protocol
 * (services/langyworker/PROTOCOL.md), with no app stack in front. For worker
 * behaviour the product cannot reach yet, such as a steer sent mid-turn.
 */

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { createOpenAI } from "@ai-sdk/openai";
import type { AgentAdapter, AgentInput, AgentReturnTypes } from "@langwatch/scenario";
import { AgentRole } from "@langwatch/scenario";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

/**
 * The env this harness reads. The virtual key is read here and handed to the
 * worker and the judge through their environment and client, never argv.
 */
export const WORKER_DIRECT_ENV = {
  /** The AI gateway's OpenAI-compatible base URL, e.g. https://gateway.example/v1. */
  gatewayBaseUrl: "LANGY_SUBAGENTS_GATEWAY_BASE_URL",
  /** A gateway virtual key allowed to call the cheap model. */
  virtualKey: "LANGY_SUBAGENTS_VIRTUAL_KEY",
  /** The cheap model id the gateway routes, for the worker and the judge. */
  model: "LANGY_SUBAGENTS_MODEL",
  /** Optional: the worker binary; defaults to the built one under .bin, else node on dist. */
  workerBin: "LANGY_WORKER_BIN",
} as const;

export const DEFAULT_CHEAP_MODEL = "openai/gpt-5-mini";

/** True when the gateway env is set; the suite skips itself otherwise. */
export function workerDirectConfigured(): boolean {
  return Boolean(
    process.env[WORKER_DIRECT_ENV.gatewayBaseUrl] && process.env[WORKER_DIRECT_ENV.virtualKey],
  );
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function cheapModelId(): string {
  return process.env[WORKER_DIRECT_ENV.model] ?? DEFAULT_CHEAP_MODEL;
}

/** The judge and simulator model, on the same gateway key as the worker. */
export function gatewayJudgeModel() {
  const provider = createOpenAI({
    baseURL: requiredEnv(WORKER_DIRECT_ENV.gatewayBaseUrl),
    apiKey: requiredEnv(WORKER_DIRECT_ENV.virtualKey),
  });
  return provider.chat(cheapModelId());
}

function workerCommand(): { command: string; args: string[] } {
  const explicit = process.env[WORKER_DIRECT_ENV.workerBin];
  if (explicit) return { command: explicit, args: [] };
  const binary = path.join(REPO_ROOT, ".bin/langy-worker/langy-worker");
  if (existsSync(binary)) return { command: binary, args: [] };
  const entry = path.join(REPO_ROOT, "services/langyworker/dist/src/main.js");
  return { command: process.execPath, args: [entry] };
}

type WorkerEvent = { type: string; turnId?: string; [key: string]: unknown };

export type ToolCall = { id: string; name: string; input: unknown; output?: string };

export type TurnResult = {
  turnId: string;
  outcome: string;
  text: string;
  tools: ToolCall[];
};

type PendingTurn = {
  result: TurnResult;
  markStarted: () => void;
  markFirstTool: () => void;
  settle: (result: TurnResult) => void;
};

export type StartWorkerOptions = {
  /** Files to lay into the worker's home before it boots, by relative path. */
  files?: Record<string, string>;
  /** Extra env for the worker, e.g. a low subagent compaction threshold. */
  env?: Record<string, string>;
  /** The user and project the worker is bound to. */
  userId?: string;
  projectId?: string;
  /** The key role the conversation's visibility decides: "person" (private) or "team". */
  keyRole?: "person" | "team" | "read_only";
};

const TURN_TIMEOUT_MS = 600_000;

/** One worker process with a fresh home; stop() kills it and deletes the home. */
export class DirectLangyWorker {
  private readonly turns = new Map<string, PendingTurn>();
  private readonly ready: Promise<void>;

  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    readonly home: string,
  ) {
    let markReady: () => void = () => undefined;
    this.ready = new Promise((resolve, reject) => {
      markReady = resolve;
      child.once("exit", (code) => reject(new Error(`langy-worker exited with ${code}`)));
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = parseEvent(line);
      if (!event) return;
      if (event.type === "ready") markReady();
      this.onEvent(event);
    });
  }

  static async start(options: StartWorkerOptions = {}): Promise<DirectLangyWorker> {
    const home = mkdtempSync(path.join(tmpdir(), "langy-worker-direct-"));
    for (const [relative, content] of Object.entries(options.files ?? {})) {
      const target = path.join(home, relative);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    writeFileSync(path.join(home, "AGENTS.md"), "# Langy\nAnswer from the files in your home.\n");
    writeFileSync(
      path.join(home, ".langy-worker.json"),
      JSON.stringify({
        model: {
          id: cheapModelId(),
          api: "openai-completions",
          baseUrlEnv: "OPENAI_BASE_URL",
          apiKeyEnv: "OPENAI_API_KEY",
          contextWindow: 128_000,
          maxTokens: 16_384,
        },
        personaPrompt: "You are Langy, the LangWatch assistant.",
        agentsFilePath: path.join(home, "AGENTS.md"),
        sessionDir: path.join(home, "sessions"),
      }),
    );

    mkdirSync(path.join(home, "tmp"), { recursive: true });
    const { command, args } = workerCommand();
    const child = spawn(command, args, {
      cwd: home,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        TMPDIR: path.join(home, "tmp"),
        OPENAI_BASE_URL: requiredEnv(WORKER_DIRECT_ENV.gatewayBaseUrl),
        OPENAI_API_KEY: requiredEnv(WORKER_DIRECT_ENV.virtualKey),
        LANGWATCH_PROJECT_ID: options.projectId ?? "scenario-project",
        LANGY_ACTOR_USER_ID: options.userId ?? "scenario-user",
        LANGY_KEY_ROLE: options.keyRole ?? "person",
        LANGY_CONVERSATION_ID: `scenario-${randomUUID()}`,
        ...options.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    // Drained so a chatty worker never blocks on a full stderr pipe.
    child.stderr.on("data", () => undefined);
    const worker = new DirectLangyWorker(child, home);
    await worker.ready;
    return worker;
  }

  /** Starts a turn; the returned handle resolves at its terminal event. */
  startTurn(prompt: string): {
    turnId: string;
    started: Promise<void>;
    firstTool: Promise<void>;
    done: Promise<TurnResult>;
  } {
    const turnId = `turn-${randomUUID()}`;
    let markStarted: () => void = () => undefined;
    let markFirstTool: () => void = () => undefined;
    let settle: (result: TurnResult) => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const firstTool = new Promise<void>((resolve) => {
      markFirstTool = resolve;
    });
    const done = new Promise<TurnResult>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`turn ${turnId} did not end in time`)),
        TURN_TIMEOUT_MS,
      );
      settle = (result) => {
        clearTimeout(timer);
        resolve(result);
      };
    });
    this.turns.set(turnId, {
      result: { turnId, outcome: "", text: "", tools: [] },
      markStarted,
      markFirstTool,
      settle,
    });
    this.send({ type: "turn", turnId, prompt });
    return { turnId, started, firstTool, done };
  }

  turn(prompt: string): Promise<TurnResult> {
    return this.startTurn(prompt).done;
  }

  steer({ turnId, text }: { turnId: string; text: string }): void {
    this.send({ type: "steer", turnId, text });
  }

  stop(): void {
    this.child.stdin.end();
    this.child.kill("SIGTERM");
    rmSync(this.home, { recursive: true, force: true });
  }

  private send(command: Record<string, unknown>): void {
    this.child.stdin.write(`${JSON.stringify(command)}\n`);
  }

  private onEvent(event: WorkerEvent): void {
    const pending = event.turnId ? this.turns.get(event.turnId) : undefined;
    if (!pending) return;
    const { result } = pending;
    switch (event.type) {
      case "turn_started":
        pending.markStarted();
        break;
      case "delta":
        result.text += typeof event.text === "string" ? event.text : "";
        break;
      case "tool_start":
        result.tools.push({ id: String(event.id), name: String(event.name), input: event.input });
        pending.markFirstTool();
        break;
      case "tool_end": {
        const call = result.tools.find((tool) => tool.id === String(event.id));
        if (call) call.output = typeof event.output === "string" ? event.output : "";
        break;
      }
      case "turn_done":
      case "handoff":
        result.outcome = typeof event.outcome === "string" ? event.outcome : event.type;
        this.turns.delete(result.turnId);
        pending.settle(result);
        break;
    }
  }
}

function parseEvent(line: string): WorkerEvent | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && "type" in value
      ? (value as WorkerEvent)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The tool calls of one name, in order. */
export function callsNamed(turn: TurnResult, name: string): ToolCall[] {
  return turn.tools.filter((tool) => tool.name === name);
}

/** The subagent ids a `subagent` result lists as reusable. */
export function listedSubagentIds(output: string | undefined): string[] {
  return [...(output ?? "").matchAll(/^- (sa-\d+):/gm)].map((match) => match[1] ?? "");
}

/**
 * A scenario agent over one worker: each agent step sends the newest user
 * message as a turn, and every finished turn is kept for structural checks.
 */
export function makeWorkerAdapter({
  worker,
  steerOnFirstTool,
}: {
  worker: DirectLangyWorker;
  /** Sent as a steer once the first turn's first tool call starts. */
  steerOnFirstTool?: string;
}): AgentAdapter & { turns: TurnResult[] } {
  const turns: TurnResult[] = [];
  return {
    role: AgentRole.AGENT,
    turns,
    call: async (input: AgentInput): Promise<AgentReturnTypes> => {
      const handle = worker.startTurn(lastUserText(input));
      if (steerOnFirstTool && turns.length === 0) {
        void handle.firstTool.then(() =>
          worker.steer({ turnId: handle.turnId, text: steerOnFirstTool }),
        );
      }
      const result = await handle.done;
      turns.push(result);
      return result.text;
    },
  };
}

function lastUserText(input: AgentInput): string {
  for (let i = input.messages.length - 1; i >= 0; i--) {
    const message = input.messages[i];
    if (message?.role !== "user") continue;
    if (typeof message.content === "string") return message.content;
    return message.content
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("")
      .trim();
  }
  return "";
}
