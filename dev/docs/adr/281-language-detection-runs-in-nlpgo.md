# ADR-281: Language detection runs in nlpgo, on a small copy of lingua-go

**Date:** 2026-12-23

**Status:** Proposed. Amends decision 2 of [ADR-274](./274-online-evaluations-move-to-engines-and-queries.md).

> One line: `lingua/language_detection` keeps its type, settings and results, and runs in the NLP service on lingua-go with the small language models, so langevals can be removed without losing it.

## Context

- langevals runs this evaluator on the Python version of lingua. ADR-274 left it there, because a model question in its place would judge texts it skips today.
- langevals is being removed. The evaluator calls no provider and costs nothing, and customers use it as a guardrail.
- We compared it on 1,110 texts we wrote, in four sets. The last 297 were kept aside and run once.
- lingua-go with all its models takes about 1.5 GB of memory and 10 s of CPU to load. The default Helm limit for the NLP service is 1 GiB.

## Decision

1. **The library.** nlpgo uses `github.com/pemistahl/lingua-go` v1.4.0, vendored in `services/third_party/lingua-go` with the one- to three-letter models only: 11 MB instead of 128 MB.
2. **A second look.** The detector runs in low accuracy mode, which reads three-letter groups. A text whose groups match no language is read once more by its one- to three-letter groups. That is a change in the vendored copy, listed in its `VENDORED.md`.
3. **Same evaluator.** `POST /go/evaluators/lingua/language_detection/evaluate` takes the body langevals takes and answers the same results and messages. Stored evaluators need no change, there is no charge, and no model provider is needed. The route requires the internal secret like every `/go` route.
4. **Who calls it.** Evaluation posts to `LANGWATCH_NLP_SERVICE` through its own channel. It does not go through the workflow module, which sends a project's calls to that project's Lambda on Cloud.
5. **When langevals still answers.** Only when nlpgo says it has no such route, or no NLP service is configured. An older nlpgo answers an unknown `/go` route with 502 and a text that starts "nlpgo serves only /go/* paths"; both are checked, since a proxy answers 502 too. It is not retried first. A 401, a timeout or a connection error does not fall back and keeps the retry rules evaluations have.
6. **Which one ran is only logged**, with the project id and the nlpgo version. It is not in the result, its details or an error.
7. **`LANGWATCH_ENABLE_LINGUA` no longer refuses the evaluator** where an NLP service is configured, so a default `npx @langwatch/server` runs it. The setting still decides whether langevals installs its Python package. The refusal stays for a server where neither can answer.
8. **Only the start of a long text is read.** The first 100 KB of each text give its language. `min_words` is still counted over the whole text. A check also stops before the next text once its caller has left. One text of 16 MB, the most the app sends, held the service for 26 s without the limit and takes about 0.2 s with it. langevals reads the whole text, so a text that changes language after 100 KB can get another verdict.
9. **The upgrade's move does not report it.** It runs on LangWatch's own service under its own type, as the native evaluators do, so there is nothing to move.
10. **New online evaluations ask a model instead.** From 25 December 2026 the online evaluation gallery's language check is the template "Replies in the right language" (ADR-265), a yes or no question on LangWatch Instant. It also reads a request for another language and leaves out names, code and quotes, which the detector cannot. Evaluators already saved keep this detector, and nothing moves them.

## How close it is to langevals

Wrong is a verdict against the known answer. Unsure is a skip because no language was found. Differs is another verdict, or a skip, than langevals gives on the same text.

| Texts         | langevals: wrong, unsure | nlpgo: wrong, unsure | Differs |
| ------------- | ------------------------ | -------------------- | ------- |
| Held-out, 297 | 5, 0                     | 5, 0                 | 0       |
| All, 1,110    | 11, 12                   | 18, 2                | 34      |

- 85 of the 1,110 have no single right answer, such as half one language and half another, code only or names only. They count under Unsure and Differs, not under Wrong.
- Both skip the same 10 texts for having too few words. Those are not counted as unsure.
- On 7 held-out texts, all with one 33-character Hindi question, the verdict is the same and the details name Marathi next to Hindi.
- Every text that differs has an input or an output under 160 characters.
- The texts and both verdicts are in `services/nlpgo/adapters/languagedetection/testdata`. The test fails when a verdict changes. Write a new held-out set before tuning.
- Loading takes about 0.7 s of CPU, on the first check. The models hold about 55 MB. A check of a chat message takes 3 ms, and a text of 100 KB or more about 0.2 s.

## Licence

- lingua-go is Apache License 2.0. The copy keeps `LICENSE`, and `VENDORED.md` and comments mark what changed.
- Its README says the language models come from the Wortschatz corpora of the Leipzig Corpora Collection. [Their terms](https://web.archive.org/web/2025/https://wortschatz.uni-leipzig.de/en/usage) say: "The text corpora offered for download are made available under the Creative Commons licence CC BY." The CC BY-NC and written consent lines there cover the site's own data and applications, not the downloads.
- That the author used the downloadable corpora is our reading; the README does not say so. `NOTICE` and `VENDORED.md` give the attribution and citation. The page names no CC BY version.

## Alternatives

- **LangWatch Instant or another model question.** 10 wrong of the held-out 297, one of them an answer in the wrong language that passed. It needs a model call and has a price.
- **All the models.** Closer to langevals on short texts, for the memory and load time above.
- **The small models without the second look.** 7 of the 297 held-out texts were skipped, 2 of them in the wrong language.

## Consequences

- langevals can be removed for this evaluator once every install runs an nlpgo with the route. The release that removes langevals must require that version, and Cloud must roll nlpgo before the app for it.
- While an app is newer than its nlpgo, or the reverse, two checks of one short text can disagree. The log line says which service answered each.
- An install that sets `LANGWATCH_NLP_SERVICE` but runs no NLP service now fails this evaluator with a connection error, where langevals used to answer.
- The gateway, nlpgo and Lambda images carry the models, since they share one binary.

## References

- [`specs/nlp-go/language-detection.feature`](../../../specs/nlp-go/language-detection.feature)
- [`modules/evaluation/specs/language-detection-in-nlpgo.feature`](../../../modules/evaluation/specs/language-detection-in-nlpgo.feature)
