# ADR-262: Topic clustering is a batch-level online evaluation engine

**Date:** 2026-12-19

**Status:** Proposed

**Builds on:** [ADR-234](234-evaluator-engine-union.md) (the engine union),
[ADR-241](241-online-evaluation-daily-cap.md) (the daily cap),
[ADR-261](261-online-evaluation-batch-level.md) (the batch level),
[ADR-051](051-event-sourced-topic-clustering.md) (the daily topic clustering).

> One line: an online evaluation at batch level can
> run the topic clustering engine. Each window embeds its items with the project's own embeddings
> model, groups up to 2,000 of them with Ward linkage ported from scipy, names the topics with the
> project's topic model, assigns the rest to the nearest topic, and writes one evaluation result
> per item whose label is its topic. The Results tab joins the topics with another evaluation's
> results on the conversation for the Resolved column.

## Context

Plan row 5.4 asks for topic clustering as a batch engine: Ward linkage ported to TypeScript
from the Go design (`dev/docs/plans/langevals-go/topic-clustering-go.md` on
`feat/langevals-go-on-main`), the customer's own embeddings, results written as evaluation results
with `ConversationId`, and the topic and outcome join that fills the Resolved column.

Today topics come from the daily clustering (ADR-051): the topic module pages a project's traces
once a day into langevals (`/topics/batch_clustering`, `/topics/incremental_clustering`), which
embeds, clusters with scipy and names with litellm. Topics are written to the `Topic` table and to
`trace_summaries.TopicId`. They are not evaluation results, so no online evaluation can be
compared with them.

## Decision

1. **Beside the daily clustering, not in place of it.** The daily clustering, its `Topic` rows
   and `TopicId` stay as they are. The engine keeps its own topic set per online evaluation in
   `EvaluationTopic` (Postgres, owned by the topic module). It never reads or writes `Topic` or
   `TopicId`, so the trace explorer's topic facet and the old readers see no change. Retiring the
   daily clustering and langevals `/topics/*` is plan row 9.3.
2. **The engine.** An evaluator whose type is `langwatch/topic_clustering` runs the `specialised`
   engine with that type. No new engine kind is added to the union, so the `Engine` value an
   older release parses stays one it knows. It runs only at batch level: the editor offers it
   there only, and a run of it that carries no window is skipped. Its text is the item's
   variables, joined in order, cut to 2,000 characters.
3. **Who does what.** The topic module owns the numerics, the embedding and naming calls and the
   topic set: `TopicApi.clusterWindow`. The evaluation module owns the window and the results: its
   batch run calls the topic module through a channel bound to `TopicApi` (a binding, not a peer,
   because topic already depends on evaluation), then sends one `executeEvaluation` per item whose
   `batch.topic` carries the item's topic. The run reports it with no judge call. The window
   counts, dedup and replay rules of ADR-261 hold unchanged.
4. **The numerics are scipy's.** `pdist` (Euclidean, summed in index order), `linkage(..,
"ward")` as scipy's nearest-neighbour chain with Lance-Williams on non-squared distances, the
   stable height sort and `label()` renumbering, `fcluster(.., criterion="distance")`, centroids
   as a sequential mean, cosine distance clipped to ±1 and the 95th percentile with numpy's
   `linear` method. Unit tests compare merge order, heights, flat labels, centroids and p95
   against scipy fixtures recorded by `services/langevals/scripts/record_topic_ward_fixtures.py`.
   The hierarchy is langevals': topics at distance 4, subtopics at 2, at least 5 distinct texts
   each, a topic needs a subtopic, and a topic's members are its subtopics' members. Subtopics
   shape which items a topic keeps; they are not named or written.
5. **Stable topics.** The first window finds topics from scratch. A window after the embeddings
   model changed keeps the stored names: it embeds each name with the new model, gives each name
   the window's texts nearest to it (when the next name sits at least 1.25 times as far, its real
   distance even past 1; with one name the next is taken at 1), and takes their centroid and p95
   when at least 5 distinct texts match; a name with fewer keeps its name vector and its old p95.
   Stored names that are the same name, ignoring case and spacing, match as one and share their
   texts. The re-embedding waits for a window with at least 10 texts, like a first window; a
   failed one reports what its answered calls cost. The window then runs as a later window over those topics, so a
   changed default model keeps the names. Later windows assign each item to the nearest stored topic within 1.1
   times its p95 distance. More than 100 items that fit none become new topics, clustered with the
   stored topics' mean p95 as the ceiling and named away from the existing names; 100 or fewer
   read "Other". A new topic whose centroid sits within 1.5 times the wider p95 of a stored topic,
   or whose name matches one ignoring case, is stored under that stored name instead of a new one
   (a model asked to avoid a name still repeated it in QA; distinct themes sat 0.26 or more apart
   at p95s of 0.15 or less). A topic found once keeps its name, so this week compares with the last.
6. **Naming.** langevals' prompts byte for byte, one forced `topicNames` tool call per split of at
   most 150 samples (5 per subtopic, 140 characters each, 30 per topic at most; a split closes
   before a topic would take it past 150, where langevals overshoots), up to 3 rounds
   that rename the closest pair of names when their cosine distance is 0.6 or less. Sampling is
   seeded by the evaluation and the window, so a replay asks the same. A split that fails twice
   leaves its topics unnamed, and their items read "Other"; a first window whose splits all fail
   fails with the naming error, so it never reads as a success with no topics. Naming asks for a
   deterministic answer and sends no temperature, so a reasoning model the catalogue does not
   know is not refused. A failed window's reason names the model that failed (embeddings or
   naming; missing, refusing, or busy or unavailable) and where to change it.
7. **Limits.** A topic window reads at most 5,000 items (the window then reads "Limited, N of M
   judged"), paged in the `spread` order of ADR-261, so a capped window's topics come from the
   whole window, not only its first hours, and a redelivered window reads the same items. Ward runs on at most 2,000 of them, an even spread across the window: the condensed
   distance matrix is n(n-1)/2 doubles, 16 MB at 2,000 (100 MB at 5,000, 400 MB at 10,000), plus
   the vectors as float32, 31 MB for 5,000 items at 1,536 dimensions. The other items are only
   assigned. Embeddings go in calls of 100 texts, 4 in flight, so a full window is 50 calls; the
   first failed call stops the rest. A first window needs at least 10 items with text; with fewer,
   each item is skipped and says so.
8. **Cost and the cap.** The cost is the naming calls as `judgeStructured` priced them plus the
   embeddings at the model's input rate when the catalogue has one. Before the window embeds, the
   daily cap is probed as for any batch (ADR-261 decision 6). The window's whole cost is written
   once as a cost row keyed by project, evaluation and window end, on the cap day, so a reseeded
   counter finds it, then counted against the day as one spend. Embeddings spent before a window
   turns out too small still count. Each embedding call is metered on the platform spend ledger
   (ADR-193). Each item's result carries an equal share in `CostUsd`, so the Results tab's cost
   sums to the window's; an unpriced window leaves its items unpriced. An organization nobody
   confirmed spends nothing: the topic module is not called and each item's run skips it.
9. **Results.** Each item's result is processed with `Label` set to its topic name (or "Other"),
   no verdict and no score, on its trace with `ConversationId` and `BatchPeriodEnd`. A trace-level
   window reads each page's conversations from `trace_metrics`, so its items carry the
   `ConversationId` a per-trace evaluation of the same trace records; a page whose conversations
   cannot be read is judged keyed by trace. An item with
   no text is skipped. Topics are queryable in LangWatchQL as any label:
   `SELECT Label, count() FROM evaluations WHERE EvaluatorId = '<id>' GROUP BY Label`.
10. **Topics and Resolved.** `listOnlineEvaluationTopics` reads, for the Results tab's period,
    each item's latest topic and its share. Items are keyed by `ConversationId`, or `TraceId`
    when there is none, each key prefixed by its kind so a trace never meets a conversation of
    the same id. A topic opens the trace explorer filtered to the evaluation's results with that
    label; its trace time reaches back one batch window, over the traces those results read. Resolved is the share of a topic's items whose latest result of another
    online evaluation passed, joined on the same key. The outcome evaluation is the one the member
    picks, by default the one with a verdict sharing the most items with the topics. With none,
    the column is not shown.
11. **Flag.** The flag `release_online_evaluations_editor` gated this at first and is gone (ADR-274 decision
    14), so it holds for every project.

## Rationale / Trade-offs

Running the engine inside the batch window reuses ADR-261's paging, counts and cap; the price is
holding a window's texts and vectors in the worker, which the 5,000 and 2,000 caps bound. A new
engine kind would read more clearly in the `Engine` column but breaks an older release parsing the
reported event during a rollout; `specialised` with a type does not. Keeping a separate topic set
costs one small table, and keeps the daily topics, their projection and their readers untouched
until plan row 9.3 retires them.

## Consequences

- One new Postgres table, `EvaluationTopic`, a centroid of up to 1,536 numbers per row.
- One new `ModelProviderApi` operation, `embedTexts`, and one `TopicApi` operation,
  `clusterWindow`.
- `ExecuteEvaluationCommandData.batch` gains `topic`; an older worker drops it and skips the run.
- A rollback leaves topic evaluations unrun; the topic sets stay and are read again on return.

## References

- Specs: `modules/topic/specs/topic-window-clustering.feature`,
  `modules/evaluation/specs/online-evaluation-topic-clustering.feature`,
  `modules/monitor/specs/online-evaluation-editor-topic-clustering.feature`
- Plan row 5.4 of the online evaluations plan
