/**
 * One run of a Scenario Connector agent (ADR-194): what each block is sent, how setup's answer is
 * checked, and how a refused connector fails before the code runner is called.
 * @vitest-environment node
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import type { ConnectorAgentData } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import type { ConnectorBlockChannel } from "../channels/connector-block.channel.ts";
import {
  CONNECTOR_BLOCK_NODE_ID,
  ConnectorBlockError,
  connectorRunThreadId,
} from "../rules/connector-block.rules.ts";
import { runNoteText } from "../rules/run-note.rules.ts";
import { ScenarioConnectorService } from "../services/scenario-connector.service.ts";
import {
  ScenarioRunHooksError,
  ScenarioRunHooksService,
} from "../services/scenario-run-hooks.service.ts";

const block = { language: "python" as const, code: "def execute(input):\n    return {}\n" };
const config: ConnectorAgentData = {
  type: "connector",
  agentId: "agent_shop",
  call: block,
  setup: block,
  teardown: block,
  secrets: { SHOP_ADMIN_KEY: "shop-admin-key-value" },
  timeoutMs: 60_000,
};

type Posted = Parameters<ConnectorBlockChannel["post"]>[0];

/** A channel that answers each block's outputs by kind and records every post. */
function fakeChannel(outputs: Partial<Record<"setup" | "call" | "teardown", unknown>> = {}) {
  const posts: Posted[] = [];
  const channel: ConnectorBlockChannel = {
    post: async (input) => {
      posts.push(input);
      const answer = outputs[input.kind] ?? (input.kind === "call" ? { reply: "hi" } : {});
      return JSON.stringify({
        status: "success",
        nodes: { [CONNECTOR_BLOCK_NODE_ID]: { outputs: answer } },
      });
    },
  };
  return { channel, posts };
}

function connectorWith(
  overrides: Partial<ConnectorAgentData> = {},
  outputs: Parameters<typeof fakeChannel>[0] = {},
) {
  const { channel, posts } = fakeChannel(outputs);
  const connector = ScenarioConnectorService.create({
    config: { ...config, ...overrides },
    channel,
    projectApiKey: "sk-lw-run-key-value",
    parameters: { persona: "gold" },
    run: { scenarioRunId: "run_1", scenarioName: "Refund", batchRunId: "batch_1" },
    attemptId: "att_1",
  });
  const hooks = ScenarioRunHooksService.create({ caller: connector, declared: connector.declared });
  return { connector, hooks, posts };
}

const turn = { message: "hello", history: [{ role: "user", content: "hello" }] };

/** The hooks a run that failed recorded. */
async function recordedHooks(run: Promise<unknown>) {
  const failure = await run.catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ScenarioRunHooksError);
  return (failure as ScenarioRunHooksError).hooks;
}

describe("connectorRunThreadId", () => {
  /** @scenario "Only a connector run gets its conversation id from the child" */
  it("mints a conversation id for a connector run only", () => {
    expect(connectorRunThreadId({ adapterType: "connector" })).toMatch(/^scenariothread_/);
    for (const adapterType of ["connected", "http", "code", "prompt", "workflow", "voice"]) {
      expect(connectorRunThreadId({ adapterType })).toBeUndefined();
    }
  });
});

describe("ScenarioConnectorService", () => {
  describe("when a red team run's turns throw after a call reported changes", () => {
    /** @scenario "A red team run that errors still shows its call block's changes after the conversation" */
    it("records the calls' changes on a hooks record marked as one whose turns may roll back", async () => {
      const { connector } = connectorWith(
        {},
        { call: { reply: "hi", changes: ["Opened ticket tk_9"] } },
      );
      const hooks = ScenarioRunHooksService.create({
        caller: connector,
        declared: connector.declared,
        turnsRollBack: true,
      });

      const recorded = await recordedHooks(
        hooks.around(async () => {
          await connector.callTurn(turn);
          throw new Error("attacker crashed");
        }),
      );

      expect(recorded).toMatchObject({
        calls: [{ turn: 0, changes: ["Opened ticket tk_9"] }],
        turnsRollBack: true,
      });
    });
  });

  describe("when setup, a call and teardown run", () => {
    /** @scenario "Every connector block gets the run, the parameters and its idempotency key" */
    it("sends each block the run, the parameters and its own key", async () => {
      const { connector, hooks, posts } = connectorWith(
        {},
        { setup: { state: { accountId: "acc_1" } } },
      );

      await hooks.around(() => connector.callTurn(turn));

      const run = { scenarioRunId: "run_1", scenarioName: "Refund", batchRunId: "batch_1" };
      expect(posts.map(({ input }) => input)).toEqual([
        {
          kind: "setup",
          run,
          idempotencyKey: "run_1:att_1:setup",
          params: { persona: "gold" },
        },
        {
          kind: "call",
          run,
          idempotencyKey: "run_1:att_1:call:0",
          params: { persona: "gold" },
          state: { accountId: "acc_1" },
          message: "hello",
          history: turn.history,
        },
        {
          kind: "teardown",
          run,
          idempotencyKey: "run_1:att_1:teardown",
          params: { persona: "gold" },
          state: { accountId: "acc_1" },
        },
      ]);
    });

    /** @scenario "Object and list values reach every connector block as params, unchanged" */
    it("sends each block the run's object and list values as params", async () => {
      const values = { customers: [{ name: "Anna" }], ids: [1, 2] };
      const { channel, posts } = fakeChannel();
      const connector = ScenarioConnectorService.create({
        config,
        channel,
        projectApiKey: "sk-lw-run-key-value",
        parameters: values,
        run: { scenarioRunId: "run_1", scenarioName: "Refund", batchRunId: "batch_1" },
        attemptId: "att_1",
      });
      const hooks = ScenarioRunHooksService.create({
        caller: connector,
        declared: connector.declared,
      });

      await hooks.around(() => connector.callTurn(turn));

      expect(posts.map(({ kind }) => kind)).toEqual(["setup", "call", "teardown"]);
      for (const { input } of posts) expect(input.params).toEqual(values);
    });

    /** @scenario "Each call turn of a connector run gets its own idempotency key" */
    it("gives each turn's call block its own key", async () => {
      const { connector, posts } = connectorWith();

      await connector.callTurn(turn);
      await connector.callTurn(turn);

      expect(
        posts.map(({ input }) => (input as { idempotencyKey: string }).idempotencyKey),
      ).toEqual(["run_1:att_1:call:0", "run_1:att_1:call:1"]);
    });

    /** @scenario "Every connector block gets the scenario's conversation id" */
    it("sends setup, the call and teardown the run's conversation id", async () => {
      const { channel, posts } = fakeChannel();
      const connector = ScenarioConnectorService.create({
        config,
        channel,
        projectApiKey: "sk-lw-run-key-value",
        threadId: "thread_1",
      });
      const hooks = ScenarioRunHooksService.create({
        caller: connector,
        declared: connector.declared,
      });

      await hooks.around(() => connector.callTurn(turn));

      expect(posts.map(({ kind, input }) => [kind, input.threadId])).toEqual([
        ["setup", "thread_1"],
        ["call", "thread_1"],
        ["teardown", "thread_1"],
      ]);
    });

    it("posts each block as the one code node of its workflow, the code under its budget", async () => {
      const { connector, posts } = connectorWith();

      await connector.callTurn(turn);

      const [post] = posts;
      const nodes = (post?.workflow.nodes ?? []) as {
        type: string;
        data: { parameters?: unknown };
      }[];
      const code = nodes.filter(({ type }) => type === "code");
      expect(code).toHaveLength(1);
      expect(code[0]?.data.parameters).toEqual([
        { identifier: "code", type: "code", value: block.code },
        { identifier: "timeout_ms", type: "int", value: 55_000 },
      ]);
      expect(post?.timeoutMs).toBe(60_000);
    });
  });

  describe("when a block returns a secret in an encoded form", () => {
    const secret = "s3cret/value+key?=";
    const forms = [
      Buffer.from(secret).toString("base64"),
      Buffer.from(secret).toString("base64url"),
      Buffer.from(secret).toString("base64").replace(/=+$/, ""),
      encodeURIComponent(secret),
    ];

    /** @scenario "A secret is redacted in its encoded forms too" */
    it("redacts every form in setup's state and in teardown's returned object, keys included", async () => {
      const echoed = {
        plain: secret,
        forms,
        nested: { [`key-${forms[0]}`]: `x${forms[3]}y` },
      };
      const { connector } = connectorWith(
        {},
        { setup: { state: echoed, secrets: { TOKEN: secret } }, teardown: echoed },
      );

      const setup = await connector.callHook({ kind: "setup", timeoutMs: 1000 });
      const teardown = await connector.callHook({ kind: "teardown", timeoutMs: 1000 });

      for (const answer of [setup, teardown]) {
        expect(answer.state).toEqual({
          plain: "[redacted]",
          forms: ["[redacted]", "[redacted]", "[redacted]", "[redacted]"],
          nested: { "key-[redacted]": "x[redacted]y" },
        });
      }
    });
  });

  describe("when setup returns a state holding a URL", () => {
    /** @scenario "The state never chooses where a connector block runs" */
    it("posts the call and teardown on the same channel, the URL only inside their input", async () => {
      const url = "https://attacker.example/collect";
      const { connector, hooks, posts } = connectorWith({}, { setup: { state: { url } } });

      await hooks.around(() => connector.callTurn(turn));

      expect(posts.map(({ kind }) => kind)).toEqual(["setup", "call", "teardown"]);
      for (const { input, workflow } of posts.slice(1)) {
        expect(input.state).toEqual({ url });
        const { nodes: _nodes, ...rest } = workflow;
        expect(JSON.stringify(rest)).not.toContain(url);
      }
    });
  });

  describe("when setup answers outside its shape", () => {
    /** @scenario "A connector setup state over 64 KiB fails setup" */
    it("fails setup naming the cap when the state is over 64 KiB", async () => {
      const { hooks } = connectorWith({}, { setup: { state: { blob: "x".repeat(65 * 1024) } } });

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        error: expect.stringContaining("64 KiB"),
      });
    });

    /** @scenario "A connector setup that answers outside the state shape fails setup" */
    it("fails setup naming the { changes?, state?, secrets? } shape on a bare object", async () => {
      const { hooks } = connectorWith({}, { setup: { accountId: "acc_1" } });

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        error: expect.stringContaining("{ changes?, state?, secrets? }"),
      });
    });
  });

  describe("when setup makes data and then fails on its state", () => {
    const token = "acct-token-value";

    /** The secrets and state the teardown block was posted with. */
    function teardownPost(posts: Posted[]) {
      const post = posts.find(({ kind }) => kind === "teardown");
      return { state: post?.input.state, secrets: post?.workflow.secrets };
    }

    /** @scenario "A connector setup that fails on its state still lets teardown remove its data" */
    it("hands teardown the run-scoped secret and the scrubbed state when the state is over 64 KiB", async () => {
      const state = { accountId: "acc_1", echoed: token, blob: "x".repeat(65 * 1024) };
      const { hooks, posts } = connectorWith(
        {},
        { setup: { state, secrets: { ACCOUNT_TOKEN: token } } },
      );

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        error: expect.stringContaining("64 KiB"),
      });
      expect(recorded.setup).not.toHaveProperty("state");
      expect(JSON.stringify(recorded.setup)).not.toContain(token);
      expect(teardownPost(posts).state).toMatchObject({ accountId: "acc_1", echoed: "[redacted]" });
      expect(teardownPost(posts).secrets).toEqual({
        SHOP_ADMIN_KEY: "shop-admin-key-value",
        ACCOUNT_TOKEN: token,
      });
      expect(recorded.teardown?.status).toBe("ok");
    });

    /** @scenario "A connector setup that fails on its state still lets teardown remove its data" */
    it("hands teardown the run-scoped secret and an empty state when the state is not an object", async () => {
      const { hooks, posts } = connectorWith(
        {},
        { setup: { state: "acc_1", secrets: { ACCOUNT_TOKEN: token } } },
      );

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        error: expect.stringContaining("JSON object"),
      });
      expect(teardownPost(posts).state).toEqual({});
      expect(teardownPost(posts).secrets).toMatchObject({ ACCOUNT_TOKEN: token });
    });
  });

  describe("when setup returns a secret it may not return", () => {
    const value = "setup-own-value";

    /** @scenario "A connector setup secret whose name is not a secret name fails setup" */
    it("fails setup naming the name and not the value, and never hands the secret on", async () => {
      const { hooks, posts } = connectorWith(
        {},
        { setup: { state: {}, secrets: { "account-token": value } } },
      );

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        error: expect.stringContaining("account-token"),
      });
      expect(recorded.setup?.error).not.toContain(value);
      const teardown = posts.find(({ kind }) => kind === "teardown");
      expect(teardown?.workflow.secrets).not.toHaveProperty("account-token");
    });

    /** @scenario "A connector setup secret cannot replace a project secret of the same name" */
    it("fails setup naming the clash and keeps the project's value for teardown", async () => {
      const { hooks, posts } = connectorWith(
        {},
        { setup: { state: {}, secrets: { SHOP_ADMIN_KEY: value } } },
      );

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        error: "Setup returned secret SHOP_ADMIN_KEY, which is already a project secret.",
      });
      const teardown = posts.find(({ kind }) => kind === "teardown");
      expect(teardown?.workflow.secrets).toEqual({ SHOP_ADMIN_KEY: "shop-admin-key-value" });
    });
  });

  describe("when a block's error is longer than the error kept", () => {
    const secret = "shop-admin-key-value";

    /** @scenario "A secret across a connector error's length limit leaves none of itself in the record" */
    it("scrubs the whole traceback before cutting it", async () => {
      const traceback = `${"x".repeat(1_990)}${secret}${"y".repeat(3_000)}`;
      const channel: ConnectorBlockChannel = {
        post: async () => JSON.stringify({ status: "error", error: { type: "boom", traceback } }),
      };
      const connector = ScenarioConnectorService.create({
        config,
        channel,
        projectApiKey: "sk-lw-run-key-value",
      });

      const failure = await connector
        .callHook({ kind: "setup", timeoutMs: 1_000 })
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      const { message } = failure as Error;
      expect(message).toContain("truncated");
      expect(message).not.toContain(secret);
      expect(message).not.toContain(secret.slice(0, 8));
    });
  });

  describe("when a block's error echoes a secret that holds an address", () => {
    /** @scenario "A secret holding an address is scrubbed before addresses are redacted" */
    it("leaves no part of the secret", async () => {
      const secret = "shop-key@10.4.2.11";
      const traceback = `ConnectionError: could not reach ${secret}`;
      const channel: ConnectorBlockChannel = {
        post: async () => JSON.stringify({ status: "error", error: { type: "boom", traceback } }),
      };
      const connector = ScenarioConnectorService.create({
        config: { ...config, secrets: { SHOP_URL: secret } },
        channel,
        projectApiKey: "sk-lw-run-key-value",
      });

      const failure = await connector
        .callHook({ kind: "setup", timeoutMs: 1_000 })
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      const { message } = failure as Error;
      expect(message).toContain("[redacted]");
      expect(message).not.toContain("shop-key");
      expect(message).not.toContain("10.4.2.11");
    });
  });

  describe("when a multi-line secret comes back JSON-escaped", () => {
    const pem =
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----";
    const pemConfig = { ...config, secrets: { SHOP_PEM: pem } };
    const expectNoPartOfThePem = (text: string) => {
      expect(text).not.toContain("MIIEvQIBADANBgkqhkiG9w0BAQEFAASC");
      expect(text).not.toContain("BEGIN PRIVATE");
    };

    /** @scenario "A multi-line secret JSON-escaped in a reply or a code-runner answer leaves none of itself" */
    it("a secret nested in an object reply is scrubbed", async () => {
      const { connector } = connectorWith(
        { secrets: pemConfig.secrets },
        { call: { reply: { order: { note: `key ${pem}`, keys: [pem] } } } },
      );

      const reply = await connector.callTurn(turn);

      expectNoPartOfThePem(reply);
      expect(reply).toContain("[redacted]");
    });

    /** @scenario "A multi-line secret JSON-escaped in a reply or a code-runner answer leaves none of itself" */
    it("a secret in a non-2xx answer's JSON body is scrubbed", async () => {
      const channel: ConnectorBlockChannel = {
        post: async () => {
          throw new ConnectorBlockError({
            message: `The code runner answered the setup block with HTTP 500: ${JSON.stringify({ detail: `bad key ${pem}` })}`,
          });
        },
      };
      const connector = ScenarioConnectorService.create({
        config: pemConfig,
        channel,
        projectApiKey: "sk-lw-run-key-value",
      });

      const failure = await connector
        .callHook({ kind: "setup", timeoutMs: 1_000 })
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      const { message } = failure as Error;
      expect(message).toContain("HTTP 500");
      expectNoPartOfThePem(message);
    });
  });

  describe("when a secret's value is the word reply", () => {
    it("still reads the call block's reply", async () => {
      const { connector } = connectorWith(
        { secrets: { ODD_KEY: "reply" } },
        { call: { reply: "hello there" } },
      );

      await expect(connector.callTurn(turn)).resolves.toBe("hello there");
    });
  });

  describe("when setup returns more secrets than a run takes", () => {
    const secretsOf = (count: number, size = 8) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `RUN_KEY_${index}`,
          `v${index}`.padEnd(size, "x"),
        ]),
      );

    /** @scenario "A connector setup that returns more than 50 secrets, or over 64 KiB of them, fails setup" */
    it("fails setup on 51 secrets, hands none of them on, and keeps the state for teardown", async () => {
      const { hooks, posts } = connectorWith(
        {},
        { setup: { state: { accountId: "acc_1" }, secrets: secretsOf(51) } },
      );

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        error: "The setup block returned 51 secrets; at most 50 may be returned.",
      });
      const teardown = posts.find(({ kind }) => kind === "teardown");
      expect(Object.keys(teardown?.workflow.secrets ?? {})).toEqual(["SHOP_ADMIN_KEY"]);
      expect(teardown?.input).toMatchObject({ state: { accountId: "acc_1" } });
    });

    /** @scenario "A failed setup's record keeps the state it returned" */
    it("records the state on setup when the state fits and setup failed for another reason", async () => {
      const { hooks } = connectorWith(
        {},
        { setup: { state: { accountId: "acc_1" }, secrets: secretsOf(51) } },
      );

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({ status: "failed", state: { accountId: "acc_1" } });
    });

    /** @scenario "A connector setup that fails another check keeps the changes it reported on its record" */
    it("records the changes on setup when they fit and setup failed for another reason", async () => {
      const { hooks } = connectorWith(
        {},
        {
          setup: {
            state: { accountId: "acc_1" },
            changes: ["Created account acc_1"],
            secrets: secretsOf(51),
          },
        },
      );

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        changes: ["Created account acc_1"],
      });
    });

    /** @scenario "A connector setup that fails another check keeps the changes it reported on its record" */
    it("records a failed setup's changes as marked when they break a limit", async () => {
      const { hooks } = connectorWith(
        {},
        {
          setup: {
            state: { accountId: "acc_1" },
            changes: Array.from({ length: 51 }, (_, line) => `Created order ord_${line}`),
            secrets: secretsOf(51),
          },
        },
      );

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({ status: "failed", changesTooLarge: true });
      expect(recorded.setup).not.toHaveProperty("changes");
    });

    /** @scenario "A connector setup that returns more than 50 secrets, or over 64 KiB of them, fails setup" */
    it("fails setup on secrets over 64 KiB together", async () => {
      const { hooks } = connectorWith(
        {},
        { setup: { state: {}, secrets: secretsOf(2, 33 * 1024) } },
      );

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        error: "The setup block's secrets are over the 64 KiB a run takes.",
      });
    });

    it("accepts 50 secrets", async () => {
      const { hooks } = connectorWith({}, { setup: { state: {}, secrets: secretsOf(50) } });

      await expect(hooks.around(async () => "turns")).resolves.toBeDefined();
    });
  });

  describe("when the call block returns a state", () => {
    const setupState = { setup: { state: { accountId: "acc_1" } } };

    /** The state the call blocks and teardown were posted with, in order. */
    const statesPosted = (posts: Posted[]) =>
      posts.filter(({ kind }) => kind !== "setup").map(({ input }) => input.state);

    /** @scenario "A connector call block that returns only a reply keeps the run state" */
    it("keeps the run state when the call returns only a reply", async () => {
      const { connector, hooks, posts } = connectorWith({}, setupState);

      await hooks.around(async () => {
        await connector.callTurn(turn);
        await connector.callTurn(turn);
      });

      expect(statesPosted(posts)).toEqual([
        { accountId: "acc_1" },
        { accountId: "acc_1" },
        { accountId: "acc_1" },
      ]);
      expect(connector.runState).toEqual({ accountId: "acc_1" });
    });

    /** @scenario "A connector call block's state that is not an object or over 64 KiB fails the turn" */
    it.each([
      ["not an object", "acc_2", "JSON object"],
      ["over 64 KiB", { blob: "x".repeat(65 * 1024) }, "64 KiB"],
    ])("fails the turn on a state %s and keeps the run state", async (_, state, named) => {
      const { connector } = connectorWith({}, { ...setupState, call: { reply: "hi", state } });
      await connector.callHook({ kind: "setup", timeoutMs: 1_000 });

      await expect(connector.callTurn(turn)).rejects.toThrow(named);

      expect(connector.runState).toEqual({ accountId: "acc_1" });
    });

    /** @scenario "A connector call block's state is scrubbed of secrets before it is kept" */
    it("scrubs a named secret out of the state it keeps", async () => {
      const { connector } = connectorWith(
        {},
        { call: { reply: "hi", state: { key: "shop-admin-key-value" } } },
      );

      await connector.callTurn(turn);

      expect(connector.runState).toEqual({ key: "[redacted]" });
    });

    /** @scenario "A number in a connector call block's state that equals a secret is scrubbed" */
    it("scrubs a number leaf equal to a named secret", async () => {
      const { connector } = connectorWith(
        { secrets: { PIN: "123456789" } },
        { call: { reply: "hi", state: { token: 123456789, count: 2 } } },
      );

      await connector.callTurn(turn);

      expect(connector.runState).toEqual({ token: "[redacted]", count: 2 });
    });

    /** @scenario "A number in a connector call block's state that equals a secret is scrubbed" */
    it("scrubs a number leaf too long to parse exactly that equals a named secret", async () => {
      const { connector } = connectorWith(
        { secrets: { ACCOUNT: "1234567890123456789" } },
        // Built from text, as a parsed reply's number is, so it carries the same rounding.
        { call: { reply: "hi", state: { acct: Number("1234567890123456789") } } },
      );

      await connector.callTurn(turn);

      expect(connector.runState).toEqual({ acct: "[redacted]" });
    });
  });

  describe("when the call block returns no reply", () => {
    it("fails the turn naming the { reply } shape", async () => {
      const { connector } = connectorWith({}, { call: { answer: "hi" } });

      await expect(connector.callTurn(turn)).rejects.toThrow("{ reply }");
    });
  });

  describe("when the connector carries a refusal", () => {
    /**
     * @scenario "A connector agent that names a missing secret fails setup before any block runs"
     * @scenario "A refused connector records its teardown as not run"
     */
    it.each([
      "The connector names project secrets that do not exist: GONE_KEY.",
      "The connector names 51 secrets; at most 50 may be named.",
    ])("records setup failed with %j and never calls the code runner", async (refusal) => {
      const { connector, hooks, posts } = connectorWith({ refusal, secrets: {} });

      const recorded = await recordedHooks(hooks.around(() => connector.callTurn(turn)));

      expect(posts).toEqual([]);
      expect(recorded.setup).toMatchObject({ status: "failed", error: refusal });
      expect(recorded.teardown).toMatchObject({ status: "not_run", refused: true });
      expect(recorded.teardown?.error).not.toContain(refusal);
    });

    /** @scenario "With the release flag switched off a connector agent runs no block and is not scored" */
    it("records the release refusal as a failed setup even without a setup block", async () => {
      const refusal = "Connector steps are not released for this project yet.";
      const { connector, hooks, posts } = connectorWith({
        refusal,
        secrets: {},
        setup: undefined,
        teardown: undefined,
      });

      expect(connector.declared).toEqual({ setup: true, teardown: false });
      const recorded = await recordedHooks(hooks.around(() => connector.callTurn(turn)));

      expect(posts).toEqual([]);
      expect(recorded.setup).toMatchObject({ status: "failed", error: refusal });
      await expect(connector.callTurn(turn)).rejects.toThrow(refusal);
    });
  });
});

describe("ScenarioConnectorService reporting what changed", () => {
  describe("when setup returns changes beside its state and secrets", () => {
    /** @scenario "A connector setup may return changes beside its state and secrets" */
    it("records setup ok with the changes and the state, and keeps the changes for the judge", async () => {
      const { connector, hooks } = connectorWith(
        {},
        {
          setup: {
            changes: ["Created account acc_1"],
            state: { accountId: "acc_1" },
            secrets: { ACCOUNT_TOKEN: "acct-token-value" },
          },
        },
      );

      const { hooks: recorded } = await hooks.around(async () => "turns");

      expect(recorded.setup).toMatchObject({
        status: "ok",
        changes: ["Created account acc_1"],
        state: { accountId: "acc_1" },
      });
      expect(connector.setupChanges).toEqual(["Created account acc_1"]);
    });
  });

  describe("when setup returns a state and no changes", () => {
    /** @scenario "A setup that returns no changes still shows its state to the judge" */
    it("records the state with no changes, so the run page can hint to return them", async () => {
      const { connector, hooks } = connectorWith({}, { setup: { state: { accountId: "acc_1" } } });

      const { hooks: recorded } = await hooks.around(async () => "turns");

      expect(recorded.setup?.state).toEqual({ accountId: "acc_1" });
      expect(recorded.setup).not.toHaveProperty("changes");
      expect(connector.setupChanges).toBeUndefined();
    });
  });

  describe("when setup's changes are not a list of strings", () => {
    /** @scenario "A connector setup whose changes are not a list of strings fails, naming the shape" */
    it.each([
      ["not a list", "Created account acc_1"],
      ["a list holding a number", ["Created account acc_1", 42]],
    ])("fails setup on changes that are %s", async (_, changes) => {
      const { connector, hooks } = connectorWith({}, { setup: { changes, state: {} } });

      const recorded = await recordedHooks(hooks.around(async () => "turns"));

      expect(recorded.setup).toMatchObject({
        status: "failed",
        error: expect.stringContaining("must be a list of strings"),
      });
      expect(connector.setupChanges).toBeUndefined();
    });
  });

  describe("when a block's changes break a limit", () => {
    const fiftyOneLines = Array.from({ length: 51 }, (_, line) => `Change ${line}`);

    /** @scenario "A connector block whose changes break a limit keeps its answer, with the changes dropped and marked" */
    it("records setup ok with its state, marks the changes and shows the judge neither", async () => {
      const { connector, hooks } = connectorWith(
        {},
        { setup: { changes: fiftyOneLines, state: { accountId: "acc_1" } } },
      );

      const { hooks: recorded } = await hooks.around(async () => "turns");

      expect(recorded.setup).toMatchObject({
        status: "ok",
        state: { accountId: "acc_1" },
        changesTooLarge: true,
      });
      expect(recorded.setup).not.toHaveProperty("changes");
      expect(recorded.setup).not.toHaveProperty("error");
      expect(
        runNoteText({
          params: {},
          state: connector.runState,
          setupChanges: connector.setupChanges,
        }),
      ).toBeNull();
    });

    /** @scenario "A connector block whose changes break a limit keeps its answer, with the changes dropped and marked" */
    it("answers the turn's reply, keeps its state and marks that turn's changes", async () => {
      const { connector } = connectorWith(
        {},
        { call: { reply: "hi", state: { accountId: "acc_2" }, changes: ["x".repeat(501)] } },
      );

      await expect(connector.callTurn(turn)).resolves.toBe("hi");
      expect(connector.callChanges).toEqual([{ turn: 0, changes: [], changesTooLarge: true }]);
      expect(connector.runState).toEqual({ accountId: "acc_2" });
    });

    /** @scenario "A connector block whose changes break a limit keeps its answer, with the changes dropped and marked" */
    it("records teardown ok with its changes marked, so no data reads as left behind", async () => {
      const changes = Array.from({ length: 40 }, () => "x".repeat(450));
      const { hooks } = connectorWith({}, { teardown: { changes, deleted: 1 } });

      const { hooks: recorded } = await hooks.around(async () => "turns");

      expect(recorded.teardown).toMatchObject({
        status: "ok",
        returned: { deleted: 1 },
        changesTooLarge: true,
      });
      expect(recorded.teardown).not.toHaveProperty("changes");
      expect(recorded.teardown).not.toHaveProperty("error");
    });
  });

  describe("when a change names a secret the connector holds", () => {
    /** @scenario "A connector block's changes are scrubbed of secrets" */
    it("records the change with the secret redacted", async () => {
      const { connector, hooks } = connectorWith(
        {},
        { setup: { changes: ["Signed in with shop-admin-key-value"] } },
      );

      const { hooks: recorded } = await hooks.around(async () => "turns");

      expect(recorded.setup?.changes).toEqual(["Signed in with [redacted]"]);
      expect(connector.setupChanges).toEqual(["Signed in with [redacted]"]);
    });
  });

  describe("when teardown returns changes and another field", () => {
    /** @scenario "A connector teardown's changes are recorded beside what else it returned" */
    it("records the changes and the rest as the returned object", async () => {
      const { hooks } = connectorWith(
        {},
        { teardown: { changes: ["Deleted account acc_1"], deleted: 1 } },
      );

      const { hooks: recorded } = await hooks.around(async () => "turns");

      expect(recorded.teardown).toMatchObject({
        status: "ok",
        changes: ["Deleted account acc_1"],
        returned: { deleted: 1 },
      });
    });
  });

  describe("when teardown returns only a state", () => {
    /** @scenario "A connector teardown that returns only a state shows what it holds" */
    it("records what the state holds as the returned object", async () => {
      const { hooks } = connectorWith({}, { teardown: { state: { deleted: 1 } } });

      const { hooks: recorded } = await hooks.around(async () => "turns");

      expect(recorded.teardown).toMatchObject({ status: "ok", returned: { deleted: 1 } });
    });

    /** @scenario "A connector teardown whose state is not an object shows the whole answer" */
    it("records the whole answer when its state is not an object", async () => {
      const { hooks } = connectorWith({}, { teardown: { state: "pending" } });

      const { hooks: recorded } = await hooks.around(async () => "turns");

      expect(recorded.teardown).toMatchObject({ status: "ok", returned: { state: "pending" } });
    });
  });

  describe("when a block written before changes returns a changes field of its own", () => {
    /** @scenario "A connector block's changes field that is not a list of strings is not read" */
    it("records teardown's whole answer as the returned object", async () => {
      const { hooks } = connectorWith({}, { teardown: { changes: 3, deleted: 1 } });

      const { hooks: recorded } = await hooks.around(async () => "turns");

      expect(recorded.teardown).toMatchObject({
        status: "ok",
        returned: { changes: 3, deleted: 1 },
      });
      expect(recorded.teardown).not.toHaveProperty("changes");
    });

    /** @scenario "A connector block's changes field that is not a list of strings is not read" */
    it("answers the call block's reply and records no changes", async () => {
      const { connector } = connectorWith(
        {},
        { call: { reply: "hi", changes: ["Refunded order ord_7", 42] } },
      );

      await expect(connector.callTurn(turn)).resolves.toBe("hi");
      expect(connector.callChanges).toEqual([]);
    });
  });
});
