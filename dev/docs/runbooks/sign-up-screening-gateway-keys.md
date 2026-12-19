# Sign-up screening gateway keys

> **Why this exists**: the sign-up screening's decision model asks OpenAI's
> Decisions API through our own AI gateway (ADR-223 v19, v22). It
> needs two virtual keys that an operator mints once per deployment: one for
> sign-ups, one for company names. Code never mints them. Until the sign-up
> key is set, the decision model is off and the score's bands decide alone.

It needs the gateway's `POST /v1/decisions` and the key setting `traceContent`
deployed first. Order: deploy that gateway, mint both keys, set both secrets, then
deploy the organization change.

## Moving from TypeSafe to OpenAI

Code before ADR-223 v22 asks `/v1/systemone`, which only TypeSafe answers; the
current code asks `/v1/decisions`, which only OpenAI answers. A key serves one of
them at a time.

1. Set `SIGN_UP_SCREENING_MODEL=watch`. The new model has not passed the eval
   yet (ADR-223 decision 9).
2. Bind the eval key (`sign-up-screening-eval`) to OpenAI, run
   `dev/dogfood/signup-screening` and re-tune the bands until the gate passes.
   Ship the passing bands.
3. Mint two new keys bound to OpenAI as below, keeping the TypeSafe keys, and
   put the new secrets in the store in the same rollout as the organization
   change. The secret is read at process start, so a running old pod keeps its
   TypeSafe key, but an old pod that restarts after the swap starts on the
   OpenAI key and gets no model answer (`model_failed`, reported) until the
   rollout replaces it; the score decides for it. Keep the rollout short and
   watch those reports. Rebinding the existing keys in place has the same
   window for every pod that does not match. Keep the TypeSafe keys, and a copy
   of their secret values outside the store, until the rollback window has
   passed; then revoke them.
4. Set `SIGN_UP_SCREENING_MODEL=enforce` again.

To roll back, keep `SIGN_UP_SCREENING_MODEL=watch`, restore the TypeSafe
secrets and the bands Jev was evaluated with (0.40 and 0.75), deploy, and only
then set `enforce` again. Jev never decides with the OpenAI bands.

## What you set up

| Piece           | Where                                                             | What it holds                                                            |
| --------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| OpenAI provider | the screening prompt project (`SIGN_UP_SCREENING_PROMPT_PROJECT`) | the OpenAI API key, encrypted, never an app secret                       |
| routing policy  | the same project                                                  | the alias `sign-up-screening` pointing at `openai/gpt-6-luna`            |
| sign-up key     | a virtual key in that project                                     | its own per-minute limit, monthly budget, pinned model                   |
| company key     | a second virtual key in that project                              | the same, apart from the sign-up key                                     |
| two secrets     | the app's secret store                                            | `SIGN_UP_SCREENING_GATEWAY_KEY`, `SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY` |

On LangWatch Cloud the project is `project_000000DSIVAmxwH8cIecM6wy2MRk0`
(`SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT`), the same one that holds the
`screening/account-question` prompt. The organization reaches the gateway at
`LW_GATEWAY_INTERNAL_URL`, then `LW_GATEWAY_PUBLIC_URL`, then
`LW_GATEWAY_BASE_URL`, then the deployment default.

## Steps

1. **Add the OpenAI provider.** In the screening project, open Settings,
   Model providers, add OpenAI and paste the OpenAI API key. On LangWatch
   Cloud, once the OpenAI project with EU data residency is approved, use its
   key and set the provider's base URL to `https://eu.api.openai.com/v1`.
   Until then the standard OpenAI key on the default endpoint (US) is accepted.
   Moving to EU later is a change to this provider's key and base URL only; the
   virtual keys and the code stay as they are.
2. **Add the routing policy.** Open AI Gateway, Routing Policies, and create a
   policy scoped to the screening project. Its only provider is OpenAI.
   Under Model name mapping add `sign-up-screening` →
   `openai/gpt-6-luna`. To move to another model later, change this
   target and the keys' `modelsAllowed` in the same step, after the eval
   (`dev/dogfood/signup-screening`) has passed on it.
3. **Mint the sign-up key**, pinned to that policy, with no silent failover
   and its own budget:

   ```bash
   langwatch virtual-keys create --name sign-up-screening \
     --scope project:<screening project id> \
     --routing-mode policy --routing-policy <policy id> \
     --providers-allowed <OpenAI provider id> \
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
       "modelsAllowed": ["openai/gpt-6-luna"],
       "rateLimits": { "rpm": 600, "tpm": null, "rpd": 20000 },
       "traceContent": "structural"
     }
   }
   ```

   Pick `rpm` and `rpd` from the sign-up volume; the numbers above are a
   starting point. `traceContent: "structural"` keeps the timings, tokens, cost and status in
   the key's traces but never the sign-up text or the answer, so no personal
   data outlives the attempt store's 90 days. Never leave it out.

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
   echoed:

   ```bash
   curl -sS "https://gateway.langwatch.ai/v1/models" \
     -H "Authorization: Bearer $SIGN_UP_SCREENING_GATEWAY_KEY" | jq -r '.data[].id'
   ```

   It lists `sign-up-screening`. Then watch a sign-up's screening fact carry a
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

With no answer the score's bands decide (ADR-223 v18). There is no fallback to
LangWatch's own classifier key. A spent budget is quiet by design: watch the key's spend page,
and raise the budget or wait for its window to reset.

## Rotate a key

Rotate it on the key's page (or `POST /api/gateway/v1/virtual-keys/<id>/rotate`).
The old secret keeps working for 24 hours after a rotation; put the new secret
in the secret store and restart within that time, or those sign-ups get no
model answer once the old one stops.

## The eval's own key

The eval harness (`dev/dogfood/signup-screening`) asks the same route on a
third key minted the same way, named `sign-up-screening-eval`, so its runs
never spend the production keys' limits or budget. See its README.
