# Sign-up screening gateway keys

> **Why this exists**: the sign-up screening's decision model asks Claude Haiku
> on AWS Bedrock in the EU through our own AI gateway (ADR-223 v19, v23). It
> needs two virtual keys that an operator mints once per deployment: one for
> sign-ups, one for company names. Code never mints them. Until the sign-up
> key is set, the decision model is off and the score's bands decide alone.

On LangWatch Cloud the AWS credential comes first: langwatch/langwatch-saas#2116
creates it. Do not deploy ADR-223 v23 before both screening keys answer on it.

It needs the gateway's `POST /v1/messages` with Bedrock credentials and the key
setting `traceContent` deployed first. Order: mint the keys, then ship the
organization change with the new secrets in the same rollout.

## Moving to Bedrock EU

Code before ADR-223 v23 asks `/v1/decisions` (OpenAI) or `/v1/systemone`
(TypeSafe); the current code asks `/v1/messages` with a forced tool call, which
the key's Bedrock provider answers. A key serves one of them at a time.

1. Set `SIGN_UP_SCREENING_MODEL=watch`.
2. Point the eval key (`sign-up-screening-eval`) at the Bedrock routing policy,
   allow it the Bedrock provider, and set its `modelsAllowed` to
   `bedrock/eu.anthropic.claude-haiku-5-5`: a key minted for the old route keeps
   its old policy and model until all three change. Then run
   `dev/dogfood/signup-screening` twice: on the tagged prompt, and with
   `SIGNUP_SCREENING_PROMPT_VERSION` set to the version holding `googleSignIn`.
   These are the first runs through the gateway: the numbers in ADR-223 v23 came
   from a script that called Bedrock directly. Continue only when both pass.
3. Mint two new keys bound to the Bedrock provider as below, keeping the old
   keys, and put the new secrets in the store in the same rollout as the
   organization change, once the real call in the Check step answers on each
   new key. The secret is read at process start, so a running old
   pod keeps its old key, but an old pod that restarts after the swap starts on
   the Bedrock key and gets no model answer (`model_failed`, reported) until
   the rollout replaces it; the score decides for it. Keep the rollout short
   and watch those reports. Keep the old keys, and a copy of their secret
   values outside the store, until the rollback window has passed; then revoke
   them.
4. Wait until every api and worker pod runs the new image with the new keys. An
   old pod has no results counter, so its missing answers show nowhere below. If
   the rollout stalls, stay on `watch`. Then move the `production` tag of
   `screening/account-question` to the version holding `googleSignIn` (ADR-223
   v24), which passed the eval in step 2. Not before: an older image refuses
   that prompt and gets no model answer (`prompt_unavailable`).
5. Set `SIGN_UP_SCREENING_MODEL=enforce` again only after an hour that starts
   once step 4 is done and in which the counter below rises under `allow`,
   `unsure` or `refuse` for both subjects, `sign_ups` and `companies`, with no
   result that is a missing answer (`model_failed`, `model_timed_out`,
   `model_capped`, `model_unavailable` or `prompt_unavailable`). When no company
   is created in that hour, create one from a new free account with an ordinary
   name, on an address that is not on the let-in list: a paid member, a let-in
   address, or a name the earlier rules decide never reaches the model. Answers
   on the counter do not replace the pod check in step 4, and neither does a
   passing "Sign-up screening keys" row: it reads the key's model list, which
   looks the same before and after the provider changes.

To roll back, set `SIGN_UP_SCREENING_MODEL=watch` and move the `production` tag
back to the version without `googleSignIn`. Then restore the old secrets and the
previous image and deploy. That image has no results counter, so read the
screening facts instead. Set `enforce` again only after an hour in which the
facts of both a sign-up and a company carry a model answer, and none that asked
the model carries a reason for a missing one. When no company is created in that
hour, create one as in step 5.

## What you set up

| Piece            | Where                                                             | What it holds                                                                     |
| ---------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Bedrock provider | the screening prompt project (`SIGN_UP_SCREENING_PROMPT_PROJECT`) | AWS credentials limited to EU regions, encrypted                                  |
| routing policy   | the same project                                                  | the alias `sign-up-screening` pointing at `bedrock/eu.anthropic.claude-haiku-5-5` |
| sign-up key      | a virtual key in that project                                     | its own per-minute limit, monthly budget, pinned model                            |
| company key      | a second virtual key in that project                              | the same, apart from the sign-up key                                              |
| two secrets      | the app's secret store                                            | `SIGN_UP_SCREENING_GATEWAY_KEY`, `SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY`          |

On LangWatch Cloud the project is `project_000000DSIVAmxwH8cIecM6wy2MRk0`
(`SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT`), the same one that holds the
`screening/account-question` prompt. The organization reaches the gateway at
`LW_GATEWAY_INTERNAL_URL`, then `LW_GATEWAY_PUBLIC_URL`, then
`LW_GATEWAY_BASE_URL`, then the deployment default.

## Steps

1. **Add the Bedrock provider.** In the screening project, open Settings,
   Model providers, add AWS Bedrock with region `eu-central-1` and credentials
   whose IAM policy allows `bedrock:InvokeModel` only on EU inference profiles,
   with an `aws:RequestedRegion` condition naming EU regions only. The EU
   inference profile keeps every call inside EU regions. On LangWatch Cloud this
   is the shared credential from langwatch/langwatch-saas#2116, which allows
   every `eu.anthropic.*` model, so the limit to Haiku is each key's
   `modelsAllowed`, not IAM. Never leave `modelsAllowed` out.
2. **Add the routing policy.** Open AI Gateway, Routing Policies, and create a
   policy scoped to the screening project. Its only provider is Bedrock.
   Under Model name mapping add `sign-up-screening` →
   `bedrock/eu.anthropic.claude-haiku-5-5`. To move to another model later,
   change this target and the keys' `modelsAllowed` in the same step, after the
   eval (`dev/dogfood/signup-screening`) has passed on it.
3. **Mint the sign-up key**, pinned to that policy, with no silent failover
   and its own budget:

   ```bash
   langwatch virtual-keys create --name sign-up-screening \
     --scope project:<screening project id> \
     --routing-mode policy --routing-policy <policy id> \
     --providers-allowed <Bedrock provider id> \
     --budget-limit <usd> --budget-window month --budget-breach block
   ```

   The command prints the key's secret once; it is never shown again. Run it
   in a terminal that records nothing, and keep the secret only until step 6
   puts it in the secret store.

   Then set the rest of its config with
   `PATCH /api/gateway/v1/virtual-keys/<id>` and the body:

   ```json
   {
     "config": {
       "modelsAllowed": ["bedrock/eu.anthropic.claude-haiku-5-5"],
       "rateLimits": { "rpm": 600, "tpm": null, "rpd": 20000 },
       "traceContent": "structural"
     }
   }
   ```

   Pick `rpm` and `rpd` from the sign-up volume; the numbers above are a
   starting point. One sign-up costs about 0.11 USD per 1,000 (about 825 input
   and 60 output tokens). `traceContent: "structural"` keeps the timings,
   tokens, cost and status in the key's traces but never the sign-up text or
   the answer, so no personal data outlives the attempt store's 90 days. Never
   leave it out.

4. **Mint the company key** the same way, in the same project
   (`--scope project:<screening project id>`), named
   `sign-up-company-screening`, with its own budget and limit, and the same
   `PATCH` body: `traceContent: "structural"` on this key too.
5. **Confirm `traceContent` on both keys** before either secret goes into the
   secret store: `GET /api/gateway/v1/virtual-keys/<id>` for each key reads
   `"traceContent": "structural"` in its `config`. A key used while it reads
   `content` can keep sign-up text in its traces.
6. **Set the secrets** `SIGN_UP_SCREENING_GATEWAY_KEY` and
   `SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY` on the api and worker, from the
   secrets steps 3 and 4 printed, through the deployment's secret store. Never paste them in a
   chat, a ticket or a log. Restart.
7. **Check.** On a deployment that runs the Ops checkup, run the connection
   checks: the "Sign-up screening keys" row passes when both keys are set and allow the
   `sign-up-screening` model; it names each key that is refused or missing the
   alias, and the sign-up key when it is not set. A missing company key passes
   with a warning, as the app only warns of it at start. LangWatch Cloud runs no checkup page: ask the gateway
   instead, with the key read from the secret store into the shell and never
   echoed. `GATEWAY_URL` is this deployment's own gateway address, on LangWatch Cloud
   `https://gateway.langwatch.ai`:

   ```bash
   GATEWAY_URL=https://gateway.langwatch.ai
   curl -sS "$GATEWAY_URL/v1/models" \
     -H "Authorization: Bearer $SIGN_UP_SCREENING_GATEWAY_KEY" | jq -r '.data[].id'
   ```

   It lists `sign-up-screening`. The list does not show which provider answers,
   so send one real call too, first on the eval key and then on each screening
   key, with a made-up sign-up:

   ```bash
   curl -sS "$GATEWAY_URL/v1/messages" \
     -H "Authorization: Bearer $SIGN_UP_SCREENING_GATEWAY_KEY" \
     -H "anthropic-version: 2023-06-01" -H "content-type: application/json" \
     -d '{
       "model": "sign-up-screening",
       "max_tokens": 200,
       "messages": [{ "role": "user", "content": "door: email\nemail: sam@acme.io\nname: Sam Jones" }],
       "tools": [{
         "name": "answer",
         "description": "Record the decision on this sign-up.",
         "input_schema": {
           "type": "object",
           "properties": {
             "label": { "type": "string", "enum": ["allow", "refuse"] },
             "refuse_probability": { "type": "number", "minimum": 0, "maximum": 100 }
           },
           "required": ["label", "refuse_probability"]
         }
       }],
       "tool_choice": { "type": "tool", "name": "answer" }
     }' | jq '{model, error, answer: ([.content[]? | select(.type == "tool_use" and .name == "answer") | .input][0])}'
   ```

   Its `answer` holds a `label` and a `refuse_probability`, a percentage from 0 to 100 that
   agrees with the label: `allow` below 75, `refuse` at 40 or above. Anything else,
   such as `refuse` with 0.92, means the key is not ready: do not ship its secret. Then watch a sign-up's screening fact carry a
   model answer rather than `model_unavailable`, and the key's spend move on
   its page.

8. **Read the traces.** Each check through the gateway is a trace in the
   screening prompt project. Its root span, "sign-up screening", holds the
   outcome as metadata: `screening_verdict`, `screening_decided_by`,
   `screening_model_answer` and `screening_refuse_probability` (or
   `screening_no_answer_reason`), `screening_prompt_handle` and
   `screening_prompt_version`. The gateway's span sits under it with timings,
   tokens, cost and status. Neither holds the address, the name or the text.

## What happens when something is wrong

| Situation                                   | Sign-ups                                              |
| ------------------------------------------- | ----------------------------------------------------- |
| sign-up key not set                         | the decision model is off; the score decides          |
| company key not set                         | company names get no model answer                     |
| gateway down, slower than 2 s, 5xx          | no model answer (`model_failed` or `model_timed_out`) |
| key past its per-minute limit (429)         | no model answer (`model_capped`), not reported        |
| key over its budget (402 `budget_exceeded`) | no model answer (`model_capped`), not reported        |
| key refused (401), the provider's own 402   | no model answer (`model_failed`), reported            |
| route or alias the gateway lacks (404, 400) | no model answer (`model_failed`), reported            |
| answer without the `answer` tool call       | no model answer (`model_failed`), reported            |
| label its probability contradicts           | no model answer (`model_failed`), reported            |
| the shared AWS spend stop fired             | no model answer (`model_failed`), reported            |

With no answer the score's bands decide (ADR-223 v18). There is no fallback to
another key or model. A spent budget is quiet by design: watch the key's spend page,
and raise the budget or wait for its window to reset.

On LangWatch Cloud the AWS credential is shared with other LangWatch models and
has its own monthly spend stop (langwatch/langwatch-saas#2116). When that stop
fires, both screening keys lose the model whatever their own budgets, and it
stays off into the next month until an operator reverses the stop. Whoever
operates that credential reverses it; the counter below is what shows it.

The counter `langwatch_sign_up_screening_model_results_total` counts every call
by `subject` (`sign_ups` or `companies`) and `result`: `allow`, `unsure` or `refuse`, or the reason there was no
answer (`model_timed_out`, `model_failed`, `model_capped`,
`model_unavailable`, `prompt_unavailable`). Alert on the share with no answer, for each subject:
timeouts and spent budgets are reported nowhere else.

## Rotate a key

Rotate it on the key's page (or `POST /api/gateway/v1/virtual-keys/<id>/rotate`).
The old secret keeps working for 24 hours after a rotation; put the new secret
in the secret store and restart within that time, or those sign-ups get no
model answer once the old one stops.

## The eval's own key

The eval harness (`dev/dogfood/signup-screening`) asks the same route on a
third key minted the same way, named `sign-up-screening-eval`, so its runs
never spend the production keys' limits or budget. See its README.
