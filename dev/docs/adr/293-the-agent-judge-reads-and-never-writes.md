# ADR-293: The agent judge looks things up with read-only tools before it judges

**Date:** 2026-12-31

**Status:** Proposed

**Amends:** [ADR-234](./234-evaluator-engine-union.md) decisions 1, 3, 4 and 5: `agent` has fields,
is derived from `langwatch/agent_judge` and aliases back to it.

> One line: an evaluator version on the `agent` engine holds instructions, a model, a result type
> and the tools its judge may call. A run is a loop of at most 8 model calls in 60 seconds that ends
> in one verdict. Every tool only reads, every read is bound to the evaluation's own project by the
> server, and no value the model writes can widen it.

## Context

- ADR-234 kept `agent` in the engine union with nothing to run it, and the editor offered no choice
  for it. Some questions cannot be answered from the variables a query selects: whether the agent did
  what it said needs the tool call's own output, and which one is only known after reading.
- The judged content is written by strangers. A judge that can act on what it reads is the classic
  way to lose data: private data, untrusted text and a way out in one loop.
- The pieces exist: the model calls of an LLM judge (ADR-236), LangWatchQL with its row, time and
  memory limits, trace reads that apply the project's data privacy rules, and the outbound fence that
  already fetches the images a judge is shown.

## Decision

1. **The engine.** `{ kind: "agent", resultType, tools, failOn }`. `tools` is any of `spans`, `lwql`
   and `links`. A read drops a name there is no tool for, so an older release runs what it knows. A
   write over REST refuses one. The version keeps the engine on its legacy fields as `query` does:
   `config.evaluatorType: "langwatch/agent_judge"` and `config.settings` holding `prompt`, `model`,
   `resultType`, `categories`, `min`, `max`, `max_tokens` and `tools`.
2. **The loop.** The model is asked with the tools of the version and a `submit_verdict` tool whose
   schema is the result type's, as an LLM judge's is. The eighth call, or the first one after the
   version's token limit is read, is offered the verdict alone. A model may ask for several tools in
   one call, so a run answers at most 16 tool calls. A run that ends with no verdict, or
   takes over 60 seconds, is an error, never a pass or a fail.
3. **The tools only read.** `get_span` reads one span and `search_spans` lists spans, both of the
   judged trace and the turns of its conversation that started before it. `describe_view` gives the
   columns of one view and `run_query` runs one LangWatchQL statement. It answers at most 200 rows
   and refuses a statement that calls a paid model. The project comes from the run and is no
   tool parameter. Data privacy rules apply as they do to a project API key, which sees the strictest
   view: content restricted to a group of people stays hidden from the judge. Costs are hidden from
   its queries too, because a verdict's text reaches members who may not see them. A code tool waits
   for the sandboxed runner.
4. **Links are a tool of their own, off by default.** `open_link` opens an address only when the
   judged content holds it word for word, so an address the model built from what it read is never
   requested. A tool's answer is not the judged content. At most three pages of 1 MB of text are read
   in a run. Private, loopback, link-local and metadata addresses are always refused, whatever the
   deployment allows its other calls, by the address a name resolves to and on every redirect.
5. **What the content says is evidence.** The system turn says so, tool answers reach the model as
   tool results, and a failure of ours is told to the judge without its text. None of this is what
   keeps the project safe: decisions 3 and 4 are, and they hold for a model that obeys every order in
   a trace.
6. **Spend.** Each finished model call lands in the evaluation's spend ledger by itself, whatever the
   run comes to, and the run's cost is their sum. The call that is cut off when the 60 seconds end
   answers no usage, so it is in neither, though its provider may charge for it. The daily cap is asked before a run starts, as for every
   engine. Nothing is reserved, so the runs already started when it is reached can pass it (ADR-275).
7. **What a run leaves in the trace.** One span for the run and one under it for each step, below the
   judged trace's root, marked as an evaluation's and one level deeper than the trace's own, so the
   causality loop guard (`trace-evaluation-trigger.feature`) keeps them from being judged. The
   trace's own folded depth stays as it was, so a later run over stored traces can judge it again.
   A step's span holds the tool, the call's id and the size of its arguments and of its answer. It
   never holds their text: that can quote another trace's content, or an input the readers of this
   trace may not see. The spans are ours, so they are not billed. The judge runs after the
   application answered, so its spans leave the trace's duration alone. Test it writes no spans.
8. **Never on a live request.** A guardrail call over REST answers `engine_not_realtime`, and the
   gateway refuses the evaluator, as both do for `query`. A gateway guardrail that runs a monitor is
   refused when it runs, before a model is asked.
9. **Rollout.** Everything runs behind `release_online_evaluations_editor`. Off, a run is skipped with
   the reason.

## Consequences

- An evaluation on the agent engine costs up to eight model calls a trace. The editor starts a new
  one at a 2% sample and asks for a daily cap before it takes every match. The API asks for neither.
- A judge on a project that restricts content sees less than the people who may read it. The details
  say what was hidden, so a verdict is not read as if everything had been.
- A link in the content is chosen by whoever wrote it. Opening it tells its host that it was opened.
  Content that holds many links of one host lets that host learn which of them the judge opened, at
  most three, so the choice itself can carry a little of what the judge read. This is why the tool
  is off by default and the editor warns when it is ticked.

## Rejected

- **Let the judge open any address, with a list of allowed hosts.** An allowed host with a search
  page is a way out. The word for word rule needs no list and leaves no room for data.
- **Run Langy's harness as the judge.** It holds write tools and a session of its own, and a verdict
  needs neither.
- **Store a step's arguments or its answer on its span.** It would copy content between
  traces, past the rules that decide who reads each of them.

## References

- Spec: `modules/evaluation/specs/online-evaluation-agent-judge.feature`,
  `modules/model-provider/specs/model-provider-judge-with-tools.feature`
- ADR-236 (how a judge returns its verdict), ADR-238 (failing answers), ADR-249 (prompt caching)
