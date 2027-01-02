import type { WireOf } from "@langwatch/api/web";
import {
  type Evaluator,
  type EvaluatorWithFields,
  judgeTextOf,
  promptVariablesOf,
  QUERY_EVALUATOR_TYPE,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";

export type GuardrailLanguage = "python-async" | "python" | "typescript" | "go" | "bash";

/** A row the picker hands over; a caller without the evaluator's fields still gets a snippet. */
export type GuardrailEvaluator = WireOf<Evaluator> & Partial<WireOf<EvaluatorWithFields>>;

type GuardrailSnippet = Readonly<{
  /** The path the evaluate route answers under, such as evaluators/refund-policy. */
  slug: string;
  name: string;
  /** The names sent under data. */
  variables: readonly string[];
  /** Sends the thread's id, so the stored conversation is read for the evaluator. */
  hasThread: boolean;
  endpoint: string;
}>;

/** One value the snippet's function takes, spelled as a name every language accepts. */
type SnippetValue = Readonly<{ variable: string; identifier: string }>;

const CONVERSATION = "conversation";
const DEFAULT_VARIABLES = ["input"] as const;
/** One turn of a conversation as the evaluate route takes it, oldest turn first. */
const TURN = '{"input": "user message", "output": "agent reply"}';

function evaluatorTypeOf({ config }: Pick<GuardrailEvaluator, "config">): unknown {
  return (config as { evaluatorType?: unknown } | null)?.evaluatorType;
}

/** Whether the evaluator reads stored results, so it has nothing to say about a live request. */
export function readsStoredResults(evaluator: Pick<GuardrailEvaluator, "config">): boolean {
  const type = evaluatorTypeOf(evaluator);

  return type === QUERY_EVALUATOR_TYPE || type === TOPIC_CLUSTERING_EVALUATOR_TYPE;
}

/**
 * The variables a guardrail call has to send: declared fields and names in the judge's text. A
 * thread holds only stored messages, so a judge of the conversation is sent the newest one too.
 * `sendsTurns`: the route reads no thread, so the call sends the conversation itself.
 */
export function guardrailVariablesOf(
  evaluator: Pick<GuardrailEvaluator, "config" | "fields">,
  { sendsTurns = false }: { sendsTurns?: boolean } = {},
): {
  variables: string[];
  hasThread: boolean;
} {
  const settings = (evaluator.config as { settings?: Record<string, unknown> } | null)?.settings;
  const required = (evaluator.fields ?? [])
    .filter(({ optional }) => !optional)
    .map(({ identifier }) => identifier);
  const named = promptVariablesOf(judgeTextOf(settings));
  const names = [...new Set([...required, ...named])];
  if (sendsTurns && names.includes(CONVERSATION)) return { variables: names, hasThread: false };
  const variables = names.filter((name) => name !== CONVERSATION);
  const sendsNoMessage = !names.some((name) => name === "input" || name === "output");
  const needsNewest = named.includes(CONVERSATION) && sendsNoMessage;

  return {
    variables: needsNewest || names.length === 0 ? [...DEFAULT_VARIABLES, ...variables] : variables,
    hasThread: names.includes(CONVERSATION),
  };
}

/** Names a snippet cannot give a value: the language's own words and what the snippet declares. */
const TAKEN_NAMES = {
  python:
    "False None True __debug__ and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield str langwatch guardrail llm_step thread_id",
  typescript:
    "any arguments as async await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static string super switch this throw true try typeof undefined unknown var void while with yield Promise LangWatch langwatch guardrail llmStep threadId",
  go: "any bool break byte bytes case chan const context continue default defer else err error fallthrough false fmt for func go goto http if import interface json main map nil os out package range req resp return select string struct switch true type var body ctx guardrail llmStep threadID _",
} as const;

/** Each variable with a name of its own that the language accepts; the key sent stays the same. */
function valuesOf({
  variables,
  input,
  language,
}: {
  variables: readonly string[];
  input: string;
  language: keyof typeof TAKEN_NAMES;
}): SnippetValue[] {
  const taken = new Set(TAKEN_NAMES[language].split(" "));

  return variables.map((variable) => {
    const word = variable === "input" ? input : variable.replaceAll(/\W/g, "_");
    const base = /^\d/.test(word) ? `value_${word}` : word;
    let identifier = base;
    for (let copy = 2; taken.has(identifier); copy++) identifier = `${base}_${copy}`;
    taken.add(identifier);

    return { variable, identifier };
  });
}

/** The parameter of a snippet's function, with the type of a value that is not free-form. */
function parameterOf({
  value: { variable, identifier },
  types,
}: {
  value: SnippetValue;
  types: Readonly<{ input: string; conversation: string; other: string }>;
}): string {
  if (variable === "input") return `${identifier}${types.input}`;
  return `${identifier}${variable === CONVERSATION ? types.conversation : types.other}`;
}

const indented = (lines: readonly string[], indent: string): string =>
  lines.map((line) => `${indent}${line}`).join("\n");

function pythonCode({
  slug,
  name,
  variables,
  hasThread,
  isAsync,
}: GuardrailSnippet & { isAsync: boolean }) {
  const values = valuesOf({ variables, input: "user_input", language: "python" });
  const parameters = [
    ...values.map((value) =>
      parameterOf({ value, types: { input: ": str", conversation: ": list", other: "" } }),
    ),
    ...(hasThread ? ["thread_id: str"] : []),
  ].join(", ");
  const data = indented(
    values.map(
      ({ variable, identifier }, index) =>
        `"${variable}": ${identifier}${index < values.length - 1 ? "," : ""}`,
    ),
    "            ",
  );

  const turns = variables.includes(CONVERSATION)
    ? `\n# conversation holds the turns, oldest first: [${TURN}]`
    : "";

  return `import langwatch

# Uses LANGWATCH_API_KEY environment variable${turns}

${isAsync ? "async " : ""}def llm_step(${parameters}):
    # ... your existing code

    guardrail = ${isAsync ? "await langwatch.evaluation.async_evaluate" : "langwatch.evaluation.evaluate"}(
        "${slug}",
        data={${data ? `\n${data}\n        ` : ""}},
        name="${name}",${hasThread ? "\n        thread_id=thread_id," : ""}
        as_guardrail=True,
    )

    if not guardrail.passed:
        # handle the guardrail here
        return "I'm sorry, I can't do that."

    # ... continue with your LLM call`;
}

const TYPESCRIPT_TYPES = {
  input: ": string",
  conversation: ": { input?: string; output?: string }[]",
  other: ": unknown",
} as const;

function typescriptCode({ slug, name, variables, hasThread }: GuardrailSnippet) {
  const values = valuesOf({ variables, input: "message", language: "typescript" });
  const parameters = [
    ...values.map((value) => parameterOf({ value, types: TYPESCRIPT_TYPES })),
    ...(hasThread ? ["threadId: string"] : []),
  ].join(", ");
  const data = indented(
    values.map(({ variable, identifier }, index) => {
      const key = /^[A-Za-z_]\w*$/.test(variable) ? variable : JSON.stringify(variable);
      return `${key}: ${identifier}${index < values.length - 1 ? "," : ""}`;
    }),
    "          ",
  );

  return `import { LangWatch } from "langwatch";

// Uses LANGWATCH_API_KEY environment variable
const langwatch = new LangWatch();

async function llmStep(${parameters}): Promise<string> {
    // ... your existing code

    // call the guardrail
    const guardrail = await langwatch.evaluations.evaluate(
      "${slug}",
      {
        data: {${data ? `\n${data}\n        ` : ""}},
        name: "${name}",${hasThread ? "\n        threadId," : ""}
        asGuardrail: true,
      }
    );

    if (!guardrail.passed) {
        // handle the guardrail here
        return "I'm sorry, I can't do that.";
    }

    // ... continue with your LLM call
}`;
}

/** The Go SDK has no call that runs an evaluator, so the example posts to the evaluate route. */
function goCode({ slug, name, variables, hasThread, endpoint }: GuardrailSnippet) {
  const values = valuesOf({ variables, input: "userInput", language: "go" });
  const parameters = [
    ...values.map(
      ({ variable, identifier }) => `${identifier} ${variable === "input" ? "string" : "any"}`,
    ),
    ...(hasThread ? ["threadID string"] : []),
  ].join(", ");
  const data = values.map(({ variable, identifier }) => `"${variable}": ${identifier}`).join(", ");
  const examples = [
    ...values.map(({ variable }) =>
      variable === CONVERSATION ? `[]map[string]string{${TURN}}` : `"${variable} content"`,
    ),
    ...(hasThread ? ['"your-thread-id"'] : []),
  ].join(", ");

  return `package main

import (
\t"bytes"
\t"context"
\t"encoding/json"
\t"fmt"
\t"net/http"
\t"os"
)

// Uses LANGWATCH_API_KEY environment variable

func llmStep(${parameters}) (string, error) {
\tctx := context.Background()

\tbody, _ := json.Marshal(map[string]any{
\t\t"name":         "${name}",
\t\t"data":         map[string]any{${data}},${hasThread ? '\n\t\t"thread_id":    threadID,' : ""}
\t\t"as_guardrail": true,
\t})

\treq, err := http.NewRequestWithContext(ctx, http.MethodPost,
\t\t"${endpoint}/api/evaluations/${slug}/evaluate",
\t\tbytes.NewReader(body))
\tif err != nil {
\t\treturn "", err
\t}
\treq.Header.Set("Authorization", "Bearer "+os.Getenv("LANGWATCH_API_KEY"))
\treq.Header.Set("Content-Type", "application/json")

\tresp, err := http.DefaultClient.Do(req)
\tif err != nil {
\t\treturn "", err
\t}
\tdefer resp.Body.Close()

\t// An error status is not a verdict: return it instead of reading passed
\tif resp.StatusCode < 200 || resp.StatusCode > 299 {
\t\treturn "", fmt.Errorf("langwatch guardrail answered %s", resp.Status)
\t}

\tvar guardrail struct {
\t\tPassed bool \`json:"passed"\`
\t}
\tif err := json.NewDecoder(resp.Body).Decode(&guardrail); err != nil {
\t\treturn "", err
\t}

\tif !guardrail.Passed {
\t\t// handle the guardrail here
\t\treturn "I'm sorry, I can't do that.", nil
\t}

\t// ... continue with your LLM call
\treturn "", nil
}

func main() {
\tout, err := llmStep(${examples})
\tif err != nil {
\t\tpanic(err)
\t}
\tfmt.Println(out)
}`;
}

function curlCode({ slug, name, variables, hasThread, endpoint }: GuardrailSnippet) {
  const data = indented(
    variables.map(
      (variable, index) =>
        `"${variable}": ${variable === CONVERSATION ? `[${TURN}]` : `"${variable} content"`}${index < variables.length - 1 ? "," : ""}`,
    ),
    "    ",
  );

  return `# Set your API key
API_KEY="$LANGWATCH_API_KEY"

# Use curl to send the POST request
# --fail-with-body exits non-zero on an error status, which is not a verdict
curl --fail-with-body -X POST "${endpoint}/api/evaluations/${slug}/evaluate" \\
     -H "Authorization: Bearer $API_KEY" \\
     -H "Content-Type: application/json" \\
     -d @- <<EOF
{
  "name": "${name}",
  "data": {${data ? `\n${data}\n  ` : ""}},${hasThread ? '\n  "thread_id": "your-thread-id",' : ""}
  "as_guardrail": true
}
EOF

# Response:
# {
#   "status": "processed",
#   "passed": true,
#   "score": 1,
#   "details": "possible explanation"
# }`;
}

/** The integration code in one language, sending the variables the evaluator reads. */
export function guardrailSnippetOf({
  language,
  ...snippet
}: GuardrailSnippet & { language: GuardrailLanguage }): string {
  switch (language) {
    case "python-async":
      return pythonCode({ ...snippet, isAsync: true });
    case "python":
      return pythonCode({ ...snippet, isAsync: false });
    case "typescript":
      return typescriptCode(snippet);
    case "go":
      return goCode(snippet);
    case "bash":
      return curlCode(snippet);
  }
}
