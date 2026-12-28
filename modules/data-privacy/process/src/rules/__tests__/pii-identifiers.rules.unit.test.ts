/** Spec: modules/data-privacy/specs/pii-local-names.feature */
import { describe, expect, it } from "vitest";

import { localNamesIn } from "../pii-local-names.rules.ts";

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });

function foundIn(text: string): string[] {
  return localNamesIn({ text, segmenter }).map(({ start, end }) => text.slice(start, end));
}

const IDENTIFIERS = {
  "model ids": `claude-sonnet-4-5 claude-opus-4-1-20250805 claude-3-5-sonnet-20241022 claude-3-haiku
    claude-haiku-5-5 anthropic/claude-sonnet-4 anthropic.claude-3-5-sonnet-20240620-v1:0
    gemini-2.5-flash google/gemma-3-27b-it mistral-large-latest ministral-8b-2410 mistral-nemo
    codestral-latest devstral-small-2505 magistral-medium pixtral-12b mixtral-8x7b-instruct
    llama-3.3-70b-versatile meta-llama/Llama-3.3-70B-Instruct Meta-Llama-3-8B llama3.1:8b
    jamba-1.5-large ai21/jamba-large nova-pro amazon.nova-lite-v1:0 sonar-pro perplexity/sonar
    command-r-plus gpt-6-luna gpt-6.2-astra o3-mini text-embedding-3-small whisper-1 Qwen/Qwen3-235B-A22B
    deepseek-r1-distill-llama-70b grok-4-fast kimi-k2 glm-4.6 phi-4 granite-3.1-8b-instruct
    hermes-3-llama-3.1-405b voyage-3-large flux-1.1-pro veo-3 aura-asteria-en florence-2
    albert-xxl facebook/bart-large-cnn sentence-transformers/all-MiniLM-L6-v2 opus haiku`,
  "setting keys and enum values": `max_tokens temperature top_p tool_choice response_format
    cache_read_input_tokens end_turn gen_ai.request.model service.name host.name os.type
    net.peer.name db.system SUCCESS IN_PROGRESS STATUS_CODE_OK SPAN_KIND_CLIENT assistant user`,
  "tools and functions": `get_weather getUserName searchFlights create-ticket sendEmail
    str_replace_editor TodoWrite ExitPlanMode mcp__github__create_issue athena-query jasmine
    langchain.schema.runnable.RunnableSequence ai.streamText.doStream RunnableLambda`,
  "packages, hosts and paths": `@langchain/core @ai-sdk/openai crewai pydantic-ai llama-index
    next.js react-dom marshmallow api.openai.com eu-west-1.compute.amazonaws.com paris-region
    prod-frankfurt-1 frankfurt-prod my-app.vercel.app /home/user/project/src/index.ts
    /Users/runner/work/app/main.py src/components/Header.tsx tests/unit/test_carmen.py
    victoria-metrics s3://bucket/key.json C:\\Users\\Admin`,
};

/** Each identifier where a trace holds one, beside words that announce a name. */
const PLACES: ((id: string) => string)[] = [
  (id) => `{"model":"${id}","max_tokens":1024,"messages":[{"role":"user","content":"Hello"}]}`,
  (id) => `{\\"model\\":\\"${id}\\",\\"max_tokens\\":10}`,
  (id) => `{"type":"function","function":{"name":"${id}","description":"Looks up an order"}}`,
  (id) => `{"${id}":true,"temperature":0.2}`,
  (id) => `{"provider":"openai","id":"${id}","status":"active"}`,
  (id) => `Calling ${id} with the input.`,
  (id) => `model='${id}', max_retries=2`,
  (id) => `MODEL=${id}\nMAX=3`,
];

describe("given the identifiers a trace holds", () => {
  /** @scenario "Identifiers are kept" */
  it.each(Object.entries(IDENTIFIERS))("keeps %s wherever they stand", (_, ids) => {
    const changed = ids
      .split(/\s+/)
      .flatMap((id) => PLACES.map((place) => place(id)))
      .filter((text) => foundIn(text).length > 0);

    expect(changed).toEqual([]);
  });

  /** @scenario "A field for the name of a thing keeps its value" */
  it.each([
    '{"model":"Claude Sonnet 4.5"}',
    '{"gen_ai.request.model":"Claude Opus 4.5","temperature":1}',
    String.raw`{"arguments":"{\"model_name\":\"Claude Sonnet 4.5\"}"}`,
    '{"tool":"Jenkins"}',
    '{"company_name":"April Systems"}',
    '{"file_name":"April"}',
  ])("leaves the value of %s", (text) => {
    expect(foundIn(text)).toEqual([]);
  });

  /** @scenario "A field for the name of a thing keeps its value" */
  it.each([
    '{"company_name":"Morgan Stanley"}',
    '{"companyName":"Charles Schwab"}',
    '{"parentCompanyName":"Morgan Stanley"}',
    '{"company_full_name":"April"}',
    '{"product_name":"राहुल शर्मा"}',
    '{"brand_name":"王小明"}',
    '{"company":{"name":"Morgan Stanley"}}',
    '{"company":{"id":3,"address":{"city":null},"name":"Morgan Stanley"}}',
    '{"company":{"full_name":"Morgan Stanley"}}',
    '{"customer":{"id":7},"company":{"id":3,"full_name":"Morgan Stanley"}}',
    '{"file_name":"April"}',
    '{"file_name":"mark-laptop"}',
    '{"host_name":"grace"}',
    '{"serverName":"Grace"}',
    '{"project_name":"Mark"}',
    '{"app_name":"grace"}',
    '{"tool_name":"Jenkins"}',
    '{"tool_name":"दिल्ली"}',
    '{"tool":{"name":"दिल्ली"}}',
    '{"model":{"name":"Mistral Large"}}',
  ])("leaves %s as it is, though a person can have that name", (text) => {
    expect(foundIn(text)).toEqual([]);
  });

  /** @scenario "A full name inside a file name, a path or an address is found" */
  it.each([
    ['{"file_name":"Julia Brandt CV.pdf"}', "Julia Brandt"],
    ['{"provider":"Julia Brandt"}', "Julia Brandt"],
    ['{"project_name":"Letter for Julia Brandt"}', "Julia Brandt"],
    ['{"app_name":"Letter for Julia Brandt"}', "Julia Brandt"],
    ['{"function":"Letter for Julia Brandt"}', "Julia Brandt"],
    ['{"function":{"name":"Letter for Julia Brandt"}}', "Julia Brandt"],
    ['{"provider":"王小明医生"}', "王小明"],
    ['{"project_name":"राहुल शर्मा"}', "राहुल शर्मा"],
    ['{"project_name":"राहुल  शर्मा"}', "राहुल  शर्मा"],
    ['{"tool_name":"दिल्ली","city":"मुंबई"}', "मुंबई"],
    ['{"company":{"id":3,"contact":{"full_name":"Julia Brandt"}}}', "Julia Brandt"],
    ['{"company":{"id":3},"full_name":"Julia Brandt"}', "Julia Brandt"],
  ])("finds the person in %s", (text, name) => {
    expect(foundIn(text).join(" ")).toContain(name);
  });

  /** @scenario "Identifiers are kept" */
  it("leaves the name of a tool in JSON written over several lines", () => {
    const tool = { type: "function", function: { name: "jasmine" } };
    const message = { role: "user", name: "jasmine" };

    expect(foundIn(JSON.stringify({ tools: [tool] }, null, 4))).toEqual([]);
    expect(foundIn(JSON.stringify([message], null, 4))).toEqual(["jasmine"]);
  });

  /** @scenario "Identifiers are kept" */
  it("leaves the name of a tool wherever it stands among the tool's fields", () => {
    const description = "Reads the weather of a place, for any day of the year. ".repeat(20);
    const tool = { description, parameters: { type: "object" }, name: "jasmine" };

    expect(foundIn(JSON.stringify({ function: tool }))).toEqual([]);
    expect(foundIn(JSON.stringify({ function: tool }, null, 2))).toEqual([]);
    expect(foundIn(JSON.stringify({ function: {}, name: "jasmine" }))).toEqual(["jasmine"]);
  });

  /** @scenario "Identifiers are kept" */
  it.each([undefined, 4])(
    "finds a customer's name in the result of a tool, indent %s",
    (indent) => {
      const text = JSON.stringify({ tool_result: { customer_name: "julia" } }, null, indent);

      expect(foundIn(text)).toEqual(["julia"]);
    },
  );

  /** @scenario "Identifiers are kept" */
  it("still finds the name in the message beside a model id", () => {
    const text = `{"model":"claude-sonnet-4-5","max_tokens":1024,"messages":[{"role":"user","content":"Hi, I am Julia Brandt"}]}`;

    expect(foundIn(text)).toEqual(["Julia Brandt"]);
  });

  /** @scenario "A full name inside a file name, a path or an address is found" */
  it.each([
    ["invoice-Julia-Brandt-2024.pdf", "Julia-Brandt"],
    ["SMITH-JOHN-19850412", "SMITH-JOHN"],
    ["He lives at Albert-Schweitzer-Str.12", "Albert-Schweitzer"],
    ["C:\\Users\\Julia Brandt\\cv.pdf", "Julia Brandt"],
    ["/home/Julia Brandt/file.txt", "Julia Brandt"],
    ["Please open Julia Brandt.pdf today", "Julia Brandt"],
  ])("finds the full name in %s", (text, name) => {
    expect(foundIn(text)).toEqual([name]);
  });

  /** @scenario "A full name inside a file name, a path or an address is found" */
  it.each(["reports/julia_brandt.pdf", "@julia-b", "src/Grant/index.ts"])(
    "can keep the name in %s",
    (text) => {
      expect(foundIn(text)).toEqual([]);
    },
  );

  /** @scenario "A name before a full stop with no space after it is found" */
  it("finds the names around a full stop with no space, not a dotted name in code", () => {
    expect(foundIn("I met Julia Brandt.She was late")).toEqual(["Julia Brandt"]);
    expect(foundIn("It was late.Julia came home")).toEqual(["Julia"]);
    expect(foundIn("Call User.Client to connect")).toEqual([]);
    expect(foundIn("Use System.Text to parse")).toEqual([]);
  });

  /** @scenario "Identifiers are kept" */
  it("still finds a name with a hyphen and a name in small letters under its own key", () => {
    expect(foundIn("I spoke with Jean-Pierre Laurent today.")).toEqual(["Jean-Pierre Laurent"]);
    expect(foundIn('{"customer_name": "julia"}')).toEqual(["julia"]);
  });
});
