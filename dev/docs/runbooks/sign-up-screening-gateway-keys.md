# Sign-up screening gateway keys

> **Why this exists**: the sign-up screening's decision model asks TypeSafe's
> Jev through our own AI gateway, never on `JEV_API_KEY` (ADR-223 v19). It
> needs two virtual keys that an operator mints once per deployment: one for
> sign-ups, one for company names. Code never mints them. Until the sign-up
> key is set, the decision model is off and the score's bands decide alone.

It needs the gateway's `POST /v1/systemone` and the key setting `traceContent`
(langwatch/langwatch#10351) deployed first. Order: deploy that gateway, mint both
keys, set both secrets, then deploy the organization change.

## What you set up

| Piece             | Where                                                             | What it holds                                                            |
| ----------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| TypeSafe provider | the screening prompt project (`SIGN_UP_SCREENING_PROMPT_PROJECT`) | the TypeSafe API key, encrypted, never an app secret                     |
| routing policy    | the same project                                                  | the alias `sign-up-screening` pointing at `typesafe/jev-1.14.0`          |
| sign-up key       | a virtual key in that project                                     | its own per-minute limit, monthly budget, pinned model                   |
| company key       | a second virtual key in that project                              | the same, apart from the sign-up key                                     |
| two secrets       | the app's secret store                                            | `SIGN_UP_SCREENING_GATEWAY_KEY`, `SIGN_UP_COMPANY_SCREENING_GATEWAY_KEY` |

On LangWatch Cloud the project is `project_000000DSIVAmxwH8cIecM6wy2MRk0`
(`SIGN_UP_DECISION_CLOUD_PROMPT_PROJECT`), the same one that holds the
`screening/account-question` prompt. The organization reaches the gateway at
`LW_GATEWAY_INTERNAL_URL`, then `LW_GATEWAY_PUBLIC_URL`, then
`LW_GATEWAY_BASE_URL`, then the deployment default.

## Steps

1. **Add the TypeSafe provider.** In the screening project, open Settings,
   Model providers, add TypeSafe and paste the TypeSafe API key. The
   provider takes no base URL: the gateway calls `https://api.typesafe.ai`.
2. **Add the routing policy.** Open AI Gateway, Routing Policies, and create a
   policy scoped to the screening project. Its only provider is TypeSafe.
   Under Model name mapping add `sign-up-screening` →
   `typesafe/jev-1.14.0`. To move to a new Jev version later, change this
   target and the keys' `modelsAllowed` in the same step, after the eval
   (`dev/dogfood/signup-screening`) has passed on it.
3. **Mint the sign-up key**, pinned to that policy, with no silent failover
   and its own budget:

   ```bash
   langwatch virtual-keys create --name sign-up-screening \
     --scope project:<screening project id> \
     --routing-mode policy --routing-policy <policy id> \
     --providers-allowed <TypeSafe provider id> \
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
       "modelsAllowed": ["typesafe/jev-1.14.0"],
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
| key refused (401), TypeSafe's own 402       | no model answer (`model_failed`), reported            |
| route or alias the gateway lacks (404, 400) | no model answer (`model_failed`), reported            |

With no answer the score's bands decide (ADR-223 v18). On LangWatch Cloud with both
switches on `enforce`, a new account they would allow is held for review instead, and
its card in #new-signups says the AI check could not answer (v26). Not held: a sign-up
while no key is set, as the model was not asked, and one with an invitation, an
established GitHub account or a Google profile's own company domain. The hold does not
end when the model answers again: staff press Accept on each card, or the person takes
a seat in a paying organization. There is no fallback to
`JEV_API_KEY`. A spent budget is quiet by design: watch the key's spend page,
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
