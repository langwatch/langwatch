---
name: tracing
user-prompt: "Instrument my code with LangWatch"
description: Add LangWatch tracing and observability to your code. Use for both onboarding (instrument an entire codebase) and targeted operations (add tracing to a specific function or module). Supports Python and TypeScript with all major frameworks.
license: MIT
compatibility: Works with Claude Code and similar coding agents. The `langwatch` CLI is the only interface.
---

# Add LangWatch Tracing to Your Code

## Determine Scope

If the user's request is **general** ("instrument my code", "add tracing", "set up observability"):

- Read the full codebase to understand the agent's architecture
- Study git history to understand what changed and why: focus on agent behavior changes, prompt tweaks, bug fixes. Read commit messages for context.
- Add comprehensive tracing across all LLM call sites

If the user's request is **specific** ("add tracing to the payment function", "trace this endpoint"):

- Focus on the specific function or module
- Add tracing only where requested
- Verify the instrumentation works in context

This skill is code-only: there is no platform path for tracing. If the user has no codebase, explain that tracing requires code instrumentation.

In Langy, do not print the change for the user to apply by hand: call `code_access` and follow the `code-changes` skill to make it on their machine or through GitHub.

## Step 1: Read the Integration Docs

Then fetch the integration guide for this project's framework:

```bash
langwatch docs integration/python/guide                      # Python (general)
langwatch docs integration/typescript/guide                  # TypeScript (general)
langwatch docs integration/python/integrations/open-ai       # Framework page
langwatch docs integration/typescript/integrations/mastra    # Framework page
```

A framework page lives at `integration/<language>/integrations/<framework>`, never at `integration/<language>/<framework>`. The framework slug is the vendor's name with a hyphen between the words: `open-ai`, `open-ai-agents`, `open-ai-azure`, `aws-bedrock`, `google-ai`, `vertex-ai`, `lite-llm`, `crew-ai`, `pydantic-ai`, `strand-agents`, `vercel-ai-sdk`, plus the one-word ones (`langchain`, `langgraph`, `agno`, `anthropic`, `mastra`, `haystack`, `llamaindex`, `instructor`, `dspy`, `autogen`, `smolagents`, `semantic-kernel`, `promptflow`, `azure-ai`).

Run `langwatch docs` with no path when you are unsure: it prints the index of every page. `docs` prints the page as markdown and takes no `--output`, `--json`, `--jq` or `--format`; if a fetch returns 404 the path is wrong, so read the index rather than guessing another spelling.

CRITICAL: Do NOT guess how to instrument. Different frameworks have different instrumentation patterns; always read the framework-specific guide first.

## Step 2: Install the LangWatch SDK

For Python, a ladder, stopping at the first that works, and the manager the workspace facts name is its first rung: `uv add langwatch` when the facts name uv, the folder has a `uv.lock` or `.venv/pyvenv.cfg` carries a `uv =` line (a venv uv made has no pip in it). The rungs after it, in order:

- Otherwise `.venv/bin/python -m pip install langwatch` when `.venv` exists.
- Only then `python3 -m pip install langwatch`, `python -m pip install langwatch`.

Bare `pip` and `pip3` are not rungs: when the workspace facts name pip as the package manager, that is the interpreter's `-m pip`, the rungs above.

A command not found (exit 127) moves to the next rung, never a retry: it is a missing spelling, never a missing capability. When no rung exists, ask before giving up: "Install uv for me" or "I'll set up Python myself".
For TypeScript: `npm install langwatch` when no lockfile names another manager, `pnpm add langwatch`, `yarn add langwatch` or `bun add langwatch` by the lockfile; a 127 on the named manager falls back to `npm`.
`uv add` and the JavaScript managers write the manifest themselves. A pip install writes nothing, so add the package to the project's own requirements file (`requirements.txt`, or the file the folder uses, such as `requirements/base.txt`) yourself: `<interpreter> -m pip show langwatch`, with the interpreter of the rung that worked, gives the version, and the line is `langwatch==<installed version>`, pinned the way the file pins its other packages and unpinned when it pins none of them.
Before any code is written against it, check the install carries the API through the interpreter that installed it: `python -c "import langwatch; langwatch.setup; langwatch.connect_agent"` for Python, `node -e "require('langwatch')"` for TypeScript.

Run the Python check through the interpreter of the rung that worked: `uv run python -c` after `uv add`, `.venv/bin/python -c` after `.venv/bin/python -m pip`, `python3 -c` after `python3 -m pip`, `python -c` after `python -m pip`.

A Python release below 1.3.0 has neither, and pip installs one without a word when the interpreter is newer than the SDK supports: every release with the API declares an upper Python bound, and pip walks back to the last release with none. `pip install langwatch --upgrade` cannot help there.

A failed check is a question about the interpreter, asked before giving up: "Install Python 3.13 with uv for me" or "I'll pick the interpreter myself".

If install fails due to peer dependency conflicts, widen the conflicting range and retry. Do NOT silently skip.

## Step 3: Add Instrumentation

Follow the integration guide you read in Step 1. The general shape is:

**Python:**

```python
import langwatch
langwatch.setup()

@langwatch.trace()
def my_function():
    ...
```

**TypeScript:**

```typescript
import { LangWatch } from "langwatch";
const langwatch = new LangWatch();
```

The exact pattern depends on the framework, so follow the docs, not these examples.

**A graph takes the callback at the graph, not at a model call inside it.** LangChain propagates a callback down from wherever it is attached, so in LangGraph the callback goes in the config of the graph invocation:

```python
graph.invoke(state, config={"callbacks": [langwatch.get_current_trace().get_langchain_callback()]})
```

The same config argument works on `ainvoke` and `stream`. Every node the run touches then becomes a span under the trace: a chain span named after the node, LLM spans for the model calls and tool spans for the tool calls. Attached only to the model call inside one node, the trace holds LLM spans and nothing else, so the tool nodes and the plain function nodes are missing and a check for whether the graph reached its payment step has no span to read.

**The environment loads before LangWatch initialises.** `langwatch.setup()` and `new LangWatch()` read `LANGWATCH_API_KEY` from the process environment the moment they run, and a `.env` file is not the environment until something loads it. A filmed run put `langwatch.setup()` at the top of the entry file, above the import that called `load_dotenv()`, and the process died at import with "LangWatch API key is required but not provided".

- Python: find what loads the environment (`load_dotenv()` from python-dotenv, a settings module, a config loader) and put `langwatch.setup()` below every import that runs it, never at the top of the entry file. When the project depends on python-dotenv but the entry file does not load it, add `from dotenv import load_dotenv` and `load_dotenv()` at the top of the instrumented entry file, above `import langwatch`.
- TypeScript: when the project uses dotenv, `import "dotenv/config"` is the first import of the entry file, above the `langwatch` import; the SDK reads the key when it is constructed.

Before you start the process, check that the key is visible to it the way the project reads it. This is the first and only check: copy the command for the language as written, run it once from the project root, and read the answer.

The one change it takes is the loader: when the project loads the environment some other way than python-dotenv or dotenv, put the project's own loader in place of the dotenv call, or nothing when the environment comes from the shell. No variant before it (a probe such as `import langwatch` with no loader reads the bare process and always answers missing on a dotenv project) and none after it.

```bash
uv run python -c "from dotenv import load_dotenv; load_dotenv(); import os; print(bool(os.getenv('LANGWATCH_API_KEY')))"
```

`uv run` is the runner the project uses; `poetry run python -c` or `.venv/bin/python -c` when it uses those. Always `-c`, never `python -` with a heredoc: python-dotenv's loader looks for its caller's file and fails on standard input. TypeScript:

```bash
node -e "require('dotenv').config(); console.log(Boolean(process.env.LANGWATCH_API_KEY))"
```

The command prints only whether `LANGWATCH_API_KEY` is set, never its value. `False` means the file is not where the loader looks or the order above is wrong: fix that, never retry the check with another path.

## When the user asks to keep personal data away from the model

"Redact PII", "anonymize before the LLM", "the model must not see customer names": this is redaction in the agent's own model calls, done with `langwatch.pii` in the SDK. It is not the Data Privacy setting on the platform, which only changes what LangWatch stores from traces. Read the guide first:

```bash
langwatch docs integration/tutorials/pii-redaction             # how it works, levels, limits
langwatch docs integration/python/tutorials/pii-redaction      # Python frameworks
langwatch docs integration/typescript/tutorials/pii-redaction  # TypeScript frameworks
```

The model gets numbered placeholders (`[NAME_1]`, `[EMAIL_1]`), and the SDK puts the real values back in tool call arguments and in the answer, so the agent's tools still run with real values. Pick the form for the stack:

- OpenAI SDK, Python: `client = langwatch.pii.wrap_openai(OpenAI())`, sync or async, streaming too. OpenAI Agents SDK and Pydantic AI take that wrapped `AsyncOpenAI` client.
- OpenAI SDK, TypeScript: `import { pii } from "langwatch"; const client = pii.wrapOpenAI(new OpenAI());`
- Vercel AI SDK and Mastra: `wrapLanguageModel({ model, middleware: pii.piiMiddleware() })`.
- LangChain v1 and LangGraph agents: `middleware=[PIIPseudonymizeMiddleware()]` from `langwatch.pii.langchain` in `create_agent`.
- Anything else: a session, `session = langwatch.pii.session()`, then `session.redact_texts([...])` before the model and `session.restore(...)` on its tool arguments and answer.

One wrapped client, middleware or session per conversation: it holds the mapping, so a value keeps its number across turns. Keep the client wrap where the client is created, and do not restore by hand what the wrapper already restores. `langwatch.pii` needs Python SDK 2.1.0 or later, or TypeScript SDK 2.6.0 or later.

## Step 4: Verify

Do NOT consider the work complete without verifying. In order:

1. Confirm dependencies installed cleanly.
2. Note when the run starts, `date +%s000` (epoch milliseconds), then run the agent with a test input that produces at least one trace (study how the framework starts; only give up if it requires infrastructure you cannot spin up).
3. Check a trace from this run arrived: `langwatch trace search --start-date <the time you noted> --limit 5 --format json`. A trace from before the run is not this run's, and a search with no `--start-date` reads the last seven days, widening when they are empty, so it can answer with one.

   A trace is not searchable the moment the run ends: the export leaves the process first and ingestion adds a few seconds more, so an empty first answer means "not yet", not "not working". Wait and ask again, up to three times, about twenty seconds apart, and stop there. Do not change the command between tries: a trace that is in is in.
4. Say what the wait ended on. A trace from this run found: say what the run produced. Nothing after the third try: say the instrumentation is in place and the trace had not arrived yet, name the project to look in, and do not report the change as verified.
5. If verification isn't possible (no shell access, can't run the code, missing external services), tell the user exactly what to check in their LangWatch dashboard and what you couldn't verify and why.

This step only proves traces arrive. To find specific traces afterwards (a user, an error, a thumbs down), use the `find-traces` skill.

## Common Mistakes

- Do NOT invent instrumentation patterns. Read the framework-specific doc
- Do NOT skip `langwatch.setup()` in Python
- Do NOT call `langwatch.setup()` above the import that loads the environment: the key is read when `setup()` runs
- Do NOT attach the LangChain callback only to a model call inside a graph node: it belongs on the graph invocation, or the nodes never become spans
- Do NOT skip Step 1; instrumentation patterns vary across OpenAI/LangGraph/Vercel/Mastra/Agno and guessing breaks subtly
