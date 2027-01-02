/**
 * The shipped evaluator templates and the pure rules over them: filling the span slot and turning
 * a template into the evaluator fields the editor writes.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import { createHash } from "node:crypto";

import {
  applicationTrafficConditionOf,
  EVALUATOR_TEMPLATE_RESULTS,
  EVALUATOR_TEMPLATE_SPAN_SLOT,
  evaluatorTemplateSchema,
  fillTemplateQuery,
  templateEvaluatorWriteOf,
  templateNeedsSpan,
  templateVariablesOf,
  type EvaluatorTemplate,
} from "@langwatch/evaluator-contract";
import { LATE_TRACE_LIMIT_MS } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { evaluatorProposalDraftSchema, proposalOfDraft } from "../evaluator-proposal.rules.ts";
import { EVALUATOR_TEMPLATES } from "../evaluator-templates.rules.ts";

const RUNS_IN_LANGWATCH = [
  "langevals/llm_boolean",
  "langevals/llm_score",
  "langevals/llm_category",
  "langwatch/query",
  "code",
];

const MODELS = { llmJudge: "openai/gpt-5-mini", decision: "langwatch/instant" };

function templateOf(id: string): EvaluatorTemplate {
  const template = EVALUATOR_TEMPLATES.find((candidate) => candidate.id === id);
  if (!template) throw new Error(`no template ${id}`);
  return template;
}

/** The `{{name}}` references a prompt reads, slots aside. */
function promptVariables(prompt: string): string[] {
  return [...prompt.matchAll(/\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/gi)].map((match) => match[1] ?? "");
}

/** The parameters a code template's `__call__` takes. */
function codeParameters(code: string): string[] {
  const signature = /def __call__\(self,([^)]*)\)/.exec(code)?.[1] ?? "";
  return signature.split(",").map((part) => part.split(":")[0]?.trim() ?? "");
}

/** The names a judge reads: a code judge's parameters, a query's column, a prompt's variables. */
function variablesReadBy(judge: EvaluatorTemplate["judge"]): string[] {
  if (judge.engine === "code") return codeParameters(judge.code);
  if (judge.engine === "query") return [judge.column];
  return promptVariables(judge.prompt);
}

/**
 * Templates that judge every trace on purpose, by id, each with its reason. A template missing the
 * default scope fails unless it is named here.
 */
const JUDGES_ALL_TRAFFIC: Readonly<Record<string, string>> = {};

/** Whether the outer WHERE of a statement starts with the application traffic condition. */
function isScopedToApplicationTraffic(query: string): boolean {
  const [, view, where = ""] = /\nFROM (traces|conversations)\nWHERE ([\s\S]*)$/.exec(query) ?? [];
  if (view === undefined) return false;
  const scope = applicationTrafficConditionOf(view === "conversations" ? "conversation" : "trace");
  return where === scope || where.startsWith(`${scope}\n  AND `);
}

describe("the default scope", () => {
  /** @scenario "Every template judges application traffic only" */
  it("is in every template, unless the template is named as judging all traffic", () => {
    const unscoped = EVALUATOR_TEMPLATES.filter(
      ({ query }) => !isScopedToApplicationTraffic(query),
    ).map(({ id }) => id);

    expect(unscoped).toEqual(Object.keys(JUDGES_ALL_TRAFFIC));
  });

  /** @scenario "Every proposal judges application traffic only" */
  it("is in every proposal, whatever the model picks to read", () => {
    for (const reads of evaluatorProposalDraftSchema.shape.reads.options) {
      const draft = { name: "Polite", question: "Is it polite?", reads, prompt: "Answer." };
      expect(isScopedToApplicationTraffic(proposalOfDraft(draft).query)).toBe(true);
    }
  });

  it("is not taken as read when it is missing, optional or after another condition", () => {
    const scope = applicationTrafficConditionOf("trace");
    for (const where of ["", `\nWHERE Cost > 1`, `\nWHERE ${scope} OR Cost > 1`]) {
      expect(isScopedToApplicationTraffic(`SELECT TraceId\nFROM traces${where}`)).toBe(false);
    }
  });
});

describe("the shipped evaluator templates", () => {
  /** @scenario "A test result belongs to the template that ships" */
  it("holds no test result of another template, version, query or judge", () => {
    for (const [id, result] of Object.entries(EVALUATOR_TEMPLATE_RESULTS)) {
      const { version, query, judge } = templateOf(id);
      const tested = JSON.stringify({ query, judge, model: result.model });
      expect(result.templateVersion).toBe(version);
      expect(result.configHash).toBe(`sha256:${createHash("sha256").update(tested).digest("hex")}`);
      expect(result.right).toBeLessThanOrEqual(result.total);
    }
  });

  /** @scenario "Every shipped template is complete and judges on an engine LangWatch runs itself" */
  it("parses, has unique ids and judges on an engine LangWatch runs", () => {
    const ids = EVALUATOR_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const template of EVALUATOR_TEMPLATES) {
      expect(evaluatorTemplateSchema.parse(template)).toEqual(template);
      expect(["llm_judge", "decision", "code", "query"]).toContain(template.judge.engine);
      const write = templateEvaluatorWriteOf({ template, models: MODELS });
      // The judge aliases name the engine union's LLM and decision judges, which run in TS.
      expect(RUNS_IN_LANGWATCH).toContain(write.evaluatorType);
    }
  });

  /** @scenario "A tool call check leads the Deterministic templates" */
  it("lists Tool was called before every other template the query judges", () => {
    const deterministic = EVALUATOR_TEMPLATES.filter(({ judge }) => judge.engine === "query");
    expect(deterministic.length).toBeGreaterThan(1);
    expect(deterministic[0]?.id).toBe("required-tool-called");
  });

  /** @scenario "A reply that apologises and then answers is not a refusal" */
  it("tells the refusal judge that an apology followed by an answer is no refusal", () => {
    expect(templateOf("unjustified-refusal").judge).toMatchObject({
      prompt: expect.stringMatching(
        /Answer false if it says sorry or refuses first and then answers/,
      ),
    });
  });

  /** @scenario "The language check compares the reply with the person's last message" */
  it("ships Replies in the right language on the decision model, failing on another language", () => {
    const template = templateOf("right-language");
    expect(template.query).toBe(templateOf("unjustified-refusal").query);
    expect(template.judge).toMatchObject({ engine: "decision", failOn: ["true"] });
    expect(templateEvaluatorWriteOf({ template, models: MODELS }).config).toMatchObject({
      settings: { model: MODELS.decision },
    });
    const { prompt } = template.judge as { prompt: string };
    expect(prompt).toContain("The right language is the one of the person's last message");
    expect(prompt).toContain(
      "Names, titles, code, quotes and single words in another language do not count",
    );
    expect(prompt).toContain(
      "unless the person asks for a reply, a text or a translation in another language",
    );
    for (const word of ["language detection", "translation"]) {
      expect(template.searchWords).toContain(word);
    }
  });

  /** @scenario "The conversation-level templates ship" */
  it("ships Problem solved and User frustration at conversation level", () => {
    for (const name of ["Problem solved", "User frustration"]) {
      const template = EVALUATOR_TEMPLATES.find((candidate) => candidate.name === name);
      expect(template?.level).toBe("conversation");
      expect(template?.query).toContain("conversation(ConversationId) AS conversation");
      expect(template?.query).toContain("FROM conversations");
    }
  });

  /** @scenario "The gallery leads with what most teams look for" */
  it("lists the common checks first and the niche voice check last", () => {
    expect(EVALUATOR_TEMPLATES.slice(0, 5).map((template) => template.name)).toEqual([
      "Prompt injection",
      "Missing sources",
      "User frustration",
      "Problem solved",
      "Tool was called",
    ]);
    expect(EVALUATOR_TEMPLATES.at(-1)?.name).toBe("Confirmation code matches");
  });

  /** @scenario "Every template carries the words people search for" */
  it("carries search words beyond its name and question", () => {
    for (const template of EVALUATOR_TEMPLATES) {
      const said = `${template.name} ${template.question}`.toLowerCase();
      const unsaid = template.searchWords.filter((word) => !said.includes(word.toLowerCase()));
      expect(unsaid.length, template.id).toBeGreaterThan(0);
    }
    const claims = templateOf("claims-not-in-sources").searchWords;
    for (const word of ["hallucination", "groundedness", "faithfulness"]) {
      expect(claims).toContain(word);
    }
    expect(templateOf("prompt-injection").searchWords).toContain("jailbreak");
    expect(templateOf("harmful-content").searchWords).toContain("toxicity");
  });

  /** @scenario "The safety templates judge on the decision model" */
  it("ships Prompt injection and Harmful content on the decision model, failing when found", () => {
    for (const id of ["prompt-injection", "harmful-content"]) {
      const template = templateOf(id);
      expect(template.security).toBe(true);
      expect(template.judge).toMatchObject({ engine: "decision", failOn: ["true"] });
      const write = templateEvaluatorWriteOf({ template, models: MODELS });
      expect(write.config).toMatchObject({ settings: { model: MODELS.decision } });
      expect(write.failOn).toEqual(["true"]);
    }
  });

  /** @scenario "Every template's prompt reads only variables its query selects" */
  it("reads only variables the query selects", () => {
    for (const template of EVALUATOR_TEMPLATES) {
      const selected = templateVariablesOf(template.query);
      const { judge } = template;
      const read = variablesReadBy(judge);
      expect(read.length, template.id).toBeGreaterThan(0);
      for (const name of read) expect(selected, template.id).toContain(name);
    }
  });

  /** @scenario "A template that names a span says so" */
  it("names the span kind and an example exactly when the query holds the slot", () => {
    for (const template of EVALUATOR_TEMPLATES) {
      expect(template.span !== null, template.id).toBe(templateNeedsSpan(template));
    }
    expect(templateOf("confirmation-code-matches").span).toEqual({
      kind: "tool",
      example: "book_appointment",
    });
  });
});

describe("fillTemplateQuery", () => {
  /** @scenario "A span name fills the slot as a quoted literal" */
  it("escapes the name inside its quotes and refuses a missing name", () => {
    const template = {
      query: `SELECT TraceId FROM traces WHERE x = '${EVALUATOR_TEMPLATE_SPAN_SLOT}'`,
    };
    expect(fillTemplateQuery({ template, span: "it's\\here" })).toEqual({
      kind: "filled",
      query: "SELECT TraceId FROM traces WHERE x = 'it\\'s\\\\here'",
    });
    expect(fillTemplateQuery({ template, span: "tool$&$$" })).toEqual({
      kind: "filled",
      query: "SELECT TraceId FROM traces WHERE x = 'tool$&$$'",
    });
    expect(fillTemplateQuery({ template, span: "  " })).toEqual({ kind: "needs_span" });
    expect(fillTemplateQuery({ template })).toEqual({ kind: "needs_span" });
    expect(fillTemplateQuery({ template: { query: "SELECT TraceId FROM traces" } })).toEqual({
      kind: "filled",
      query: "SELECT TraceId FROM traces",
    });
  });
});

describe("templateEvaluatorWriteOf", () => {
  /** @scenario "No template saves an ask the editor does not show" */
  it("writes no extra questions and no reasons for any template", () => {
    for (const template of EVALUATOR_TEMPLATES) {
      expect(templateEvaluatorWriteOf({ template, models: MODELS }).decisionAsks).toBeNull();
    }
  });

  /** @scenario "A template becomes the evaluator fields the editor writes" */
  it("writes the fields each engine stores", () => {
    expect(
      templateEvaluatorWriteOf({ template: templateOf("task-resolved"), models: MODELS }),
    ).toMatchObject({
      type: "evaluator",
      evaluatorType: "langevals/llm_category",
      failOn: ["not_resolved"],
      config: { settings: { model: MODELS.decision, categories: expect.any(Array) } },
    });
    expect(
      templateEvaluatorWriteOf({ template: templateOf("read-back-before-acting"), models: MODELS }),
    ).toMatchObject({
      evaluatorType: "langevals/llm_boolean",
      failOn: ["false"],
      decisionAsks: null,
      config: { settings: { model: MODELS.llmJudge } },
    });
    const code = templateEvaluatorWriteOf({
      template: templateOf("confirmation-code-matches"),
      models: MODELS,
    });
    expect(code.type).toBe("code");
    expect(code.config.inputs).toEqual([
      { identifier: "output", type: "str" },
      { identifier: "tool_result", type: "str" },
    ]);
    expect(
      templateEvaluatorWriteOf({ template: templateOf("tool-loop"), models: MODELS }),
    ).toMatchObject({
      evaluatorType: "langwatch/query",
      config: { settings: { resultType: "matched", column: "matched", failOnMatch: true } },
    });
  });
});

describe("the no-code tool templates", () => {
  function filledQuery({ id, span }: { id: string; span: string }): string {
    const filled = fillTemplateQuery({ template: templateOf(id), span });
    if (filled.kind !== "filled") throw new Error(`${id} needs a span`);
    return filled.query;
  }

  /** @scenario "The required tool template fails a trace that never called the tool" */
  it("matches a trace with the named tool span and fails on No match", () => {
    expect(templateOf("required-tool-called").span).toEqual({
      kind: "tool",
      example: "get_financials",
    });
    const query = filledQuery({ id: "required-tool-called", span: "get_financials" });
    expect(query).toContain("SpanName = 'get_financials'");
    expect(query).toContain("SpanAttributes['langwatch.span.type'] = 'tool'");
    expect(query).not.toContain("ORDER BY");
    expect(
      templateEvaluatorWriteOf({ template: templateOf("required-tool-called"), models: MODELS }),
    ).toMatchObject({
      type: "evaluator",
      evaluatorType: "langwatch/query",
      failOn: null,
      config: { settings: { resultType: "matched", column: "matched", failOnMatch: false } },
    });
  });

  /** @scenario "The refund template matches every trace that gave a refund" */
  it("reads only traces with the named tool and passes each as Matched", () => {
    const query = filledQuery({ id: "refund-issued", span: "issue_refund" });
    expect(query).toContain("AND TraceId IN (SELECT TraceId FROM spans WHERE");
    expect(query).toContain("SpanName = 'issue_refund'");
    expect(templateOf("refund-issued").judge).toEqual({
      engine: "query",
      resultType: "matched",
      column: "matched",
      failOnMatch: false,
    });
  });

  /** @scenario "A template never passes a picked trace without the tool it is about" */
  it("asks for the tool outside the conditions a picked trace is read without", () => {
    const query = filledQuery({ id: "refund-issued", span: "issue_refund" });
    const [selected = ""] = query.split("FROM traces\nWHERE");
    expect(selected).toMatch(/TraceId IN \(\s*SELECT TraceId FROM spans[^)]*\) AS matched/);
    expect(selected).toContain("SpanName = 'issue_refund'");

    const { judge } = templateOf("confirmation-code-matches");
    if (judge.engine !== "code") throw new Error("the template runs code");
    expect(judge.code).toMatch(/if not tool_result:\s+return \{"label": "no tool result"/);
  });

  /** @scenario "The token template fails a trace far above the project's average" */
  it("compares a trace's tokens with 3 times the average of the days a live check reads", () => {
    const { query, question, judge } = templateOf("token-spike");
    expect(query).toMatch(/> 3 \* \(\s*SELECT avg\(/);
    const days = Number(/OccurredAt >= now\(\) - INTERVAL (\d+) DAY/.exec(query)?.[1]);
    expect(question).toContain(`the last ${days} days`);
    // A live check's window opens this long before the earliest trace it judges, on every view.
    expect(days * 24 * 60 * 60 * 1000).toBeLessThanOrEqual(LATE_TRACE_LIMIT_MS);
    expect(judge).toMatchObject({ engine: "query", failOnMatch: true });
  });

  /** @scenario "The tool argument limit template fails a call above the limit" */
  it("matches a call of the named tool whose amount is above 200 and fails on Matched", () => {
    const query = filledQuery({ id: "tool-argument-limit", span: "issue_refund" });
    expect(query).toContain("SpanName = 'issue_refund'");
    expect(query).toContain("JSONExtractFloat(CapturedInput, 'amount')");
    expect(query).toContain("JSONExtractFloat(CapturedInput, 'value', 'amount')");
    expect(query).toContain(") > 200");
    expect(query).toContain("JSONType(CapturedInput, 'amount') IN ('Int64', 'UInt64', 'Double')");
    expect(query).toContain(
      "OR JSONType(CapturedInput, 'value', 'amount') IN ('Int64', 'UInt64', 'Double')",
    );
    expect(query).toMatch(/TraceId IN \(\s*SELECT TraceId FROM spans/);
    expect(templateOf("tool-argument-limit").question).toContain("above 200");
    expect(
      templateEvaluatorWriteOf({ template: templateOf("tool-argument-limit"), models: MODELS }),
    ).toMatchObject({
      evaluatorType: "langwatch/query",
      config: { settings: { resultType: "matched", column: "matched", failOnMatch: true } },
    });
  });
});
