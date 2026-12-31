# ADR-286: Language detection becomes a judge

**Date:** 2026-12-25

**Status:** Accepted. Supersedes [ADR-281](./281-language-detection-runs-in-nlpgo.md) and amends decision 2 of [ADR-274](./274-online-evaluations-move-to-engines-and-queries.md).

> One line: `lingua/language_detection` is no longer an evaluator. One table says which judge an old id means, the upgrade writes that judge for saved ones, and a call by the old id runs it.

## Context

- A detector names the language of each text and compares the two names. It cannot read that a person asked for a translation, that a sentence is a quote or that one line of a reply changed language.
- On 109 labelled exchanges the detector skipped 52 and got 22 of the other 57 wrong. The template question got 3 of the 109 wrong.
- ADR-281 compared both on single texts, 297 of them held out. There the detector got 5 wrong and a question 10. Naming the language of one text is not what the check is used for, so the exchanges decide.
- The detector brought a vendored Go library with its language models, a route in nlpgo, a Python package and a Lambda function.

## Decision

1. **Out of the catalogue.** The pickers, the studio, the API reference, the CLI, MCP and Langy no longer list `lingua/language_detection`, and a new saved evaluator that names it is refused in the evaluator service, so in the app and over REST. A copy of an earlier one is still made. New checks use the "Replies in the right language" template, whose model and prompt can be read and edited.
2. **One table: old id and settings to judge.** `RETIRED_EVALUATORS` in the evaluator contract holds, per retired id, the judge's type, its engine with the failing answers, and the question its settings ask. It also keeps the old name, fields and settings schema, so a row or a result that still names the id can be read, and a check that is not moved yet still shows and edits its settings. Language detection is its first row.
   The table's settings are read in one place, the way a run reads them: the call's own settings, then the config's `settings`, then the top level of the config, then the parameters of the online evaluation. The evaluate API, the move, the budget check, the variable check and the editor all use it.
3. **The upgrade and a call read the same row.** The tenant step `monitor:move-retired-evaluators` writes the judge as one new version of a saved evaluator and names it on its online evaluations. It is a step of its own, so an organization that already finished the two steps of ADR-274 gets it too. Like those steps it runs for every organization by itself, on Cloud and self-hosted, and a Cloud project with the editor flag turned off is held. It leaves an online evaluation on or off as it was. Those two steps write the same judge when they meet a retired id first. It belongs to monitor because a check can keep its language on its online evaluation. When two online evaluations of one evaluator name different languages, the evaluator is left with a reason and keeps running by the old id. So is one whose project has no model at all, or only a normal model whose provider is off, with the reason `judge_model_unavailable`, until a later pass finds a model. The move keeps a saved model the project can call. One its vendor ends within 30 days gives way to the normal model, unless that one ends no later: a moved judge has no other to fall back to. So do the models of two online evaluations of one evaluator that differ. Without a normal model that runs, the one that ends soon is kept, and the evaluator with two models is left as it is. The move never saves one of a provider nobody picked for the project (decision 5, step 3): a run may ask one, a saved judge waits. A call by the old id through the API, an SDK, an experiment, a workflow or a guardrail runs it on the normal judge path. The details start with the judge and the model that ran.
4. **The question.** With no expected language it is the template's. With `output_matches_language` it names the language and reads the output only, and the input is not sent. With `input_matches_output` the input and the output both have to be in it. True means the wrong language, so the run passes on false. `min_words` and `threshold` are accepted and ignored. With no expected language and no input there is nothing to compare, so the run is skipped.
5. **The model.** The project's own decision model when its Instant Evals run on one. On the hosted product LangWatch Instant is never chosen for a check a member made before, whatever `release_online_evaluations_editor` says: the model behind a customer's check changes only when a member changes it. On a self-hosted install, the project's first own decision model. Where none of these answers, a chat model is asked the same question as an LLM judge, on the path every LLM judge takes, without the agent's system instructions, which the question does not name. It is the first of these the project can call, on Cloud and self-hosted alike. "Can call" means the model is not shut down and a provider that is on serves it. Shutdown dates are the vendor's own: a model on Azure, Bedrock, Vertex AI or an address that is not the vendor's keeps its own dates, whether that address is saved on the provider or set on the server. A vendor's regional address, as OpenAI's in Europe, is the vendor's. The project's providers are read once for each choice.
   1. The model saved in the check's settings. A default the old schema fills in is not a saved model.
   2. The project's normal evaluator model.
   3. The cheapest current chat model that can judge of a provider the project switched on with its own key, since a check can run on every trace. Cheapest is by the catalogue's prices, three tokens read for each one written. Current is the generation of the provider's `latest-mini` pin (Haiku 5.5, where the pin is Sonnet 5.5), as older and open-weight entries are cheaper but the provider may not serve them. A provider without a pin offers every catalogue model. A provider with nothing in the catalogue, as Azure and Bedrock, offers the models listed on it. A model its own vendor ends within 30 days is left out while there is another. Providers are read in the registry's order, so a project always gets the same one. A server key, a key LangWatch manages, and a provider kept for coding assistants are never used. Nor is a provider saved with an address and no key, since the server's key would fill it in; an Azure gateway is used, as it only gets the key saved with it.

   With none of them the result is `model_not_configured`, which names Settings > Model Providers. Once a model is chosen no other is tried: a decision model whose key is missing, or a used-up allowance, is an error that says what to do. The details and the saved judge name the model that answers.

   On the hosted product the move saves the model that answers, also one its vendor ends soon. A check that runs on the project's normal evaluator model is saved without a model, so it follows that setting afterwards: online, over the API, on the gateway, in experiments and in scenarios. When that setting is gone or its provider is off, the moved check asks the model of step 3, and with none it answers `model_not_configured`. A judge the upgrade did not write is not touched by this. A saved model whose provider is off when the move runs did not answer the check any more, so it is not kept: the check is saved without a model when the normal model answers it. One that runs on a provider's cheapest model is left on its old id, since no saved judge can say that. So is one whose online evaluations name different models.

6. **The result is the judge's.** `passed`, a `score` of 1 or 0, the answer `true` or `false` as the `label`, the details and the cost.
7. **Never a silent pass.** The evaluate API answers a guardrail call by the old id that was not judged, for an error or a skip, with `passed: false`. With the editor flag off or unreadable, every retired id except language detection answers as it did before it became a judge: an error or a skip passes, a timeout does not.
8. **It is paid like any other question.** The free allowance first, then the customer's paid usage. An online evaluation with this check counts toward its daily cap and the budgets, asked for the model that will answer.
9. **The detector is removed**: the vendored lingua-go, the nlpgo route, the langevals package, its Lambda image and `LANGWATCH_ENABLE_LINGUA`.
10. **BLEU and ROUGE follow the same way.** `ragas/bleu_score` and `ragas/rouge_score` count shared words, which does not tell whether an answer is right. Both now ask whether the output says the same as the expected output, and pass on true. An Azure model saved or sent with one is asked that question too, never the old word count in langevals. With no expected output the evaluate API refuses the call and an online evaluation skips the trace. Where the project's normal model answers, the question runs in our own process whatever `release_online_evaluations_editor` says, as every LLM judge does ([ADR-292](./292-no-evaluator-falls-back-to-langevals.md)). Their rows are in `retired-evaluators.ragas.ts`. The ROUGE settings are accepted and ignored. The score is 1 or 0, where it was a share of words.
11. **The RAGAS checks that ask a model are not retired.** They keep their id, name, form and settings, and every run is answered by the LangWatch judge of [`ragas-judges.feature`](../../../modules/evaluator/specs/ragas-judges.feature) on the model the check names. Nothing saved is rewritten.

## Consequences

- A check that cost nothing now costs what one question costs, and needs a decision model or a normal evaluator model.
- A project whose normal model names a provider that is off gets an answer from a provider it has on, and pays that provider. The details name the model, so the choice can be seen and changed by setting a default model.
- The check ran inside the install. Now the input and the output go to the model that answers.
- A chart grouped by this check's label shows `true` and `false` next to the old language codes. An automation or a filter on a language code matches no new result. Pass and fail read as before.
- The score turns around. It was the number of languages found, 1 on most passes and 2 or more on a mismatch. It is now 1 on a pass and 0 on a fail, so a chart or an automation on this score needs a look.
- `output_matches_language` with no expected language always passed. It now compares the reply with the message and can fail.
- A moved check used as a guardrail behaves like any other judge guardrail when its model does not answer ([ADR-282](./282-a-guardrail-passes-only-what-its-evaluator-judged.md) says when that fails closed). Decision 7 holds for calls that name the old id.
- The next retired evaluator is one more row, with its question and a test over labelled cases.
- The deployment that lists the `langwatch-eval-lingua` image has to drop it before the first langevals release without it.

## Alternatives

- **Keep the id in the catalogue and answer it with a decision model.** The name would say a detector while a model answers, and the question would not be visible.
- **Refuse the old id.** Every caller would have to change code for a check that has one clear equivalent.
- **Keep the detector for saved checks.** Two answers to one question in the product, and a library, a route and an image to keep for it.

## References

- [`modules/evaluator/specs/retired-evaluators.feature`](../../../modules/evaluator/specs/retired-evaluators.feature)
- [`modules/evaluator/specs/evaluator-move-to-engines.feature`](../../../modules/evaluator/specs/evaluator-move-to-engines.feature)
