Feature: Routing an Instant Evals judgement across decision models and LLMs

  As the platform
  I want a judge call that carries a route to be answered by the model its slot names
  So that cheap decision models answer what they are sure of and an LLM answers the rest

  Yes-or-no questions are always routed; score and category questions only when the table routes
  their kind (each kind reads an answer's sureness its own way), else they take today's call.

  The router is a synchronous step inside the judge leaf, priced as ADR-190 records
  (dev/docs/adr/190-instant-evals-routed-judgement-is-priced-from-summed-call-cost.md). A call with
  no route takes today's single hosted classifier call. The public route table sends every slot
  to the hosted classifier; the real table and prices are deploy-time configuration. Once a
  deployment configures a route table, the hosted classifier answers only where the table names
  it; each caller still decides whether its call carries a route.

  @unit
  Scenario: A routed LLM judge call is estimated at the price it would be charged
    Given a route and the questions of a call that has not been made
    When its price is estimated
    Then the legs the plan sends first are priced at the route table's prices
    And a gate, a primary and a pair count, and an escalation outside a list of steps does not
    And the sum is priced with the charge's own rules, at the markup, in nano-USD
    And an install off LangWatch Cloud, a call with no question, or one with a kind the table skips, is unrouted

  @unit
  Scenario: A routed call is estimated from the deployed table and prices, whatever it asks
    Given a search, LLM-judge or guardrail route and any number of questions of any kind
    When its price is estimated
    Then each kind is priced on its own slot, and a guardrail as the same check run directly
    And an LLM backend counts the prompt and the text once per question, plus an answer for each
    And a decision model counts the text once for all its questions, and once for kinds that share the send
    And an answer counts the output tokens the backend's prices name, else a fixed allowance
    And a new route table or price list changes the estimate with no code change

  @unit
  Scenario: A switched-off backend is estimated as the one that answers for it
    Given a route whose primary or gate is switched off
    When the price of a call on it is estimated
    Then the primary's first enabled fallback is priced, or the escalation when it has none
    And a gate that is off is not priced, and its questions are priced on the escalation
    And a call no priced backend can answer has no price, never a price of 0

  @unit
  Scenario: An LLM asked how sure it is is estimated with the longer prompt it is sent
    Given an entry with an LLM primary, an escalation and a sureness threshold, and one with an LLM alone
    When the price of a call on each is estimated
    Then the first counts the words that ask how sure the answer is, in the prompt and the tool
    And the LLM that answers alone counts its plain prompt

  @unit
  Scenario: The expected answer length changes the estimate and never the charge
    Given a price list that names the output tokens an answer is expected to write, and one that does not
    When both are read
    Then both are accepted
    And a call is charged and held the same under both, from the tokens it reports
    And only the estimate differs

  @unit
  Scenario: A call nothing hosted here can answer has no estimated price
    Given a deployment with no hosted classifier
    And a judge call of a kind the route table does not route
    When its price is estimated
    Then it has no price, as a run of it is skipped
    And its input tokens are still given

  @unit
  Scenario: A call with no route is estimated on the route it would be given
    Given a route table that names no hosted classifier
    When a call with no route is estimated
    Then it is estimated on the search route, as it would be judged

  @unit
  Scenario: A call with no route keeps today's single classifier call
    Given a judge call with no route
    When it is judged
    Then the hosted classifier is called once, exactly as before the router
    And the judgement carries no routing and no routed cost

  @unit
  Scenario: The public default table sends every slot to the hosted classifier
    Given the route table the repository ships
    When any job, length and mode is routed
    Then the plan asks the hosted classifier alone, with no escalation and no pair

  @unit
  Scenario: The route table refuses a slot without an instant entry
    Given a route table whose slot names no instant entry, or an escalation with neither a threshold nor a gate
    When the deployment starts
    Then the table is refused as malformed, naming the slot, and the judge runs unrouted

  @unit @regression
  Scenario: The route table refuses an entry that can never answer as written
    Given a route table with one of these
      | a pair whose second backend is its primary            |
      | an escalation to its own primary                      |
      | a threshold with neither an escalation nor a gate     |
      | a yes-or-no slot key that is not a bucket or the arithmetic slot |
    When the deployment starts
    Then the table is refused as malformed, naming the slot, and the judge runs unrouted
    And a stray slot key's own entries are checked as every other slot's are

  @unit
  Scenario: A decision-model backend names its model in the table
    Given a route table with a Decisions backend that names no model
    When the deployment starts
    Then the table is refused as malformed, naming the backend, since the code holds no default model

  @unit @regression
  Scenario: The app starts with a malformed route table and the judge runs unrouted
    Given INSTANT_EVAL_JUDGE_ROUTES is set to a value that is not JSON or that the route table refuses
    And INSTANT_EVAL_JUDGE_PRICING is valid or unset
    When the deployment starts
    Then the app starts, as no optional feature's config may stop it
    And one error is logged with the problem code "routes_malformed" and the parse reason, never the value
    And both routing variables are set aside, so the judge runs unrouted as with neither set

  @unit @regression
  Scenario: The app starts with malformed route prices and the judge runs unrouted
    Given INSTANT_EVAL_JUDGE_PRICING is set to a value that is not JSON or not a valid price list
    And INSTANT_EVAL_JUDGE_ROUTES is valid or unset
    When the deployment starts
    Then the app starts
    And one error is logged with the problem code "pricing_malformed" and the parse reason, never the value
    And both routing variables are set aside, so the judge runs unrouted as with neither set
    And with both malformed, each is logged under its own code

  @unit
  Scenario: A route table backend this install cannot bill or call is logged and switched off, and the judge starts
    Given a configured route table
    When a backend a slot or an enabled fallback can reach has no price, key or channel
    Then the judge starts, logging each such backend at error under "route_backend_unpriced" or "route_backend_not_held"
    And that backend is switched off: no route, fallback or send reaches it, and an instant entry naming it fails as not configured
    And bucket bounds must rise with unique names and only the last bucket open
    And no backend may list itself as a fallback
    And an escalation's fallbacks never ask the primary again

  @unit
  Scenario: A routed call needs the hosted classifier key only when its table reaches it
    Given a deployment with no hosted classifier key, whose route table never reaches it
    When a routed call is judged
    Then the router answers it from the backends it can reach
    And a call with no route is refused as not configured where the judge has no default route, as off Cloud

  @unit
  Scenario: A configured route table that names no hosted classifier never reaches it
    Given LangWatch Cloud with the hosted classifier key set
    And a configured route table whose routes, fallbacks and turn decision reach no hosted classifier backend
    When a routed call is judged, or a call with no route arrives
    Then the hosted classifier is never called
    And the call with no route takes the search route, whatever it asks
    And a kind the table names no slot for is skipped as not configured, and start logs it as an error
    And the judge still reports itself configured while the entry the router selects for some search slot can be called, and not configured when none can

  @unit
  Scenario: A router key falls back to the platform's key for its provider
    Given LangWatch Cloud with no router key of its own for a provider
    When it holds the platform's key for that provider
    Then the router's legs for that provider call with the platform's key
    And a router key of its own, when set, wins over the platform's key
    And with neither key set, that provider's legs stay unconfigured
    And a self-hosted install in production builds no leg, even with the platform's keys set

  @unit
  Scenario: A pair names decision models only
    Given a route table pairing an LLM backend, or a pair member whose fallback is an LLM
    When the deployment starts
    Then the table is refused as malformed, since how sure an LLM says it is and a decision model's probability are not one scale

  @unit
  Scenario: A slot is picked by job, length bucket and arithmetic flag
    Given a route table with length buckets and an arithmetic slot
    When a call is routed
    Then its slot is the arithmetic slot for a short arithmetic question, else its length bucket

  @unit
  Scenario: A mode with no usable entry falls back to the next cheaper mode
    Given a slot with no accurate entry, or one whose backend is switched off
    When an accurate call is routed
    Then the balanced entry answers, and instant when balanced is missing too

  @unit
  Scenario: The input view follows the question category from config
    Given a route table mapping the sentiment category, a wording question, to the text view
    When a sentiment call with no view of its own is routed
    Then the plan judges the conversation text only
    And a call naming its own view keeps it

  @unit
  Scenario: The text view is judged only by a decision model allowed to read it
    Given a route table that lets only the Decisions API judge the conversation text
    And lets no backend judge the tools view unless the table allows its kind
    When a question maps to a partial view but its slot plans a model not allowed to read it
    Then the plan judges the full trace instead and the routing names the refused view
    And an escalation always judges the full trace, since an outcome may turn on a tool result
    And a fallback whose kind may not read the view judges the full trace, flagged

  @unit
  Scenario: The tools view is used only when it is shorter than the full trace
    Given a question category the table maps to the tools view, on a backend allowed to read it
    When the rendered tools view has at least as many tokens as the full trace
    Then the plan judges the full trace and the routing names the view as not shorter
    And the mapping from category to view is configuration only, with the full trace as default

  @unit
  Scenario: The length bucket is measured on the chosen view
    Given a long trace whose conversation text is short
    When a text-view call is routed
    Then its bucket comes from the conversation text's tokens

  @unit
  Scenario: A text view the caller did not render judges the full text, flagged
    Given a plan for the text view and a call whose conversation rendering is absent or empty
    When it is judged
    Then the full text is judged and the routing names the missing view

  @unit
  Scenario: A route entry may list its models as steps, and older tables still parse
    Given a route entry that lists two or three steps, each with its backend and all but the last with a threshold
    When the table is read
    Then the first step is its primary, the second its escalation, and the third is asked after them
    And an entry that names a primary and an escalation reads as it did before, as two steps
    And the thresholds and timeouts are the table's, none is in code

  @unit
  Scenario: A list of steps that cannot be asked as written is refused
    Given a route table with one of these
      | fewer than two steps, or more than three                       |
      | a step before the last with no threshold, or a last step with one |
      | the same backend in two steps, or as another step's fallback    |
      | steps beside another primary, a pair or a gate                  |
      | a System One backend with no model                              |
    When the deployment starts
    Then the table is refused as malformed, naming the slot or the backend, and the judge runs unrouted

  @unit
  Scenario: An answer stays at the first step that is sure of it
    Given a route of three steps
    When a step answers a yes or no question with the absolute value of 2p - 1 at or above its own threshold
    Then that answer is the verdict and no later step is asked

  @unit
  Scenario: A route passes an uncertain answer on more than once
    Given a route of three steps whose first two answer under their thresholds
    When the call is judged
    Then the last step's answer is the verdict, however sure it is
    And the cost sums every step that was asked, and the customer pays it at the markup

  @unit
  Scenario: A step is asked only the questions the steps before it were unsure of
    Given a call of two questions and a first step that is sure of one
    When the call is judged
    Then the second and third steps are asked only the other question

  @unit
  Scenario: A step that fails or runs out of time leaves its questions to the next
    Given a route of three steps
    When the first step fails
    Then the second is asked, and its answer is held to its own threshold
    And when the second fails the third is asked, whatever the first answered

  @unit
  Scenario: When the last step gives no answer the latest answer stands
    Given a route of three steps whose last step fails
    When the call is judged
    Then the second step's answer is the verdict, or the first's when the second failed too
    And the routing names the failed escalation

  @unit
  Scenario: When no step answers the call is skipped, never guessed
    Given a route of three steps that all fail
    When the call is judged
    Then there is no verdict, and the skip names the platform's reason

  @unit
  Scenario: A backend sends a refused call once more when its table entry says so
    Given a backend whose table entry sets one retry
    When the provider answers 429 or a 5xx
    Then the same call is sent once more within the backend's own timeout, before the next step is asked
    And a wait on the rate limiter is not counted in that timeout
    And any other refusal, or a backend that sets no retry, is sent once

  @unit
  Scenario: A routed call says how much of a long text its first models read
    Given a question whose route asks an LLM first
    When a call on a text longer than the classifier's cut is read
    Then its judged tokens count the text as the LLM keeps it, once per question
    And a question a decision model answers first counts the classifier's cut
    And a call no LLM is asked first of names no judged tokens

  @unit
  Scenario: A retry waits as long as the refusal asks
    Given a backend whose table entry sets one retry
    When the provider refuses a call with a `Retry-After` that ends within the backend's timeout and a guardrail's limit
    Then the call is sent again after that wait, on what is left of its time
    And a refusal that names no wait is sent again at once
    And when the wait takes all the time left, the call is not sent again and the next step is asked at once
    And the time left for a guardrail's first step is that step's limit, not the backend's timeout
    And a call stopped during the wait is not sent again

  @unit
  Scenario: A wait named as a date is read as the time left until then
    Given a refusal whose `Retry-After` is a date
    When the wait is read
    Then it is the time from now until that date, and none for a date already past
    And a header that names neither seconds nor a date names no wait

  @unit
  Scenario: A backend can judge an evaluator's yes or no question with the search prompt
    Given an LLM backend whose table entry reads yes or no questions as a search
    When an evaluator's yes or no question reaches it
    Then it is sent the search prompt, and a backend without the setting is sent the evaluator's own

  @unit
  Scenario: A System One backend is asked through the gateway's own route
    Given a backend of the System One kind that names its model
    When its leg is asked
    Then the gateway receives the text and the questions on /v1/systemone with the virtual key
    And its probabilities and tokens are read as a decision model's
    And without a gateway the backend is logged and switched off, and the judge starts

  @unit
  Scenario: A Decisions call on LangWatch's key caches only what it marks
    Given a Decisions backend billed to LangWatch
    When its leg is asked
    Then the request turns the prompt cache to explicit, so no cache write is billed for a prompt sent once

  @unit
  Scenario: An LLM call pays for no cache write
    Given an OpenAI model that charges for writing a prompt to its cache
    When a question of any kind, a scenario verdict or a turn decision is sent to it, with or without a reasoning effort
    Then the request turns the prompt cache to explicit, as a Decisions call does
    And a model of another provider, or one that does not charge for cache writes, is sent no cache setting

  @unit
  Scenario: A route of steps is estimated at the share of calls each step gets
    Given a route of steps whose later steps name the share of calls expected to reach them
    When the price of a call on it is estimated
    Then each later step adds its price times that share, and a step that names none counts in full
    And a decision step is priced on the text it is sent, the full one where its kind is refused the view
    And the charge is what the steps that were asked cost, never the estimate

  @unit
  Scenario: A routed call's worst case counts every step of its route
    Given a route of three steps
    When the most a call on it can cost is read
    Then it is the sum of every step's worst case, whatever share of calls is expected to reach it

  @unit
  Scenario: A sure decision-model answer stays
    Given a plan that escalates unsure answers to an LLM
    When the decision model answers with a probability far from one half
    Then its verdict is kept and the LLM is not called

  @unit
  Scenario: An unsure decision-model answer escalates to the LLM leg
    Given a plan that escalates when the absolute value of 2p - 1 is below the threshold
    When the decision model answers inside that band
    Then the LLM answers, the judgement counts one escalation and the cost sums both calls

  @unit
  Scenario: The confident pair keeps the more confident answer
    Given a plan that pairs two decision models in parallel
    When both answer
    Then the verdict further from one half is kept, the primary on a tie, and both calls are paid
    And for a score or category the surer answer by its kind's sureness rule is kept

  @unit
  Scenario: A judgement reports the cut only of the legs whose verdicts it returns
    Given a decision model that cut the text and answered unsure, escalated to an LLM that read the whole text
    When the judgement is returned
    Then it carries no size before and after a cut, as the verdict came from the whole text
    And a pair's judgement carries the cut of the leg whose answer was kept, never the one that lost
    And of several cuts in one judgement the one that dropped the most is reported

  @unit
  Scenario: A gate names a hosted classifier backend and an escalation, nothing else
    Given a route table whose entry carries a gate
    When the deployment boots
    Then the entry must name an escalation, and neither a threshold nor a pair
    And the gate's backend must be a hosted classifier backend with no fallbacks
    And the gate's question must be one the code names, and its threshold at most the question's top level
    And the gate's backend needs a price and a key like any backend the entry can call
    And an entry whose gate backend is switched off is unusable, so its mode falls back

  @unit
  Scenario: The gate reads a frozen framing of the case
    Given a gated plan
    When a question is routed
    Then the gate's backend is asked one score question about how hard the case is to judge
    And its levels are sent by name, easiest first, and the score read back is the weighted mean level index
    And a level read back in another case or with surrounding space counts as that level
    And a question that names its levels with any range other than 0 to the last level index is refused before any call
    And it reads the job, the question's first 3,000 characters and the full text
    And a text over 12,000 characters is shown as its first and last 6,000 with the cut length between
    And the wording and the cut are fixed under the question's name, so a threshold keeps its meaning

  @unit
  Scenario: A gate sends an easy case to the primary alone and the rest to the escalation alone
    Given a gated plan with a threshold
    When the gate scores the case under the threshold
    Then the primary answers alone, however unsure, and the escalation is not called
    When the gate scores the case at or above the threshold
    Then the escalation answers alone on the full text, and the primary is not called
    And the judgement counts no escalation, flags the branch taken and sums the gate's cost and that one call's
    And the gate's limiter wait counts toward the judgement's limiter wait, with that one call's
    And a gated plan never shares its first send with another kind's plan

  @unit
  Scenario: A gate that gives no score sends the case to the escalation
    Given a gated plan
    When the gate fails, runs past its timeout or answers with no readable score or a level outside its question's
    Then the escalation answers alone, the routing flags that no score was read
    And whatever the gate billed is still billed

  @unit
  Scenario: A gated branch that cannot answer is answered by the other backend, flagged
    Given a gated plan
    When the gate picks the primary and the primary cannot answer
    Then the escalation answers, flagged as a failed primary and counted as one escalation
    When the gate picks the escalation and the escalation cannot answer
    Then the primary answers, flagged as a failed hard branch
    And when neither answers the judgement is skipped with the platform's skip reason, the gate still billed
    And a branch whose backend lists the other as a fallback still asks each backend at most once

  @unit
  Scenario: A gate rates each question of a call on its own
    Given a gated plan and a call that asks two yes-or-no questions
    When the call is routed
    Then the gate is asked once per question, since it reads the question as the task
    And the easy question is answered by the primary and the other by the escalation, side by side
    And the judgement's limiter wait is the longest gate send's and the longer branch's, never their sum

  @unit
  Scenario: A kind the table does not route takes today's classifier call
    Given a route table with no routes for score or category questions, as the public one ships
    When a routed call asks a score or category question, alone or beside yes-or-no questions
    Then the whole call takes today's single classifier call, priced at the routed rate
    And the same holds for a malformed score or category question, so no text is sent twice

  @unit
  Scenario: A score or category question takes its kind's slot, else the kind's default
    Given a route table with score and category routes
    When a score or category question is routed
    Then the plan takes the job's slot the kind names for the bucket or arithmetic call
    And an arithmetic call the kind does not route apart takes its length bucket's slot
    And any slot the kind leaves out takes the kind's default, with the kind's sureness rule

  @unit
  Scenario: A sure score or category answer stays, by its kind's sureness rule
    Given a plan that escalates unsure score or category answers to an LLM
    When a score's spread is small against half its range, or a category's top option is well ahead of the runner-up
    Then the decision model's verdict is kept and the LLM is not called

  @unit
  Scenario: An unsure score or category answer escalates to the LLM leg
    Given a plan that escalates when an answer's sureness is below the threshold
    When a score is widely spread or has no distribution, or a category's top two options are close
    Then the LLM answers with a score in the range or one offered label, compared with nothing and not asked how sure it is
    And when the LLM answers nothing readable the decision model's verdict is kept, flagged

  @unit
  Scenario: An unsure LLM primary escalates on how sure it says it is
    Given a plan whose primary is an LLM and which escalates below a sureness threshold
    When a yes-or-no, score or category question is judged
    Then the same single call asks, after the reasoning and the answer, how likely the answer is right from 0 to 100
    And its sureness is that number's distance above 50 over 50, so 50 or less is 0 and 100 is 1
    And an answer under the threshold is judged by the escalation on the full text, with both calls billed
    And an answer at or over the threshold is kept and the escalation is not called

  @unit
  Scenario: An LLM primary that does not say how sure it is escalates
    Given a plan whose primary is an LLM and which escalates below a sureness threshold
    When the number is missing, out of range or not a number
    Then the answer has a sureness of 0 and escalates, with no error and no dropped answer
    And when the escalation fails too, the primary's answer is kept, flagged

  @unit
  Scenario: Only an LLM answer the router compares is asked how sure it is
    Given routes where an LLM answers alone, as the escalation or behind a gate
    When the call is judged
    Then the LLM's prompt and tool are the ones sent without the sureness field, and its answer stands
    And an LLM that answers for a decision primary that is down is asked, only for the kinds that escalate
    And a guardrail is asked wherever the same check run directly is
    And an LLM that stands in for the primary and is the escalation itself is not asked, since its answer is final
    And a send's worst case counts the longer prompt only where the number is asked

  @unit
  Scenario: A model that already answered a question is not asked it again
    Given a decision primary that is down and an LLM that answers in its place, unsure
    When that LLM is also the escalation, or a fallback of an escalation that is down
    Then its answer is kept and it is neither asked nor billed a second time
    And a fallback of the escalation is still asked the questions it did not answer
    And the questions that fallback leaves out go to the next one, a decision model as an LLM
    And no failed escalation is named when the escalation's own model already answered
    And on a route of steps, a fallback that answered for one step is not asked behind another
    And a guardrail's one retry is not spent on a model with no question left to answer

  @unit
  Scenario: What an escalation's fallback leaves out goes to the next one
    Given a primary that fails for every question, on a plan with a threshold or a gated plan's easy branch
    And an escalation that is down, whose first fallback is a decision model and whose second is an LLM
    When the decision model answers one of three questions
    Then the LLM is asked the other two, and the first keeps its answer
    And all three count as escalated

  @unit
  Scenario: How sure an LLM says it is never reaches a verdict
    Given an LLM primary that says it is 70 percent sure and is kept
    When the verdict is read
    Then yes or no is still a probability of one or zero, a score its number and a category its label
    And the stated number is in no field of the verdict

  @unit
  Scenario: A route table takes an LLM primary with an escalation and a threshold
    Given a route table whose entry has an LLM primary, an escalation and a threshold
    When the judge starts
    Then the table is accepted and the entry routes
    And a pair with an LLM backend is still refused

  @unit
  Scenario: Questions of several kinds in one call are routed per kind and merged in order
    Given a routed call asking yes-or-no, score and category questions
    When it is judged
    Then each kind is planned on its own, and the kinds are judged side by side
    And kinds whose plans share a decision-model first send send the text once with all their questions
    And a first send is shared when the primary, pair partner, input view and fallbacks are the same
    And each kind escalates from that shared answer by its own sureness rule and threshold
    And a kind the shared send answered none of is treated as its own failed send: fallbacks, then escalation
    And kinds whose plans start elsewhere send on their own, and an LLM leg still asks one question per call
    And the verdicts come back in the order asked with tokens and cost summed and each flag naming its kind
    And a kind whose run threw while another answered is a skip of that kind, keeping the paid parts billed
    And a caller's stop carries every part's paid spend

  @unit
  Scenario: A backend that is down falls back to its configured fallback
    Given a primary whose backend is unavailable and a fallback configured for it
    When the call is judged
    Then the fallback answers and the routing names the fallback taken

  @unit
  Scenario: An LLM leg that fails keeps the primary verdict, flagged
    Given an unsure primary answer and an escalation that times out
    When the call is judged
    Then the primary verdict is kept and the routing names the failed escalation

  @unit
  Scenario: A leg past its own timeout is a failed leg, not a stopped page
    Given a decision-model leg that does not answer within its backend's timeout
    When the call is judged
    Then that leg fails as provider unavailable and its fallbacks are tried
    And the legs already paid for stay in the judgement's cost
    And only the caller's own stop is rethrown
    And time spent waiting on the rate limiter does not count against the provider timeout

  @unit
  Scenario: Decisions and LLM legs draw on the rate limiter too
    Given a routed call whose plan escalates two unsure questions to an LLM
    When it is judged
    Then the Decisions send and each LLM send wait on the rate limiter first
    And the hosted Decisions leg sends once per permit, never retrying past it
    And each leg kind draws on its own per-project share under the deployment's global cap

  @unit
  Scenario: A caller's stop keeps the legs already paid billed
    Given a routed call whose first leg answered and was paid
    When the caller stops it while a later leg is in flight
    Then the stop still reaches the caller as a stop
    And it carries what the paid legs spent, which the stopped batch bills
    And a send already in flight that answers after the stop is billed in it too
    And a judge call records that spend under a request id of its own, never the retry key
    And the redelivery under the same key is billed too, since its providers charge it again

  @unit
  Scenario: Nothing answered gives the last backend's skip reason
    Given every backend of the plan fails
    When the call is judged
    Then the judgement is skipped with the platform's skip reason, never a provider's text

  @unit
  Scenario: A refusal goes on to the next model like any failed answer
    Given a route whose first model refuses to judge a text
    When the call is judged
    Then the next model is asked the same questions, and its answer stands
    And the model that refused is asked once, even where the table lets it retry
    And the tokens the refusal used are billed, as the provider charges them

  @unit
  Scenario: Only the questions a model refused go on to the next one
    Given a model that answers one question of a call and refuses the other
    When the call is judged
    Then the next model is asked the refused question alone
    And this holds for a send that several kinds of question share too

  @unit
  Scenario: A refusal is counted by model, apart from an outage
    Given a route where one model refuses a text and another is down
    When the call is judged
    Then the routing counts the refused questions under the model that refused them
    And its flag names "classifier_refused", and the outage's names "classifier_provider_unavailable"
    And the model that was down counts no refusal

  @unit
  Scenario: When every model refuses, the judgement says the text was refused
    Given a route whose models all refuse the text
    When the call is judged
    Then it is skipped as "classifier_refused" and names each question without a verdict
    But when the last model asked is down, it is skipped as "classifier_provider_unavailable"

  @unit
  Scenario: The reason a call gives does not depend on the order of its questions
    Given a call without an answer, where one question was refused and another met an outage
    When the call is judged
    Then it is skipped as "classifier_provider_unavailable", whichever question came last
    But when every question was refused, it is skipped as "classifier_refused"

  @unit
  Scenario: A model that refused a question is not asked it again
    Given two steps of a route that share a fallback
    When that fallback refused the question after the first step
    Then it is not asked the question again after the second
    But a shared fallback that was down is asked again

  @unit
  Scenario: A switched-off model leaves the refusal before it as the reason
    Given a route whose first model refuses and whose fallback is switched off
    When the call is judged
    Then it is skipped as "classifier_refused" and names the question

  @unit
  Scenario: A refused question goes where its own kind's route sends it
    Given two kinds of question that share the first send, and a later step for one of them
    When the model refuses the question of the kind without a later step
    Then that question goes to the model's fallback, whichever kind came first

  @unit
  Scenario: A pair's other answer settles a refused question
    Given two models asked side by side, where one refuses a question
    When the other model answers it
    Then that answer stands and no fallback is asked
    But when the other model gives no answer, the fallback is asked once
    And a guardrail does not wait for the other model before it asks the fallback

  @unit
  Scenario: An LLM that refuses a text says so, and its tokens are billed
    Given an LLM whose answer is a refusal, or one its provider's content filter stopped
    When it is asked one question
    Then the question is skipped as "classifier_refused" with the tokens the answer reports
    And one log line counts it with the model and the reason, never the text

  @unit
  Scenario: The LLM legs send one forced yes-or-no tool call and read it back
    Given an Anthropic Messages backend and an OpenAI Responses backend
    When each is asked one yes-or-no question
    Then each request forces the evaluation tool, and the answer is read from its result
    And a refused key, a rate limit and an outage map to the platform's skip reasons

  @unit
  Scenario: An LLM leg tells the caller when it shortened a text too long for it
    Given an LLM backend and a text far longer than its content budget
    When it is asked one question
    Then it sends the text cut to its budget, keeping both ends
    And its answer carries the size of the text before and after the cut, in estimated tokens
    And the cut is logged
    And a text within the budget carries no such size

  @unit
  Scenario: A reasoning effort is sent only when the backend sets one
    Given an OpenAI Responses backend whose table entry sets a reasoning effort
    When its leg is asked
    Then the request names that effort, and the reasoning tokens it reports are billed as output
    And an effort other than none raises the request's output cap from 8,000 to 32,000 tokens
    And an answer the provider stopped before the evaluation call is no answer, its tokens billed and its stop reason logged
    And a backend that sets none sends the request it sent before, with no effort named
    And the table refuses an effort on any other backend kind, or one the provider does not name

  @unit @regression
  Scenario: A backend that reasons waits long enough to write its output cap
    Given an OpenAI Responses backend whose table entry sets a reasoning effort other than none
    When the table is read
    Then its timeout defaults to 300,000 ms where the entry names none
    And an entry that names a shorter timeout is refused, naming the backend and the floor
    And a backend with no effort, or effort none, keeps the 30,000 ms default
    And an LLM backend may set its own output cap, sent on every call and refused on any other kind
    And a reasoning backend with its own cap needs only the time to write it at 50 tokens a second, its default timeout
    And an answer cut at that cap is no answer, its tokens billed, so the backend's fallback answers

  @unit
  Scenario: The LLM legs send one forced score or category tool call and read it back
    Given a score or category question on an Anthropic Messages or OpenAI Responses leg
    When it is asked
    Then the forced evaluation tool takes a number bounded by the range, or a label from the offered names
    And a score's framing names the asked scale and maps a scale the prompt states onto it
    And a number outside the range, or a name never offered, is no answer rather than a guess

  @unit @regression
  Scenario: A routed judgement carries the output tokens of every paid leg
    Given a routed call whose legs report input and output tokens
    When it is judged as one kind, or as several kinds merged
    Then the judgement carries the summed output tokens of every paid leg beside its input tokens
    And the priced fact the judge records carries them too, at the same price as before

  @unit @regression
  Scenario: A stopped routed call bills its paid legs' output tokens too
    Given a routed call whose paid legs reported output tokens
    When the caller stops it
    Then the stop carries the paid legs' output tokens beside their input tokens and cost
    And the priced fact the judge records for the stop carries them

  @unit
  Scenario: A routed judgement is priced from the summed cost of every call
    Given a routed judge call whose legs cost a known amount
    When it is priced
    Then the priced fact carries that cost times the markup, under the router's model and rate

  @unit
  Scenario: A decision-model leg is billed for its output tokens too
    Given a Decisions or Jev backend priced with an output rate
    When its leg answers and its provider reports input and output tokens
    Then the leg costs its input tokens at the input rate plus its output tokens at the output rate
    And a leg that reported output tokens alone is billed for them
    And an own decision model still bills nothing to LangWatch
    And a call with no route is still priced from its input tokens alone, as before

  @unit @regression
  Scenario: A long-context tier that names no output rate keeps the base output rate
    Given a backend priced at ten dollars per million output tokens, with a long-context tier that sets only an input rate
    When a leg past the tier's bound reports output tokens
    Then its output tokens are billed at ten dollars per million, never at zero
    And a tier that sets its own output rate is billed at that rate

  @unit
  Scenario: Every judgement a routed call returns carries its cost
    Given a call that carries a route but asks a question the router does not route
    When the hosted classifier answers it
    Then the judgement carries the classifier's cost at its routed price
    And a run whose calls all carry a route never prices some of its tokens at zero

  @unit
  Scenario: A page event without a routed cost still reads and prices from tokens
    Given a page_judged event written before the router
    When it is read
    Then its routed cost reads as zero and its spend is priced from its input tokens

  @unit
  Scenario: The router flag is on by default on LangWatch Cloud
    Given the feature flag registry
    When the router flag is read with no targeting rule on LangWatch Cloud
    Then it is on, so the LLM-judge caller sends a route

  @unit
  Scenario: The router flag is off by default on a self-hosted install
    Given a self-hosted install, where IS_SAAS is unset
    When the router flag is read with no operator row and no override
    Then it is off, so the LLM-judge caller sends no route
    And the judge picker names LangWatch's hosted model LangWatch Instant (preview), never LangWatch Evals (preview)
    And an operator can still switch it on for the install

  @unit
  Scenario: Routed search has its own rollout flag, off everywhere by default
    Given the feature flag registry
    When the search router flag is read with no targeting rule, on LangWatch Cloud or self-hosted
    Then it is off, so no judged query sends the "search" route until a rule turns it on

  @unit
  Scenario: Routed Instant has one umbrella flag, off everywhere by default
    Given the feature flag registry
    When the routed Instant flag is read with no targeting rule, on LangWatch Cloud or self-hosted
    Then it is off, so no run, judged query, yes or no judge or API call sends the "search" route

  @unit
  Scenario: The queries-only flag keeps its scope
    Given the feature flag registry
    When the search router flag is read
    Then it is still a product flag, off everywhere, that routes judged queries alone
    And its text says the routed Instant flag routes queries too

  @unit
  Scenario: Every Instant call has its own routing flag, off everywhere by default
    Given the feature flag registry
    When the every-call flag is read with no targeting rule, on LangWatch Cloud or self-hosted
    Then it is off, so no score, category, mixed or guardrail call is routed until a rule turns it on

  # --- The routed search call: one read every caller asks before it sends the route ---

  @unit
  Scenario: A yes or no call routes with the search route when the table reaches an LLM
    Given an install on LangWatch Cloud whose route table sends a search slot to an LLM
    When a call of up to 20 yes or no questions asks whether it routes
    Then the answer is routed, with the most the call can cost us in nano-USD

  @unit
  Scenario: A call with no search table sends no route
    Given a route table whose search slots reach only the hosted classifier, or an install off LangWatch Cloud, or a backend with no price
    When a call asks whether it routes
    Then the answer is unrouted, so no caller names a kept classifier answer as a routed one

  @unit
  Scenario: A call routes only where an enabled LLM can be reached
    Given a search slot whose only LLM is disabled, or one that reaches an LLM only as the hosted classifier's fallback
    When a call of yes or no questions asks whether it routes
    Then a disabled LLM never makes it route, and an enabled fallback LLM does
    And only the call's own bucket counts: a bucket with no enabled backend, fallback or escalation is unrouted
    But with no hosted classifier it is routed while any bucket reaches an LLM, since the judge routes it anyway
    And a switched-off primary still routes to its enabled fallback or escalation, as the router asks them

  @unit
  Scenario: Score, category and mixed calls send no route
    Given a call with a score question, a category question, a mix of kinds, no question or more than 20
    When it asks whether it routes as a yes or no call, on an install with a hosted classifier
    Then the answer is unrouted, so it keeps the single classifier call

  @unit
  Scenario: Every kind of call routes when the caller asks for every call
    Given a route table with score and category slots
    When a score, a category, a mix of kinds or more than 20 questions asks whether it routes as every call
    Then the answer is routed, at the summed worst case of each kind's own plan
    And a mix routes when any of its kinds reaches an LLM
    And no question, or a kind the table names no slot for, is still unrouted

  @unit
  Scenario: Every call routes where no hosted classifier can answer
    Given a route table that names no hosted classifier
    When any call asks whether it routes
    Then the answer is routed whatever the caller's flags say, and says it is the only answer there is

  @unit
  Scenario: A guardrail check is planned as the same check run directly
    Given a route table whose slots gate, pair or escalate
    When a guardrail check of any kind is planned on the search or the llm_judge job
    Then its plan is the direct check's: the same models, gate, pair, escalation and fallbacks
    And it differs only in the 5 seconds its first try may take

  @unit
  Scenario: A guardrail asks the model of the same check run directly
    Given a route table with no hosted classifier
    When the same check runs directly and as a guardrail
    Then both ask the same model and give the same answer at the same cost

  @unit
  Scenario: A guardrail's first try has 5 seconds, then its fallback is asked once
    Given a guardrail whose first model has a fallback and does not answer
    When 5 seconds pass
    Then the fallback is asked, with the time that is left of the 12 seconds
    And its answer is the guardrail's answer
    But a model with no other model left to ask keeps its own timeout within the 12 seconds

  @unit
  Scenario: A guardrail's first try is short only while another model can still be asked
    Given a guardrail whose route may ask fallbacks, a pair or an escalation
    When its first model is asked
    Then it has 5 seconds where a fallback or the escalation can still be asked after it
    And it keeps its own timeout where the only ones named are switched off or asked beside it
    And of two models asked side by side with one fallback, one is short and keeps the retry
    And the other keeps its own timeout, so an answer after 5 seconds still counts

  @unit
  Scenario: A gate before a guardrail's first try leaves time for the second model
    Given a guardrail whose route has a gate, and a gate that does not answer
    When 2 seconds pass
    Then the first model is asked for 3 seconds, the rest of the first try's 5 seconds
    And the second model is asked after 5 seconds, with 7 of the 12 seconds left

  @unit
  Scenario: A guardrail asks at most two models in turn
    Given a guardrail whose route lists no steps, and whose first model has a fallback and an escalation
    When the first model and the fallback fail, or the fallback's answer is unsure
    Then no third model is asked, and an unsure answer is the guardrail's answer
    And the same check run directly still asks the escalation

  @unit
  Scenario: A guardrail escalates an unsure first answer, and keeps it when the escalation gives none
    Given a guardrail whose first model answers under the threshold and whose route has an escalation
    When the escalation answers, fails or has given no answer 9 seconds into the check
    Then an answer of the escalation is the guardrail's answer, as in the same check run directly
    And without one the first answer is, flagged, and the check is not a timeout
    And the time a send waits on the rate limiter counts in its limit
    And both sends are billed

  @unit
  Scenario: A guardrail takes every step of its route within its 12 seconds
    Given a guardrail on a route of three steps
    When its steps answer unsure, fail or give no answer
    Then it asks the same steps as the same check run directly, and answers alike
    And the first step has at most 5 seconds and a second with a third after it ends by 6 seconds into the check, fallbacks included
    And a fallback is asked only in what is left of its step's time, and never takes a later step's turn
    And the same holds for a fallback asked the questions a first send shared with another kind left out
    And the wait to hold a send's worst case counts in its step's time

  @unit
  Scenario: A guardrail returns its latest answer when time runs out before the last step
    Given a guardrail on a route of three steps that holds an unsure answer
    When the third step has given no answer 9 seconds into the check, or under 2.5 seconds are left to start it in
    Then the latest answer is the guardrail's answer, flagged, and the check is not a timeout

  @unit
  Scenario: A guardrail waits longer for a question that has no answer yet
    Given a guardrail of two questions on a route of three steps
    When a step answers one question and nothing has answered the other
    Then the last step may take until 11.5 seconds into the check to answer it
    And when it gives none, the answers the guardrail has are returned

  @unit
  Scenario: A guardrail with no answer from any step is not judged
    Given a guardrail on a route of three steps where no step answers
    When 12 seconds pass
    Then the check is skipped as timed out, never passed

  @unit
  Scenario: A guardrail goes on past a model that refuses the text
    Given a guardrail on a route whose first model refuses the text
    When the check runs
    Then the next model is asked in the time that is left, and its answer stands
    And when every model refuses, the check is skipped as "classifier_refused", never passed

  @unit
  Scenario: A model that runs out of its time says so, and a slow refusal does not
    Given a model that sends no headers, stops in the middle of its answer or answers 503 late
    When its time runs out, or its 503 arrives
    Then the first two are timeouts, whatever the clock says, and the 503 is a failure of the provider

  @unit
  Scenario: A guardrail with no answer in 12 seconds is not judged
    Given a guardrail whose first model and fallback both give no answer
    When 12 seconds pass
    Then the check is skipped as timed out, never passed, and what its sends paid is kept
    And a model whose own shorter limit ran out is a timeout too
    And a first try that ran out of time before a failing fallback is a timeout too
    But two models that fail, however slowly, say their provider is unavailable
    And a stop by the caller is the caller's stop, not a timeout

  @unit
  Scenario: The deployed prices may set the rates of a routed run's maximum
    Given route prices that name a rate per judged token and an amount per question
    When a routed call is asked for
    Then the answer carries those rates, and a run's maximum is made of them
    And prices that name none keep the shipped token rate

  @unit
  Scenario: A routed call is held at its worst case
    Given a plan that may send a gate, a primary, a pair, an escalation and their fallbacks
    When the call's ceiling is read
    Then it is the sum of the worst case of every send the plan may make
    And no pattern of failing and answering legs bills more than that ceiling

  @unit
  Scenario: A free organization is admitted for a routed call only if its worst case fits
    Given a free organization that has spent part of its dollar
    When a call with the "search" route arrives whose worst case at the markup passes what is left
    Then it is answered unrouted by the classifier, as the same call is today, and never refused for its worst case
    And a free organization that has spent its whole dollar is still refused as the free budget exhausted
    And a usage-billed organization, an unrouted call and an "llm_judge" call are admitted as before

  @unit
  Scenario: Concurrent routed calls of a free organization share the dollar
    Given a free organization with room for one routed call's worst case at the markup
    When several routed calls arrive together
    Then exactly one is sent routed and the rest are answered unrouted by the classifier
    And none is refused while the classifier's own worst case still fits
    And while it is in the air the one routed call holds its worst case in the store the runs' holds use

  @unit
  Scenario: A routed single call counts the holds the runs and queries took
    Given a free organization whose room is partly held by a run
    When a routed call arrives whose worst case no longer fits beside that hold
    Then it is answered unrouted, and a hold taken by the call counts for the runs and queries too

  @unit
  Scenario: A routed single call settles its hold to the real charge
    Given a routed call that holds its worst case
    When it is answered, or stopped after paid legs
    Then its hold is lowered to the price it was charged
    And that hold stands until the spend row that counts the charge releases it

  @unit
  Scenario: A routed single call's hold is never below its charge
    Given a free organization's routed call whose plan may send a primary, its fallback and an escalation
    When any of them answer, at any price up to their worst case
    Then the whole plan's worst case was held before the first send
    And that hold is at least what the call is charged
    And a call that names its own mode is held at that mode's backends

  @unit
  Scenario: A routed single call releases its hold when it fails or is skipped
    Given a routed call that holds its worst case
    When it throws, is aborted before any leg was paid, or is skipped and billed nothing
    Then its hold is released

  @unit
  Scenario: A routed single call's hold lapses when its process dies
    Given a routed call that holds its worst case and whose process dies
    When the hold's lifetime has passed
    Then the hold is gone and a later routed call fits again

  @unit
  Scenario: Only a routed search call of a free organization holds its whole plan
    Given a usage-billed organization, a call with no route or another job's route, and a call the leaf names no worst case for
    When each is judged
    Then the usage-billed organization's call takes no hold
    And every other call holds as a judge call does without the routed Instant flag

  @unit
  Scenario: A routed call that does not fit holds the classifier's worst case instead
    Given a free organization and a routed call whose worst case does not fit its dollar
    When the judge answers it unrouted by the classifier
    Then the classifier's worst case is held before it is sent, as for any unrouted call
    And a skip the classifier gives is answered as that skip, never as a spent budget
    And a call whose unrouted worst case does not fit either is refused as the free budget exhausted, and nothing is sent

  @unit
  Scenario: A routed call that does not fit is refused where no classifier can answer it
    Given a free organization, a routed call whose worst case does not fit its dollar, and an install with no hosted classifier
    When the call is judged
    Then it is refused as the free budget exhausted, nothing is sent and no hold is left

  @unit
  Scenario: A call that carries no route is held and refused as a routed one where no classifier is
    Given a free organization, a call that carries no route, and an install with no hosted classifier
    When the call is judged
    Then the worst case of the route it takes is held before it is sent, and settled to what it cost
    And a call whose worst case does not fit the dollar is refused, and nothing is sent

  @unit
  Scenario: A hold store that fails sends no routed call, and keeps a paid verdict
    Given a free organization and a hold store that cannot be reached
    When a routed call arrives
    Then nothing is sent, routed or unrouted, nothing is charged, and the call fails as not answered
    And a call already answered keeps its paid verdict when its hold cannot be settled or released

  @unit
  Scenario: A routed call answered unrouted is not kept as a routed answer
    Given a free organization and a routed call whose worst case does not fit its dollar
    When the judge answers it unrouted by the classifier
    Then the answer says the route was dropped, and the caller keeps no result under the routed key

  # --- A judged query's cost ceiling (ADR-190 decision 13) ---

  @unit
  Scenario: Under a cost ceiling each send holds its worst case first
    Given a routed call that carries a cost ceiling with room left
    When the router sends a leg
    Then it first holds that send's worst-case cost on the ceiling
    And once the send answers the hold is swapped for what the send was billed
    And a gate send holds its worst case on the gate's own framed text, settled like any send
    And a gate the ceiling refuses is not sent, so its question goes the hard way, flagged "cost_ceiling"
    And a long trace is held at what its channel can send, so it is not refused for bytes it never sends
    And a send billed past its worst case, the unrouted classifier call included, is logged at error

  @unit @regression
  Scenario: A send that throws frees its hold on the ceiling
    Given a routed call that carries a cost ceiling with room left
    When an unrouted classifier call throws, or a routed send throws before it went out
    Then the send's hold is let go with nothing billed for it
    And no send waiting on the ceiling behind it waits forever

  @unit @regression
  Scenario: A provider call that went out with no usage back keeps its hold on the ceiling
    Given a routed call, a completion or a scenario verdict that carries a cost ceiling
    When an LLM or Decisions call times out, loses its socket or is stopped by its caller after it
      was sent, so no usage comes back
    Then the channel marks the skip as usage unread, and a provider's refusal is not
    And its send settles on the ceiling at its whole hold, so the room left for the next send shrinks
    And the customer is billed nothing for that call until its usage is known

  @unit
  Scenario: A classifier answer whose usage was lost keeps its hold on the ceiling
    Given a routed call that carries a cost ceiling and is answered by the hosted classifier
    When a send is answered 200 and its body or its usage is lost
    Then the send settles on the ceiling at its whole hold, even where a later attempt answers
    And one whose every answer was read settles at its cost

  @unit
  Scenario: A send given up on is left to finish and its tokens are reported late
    Given an LLM or Decisions call that passed its time limit, or whose caller stopped
    When the provider's answer lands while the send is still open
    Then its tokens are reported to the caller that gave up on it, once
    And a stop by the caller in the middle of the answer is the caller's stop, not a failed answer
    And one that never lands, or lands as an outage or a cut answer, is logged at error as unbilled, once
    And one that lands as a refusal is neither billed nor logged

  @unit
  Scenario: A send that is lost before its time limit is logged as unbilled
    Given a routed LLM or Decisions send on LangWatch's key
    When its connection drops, or its answer is cut off, before the time limit
    Then it is logged at error as a send whose usage was never reported
    And a refusal, and a send on an organization's own key, is not

  @unit
  Scenario: A send the caller gave up on during the key check never goes out
    Given a Decisions call through the gateway whose key is still being checked
    When its time runs out or its caller stops
    Then the wait ends at once, and nothing is sent once the key check answers

  @unit
  Scenario: The time a leg has covers its wait on the gateway key
    Given an LLM call through the gateway whose key check never answers
    When the call's own time runs out
    Then it is skipped as timed out with nothing sent, so a guardrail keeps its limit

  @unit
  Scenario: A Decisions answer that cannot be read is billed the tokens it reports
    Given a Decisions call on LangWatch's own key, on either provider
    When its answer names no usable verdict but reports its usage
    Then the reported tokens are billed, read under that provider's own names

  @unit
  Scenario: An answer that reports no usage is billed from its size
    Given an LLM or Decisions call answers 200 and reports no tokens
    When the answer is read
    Then its tokens are counted from the bytes sent and received, each once, and logged at error

  @unit @regression
  Scenario: An LLM answer of the wrong shape is still billed for the tokens it reports
    Given an OpenAI, Anthropic or Gemini leg that answers 200 with usage but a body of another shape
    When the answer is read
    Then no tool call is read from it
    And the tokens its usage reports are billed

  @unit @regression
  Scenario: Upstream numbers outside their range are read as not reported
    Given an upstream that reports a negative or fractional token count, or a probability outside 0 to 1
    When the answer is read
    Then that token count is read as not reported, so it never lowers the summed cost
    And that probability is read as no answer for its question, never as a verdict
  @unit
  Scenario: A send whose worst case passes the ceiling is not sent
    Given a routed call whose ceiling has room for the primary's worst case but not the escalation's
    When the primary answers unsure
    Then the LLM leg is never called
    And the primary verdict is kept, flagged "escalation_failed" and "cost_ceiling"
    And a ceiling without room for the primary sends nothing and skips the text as "query_cost_ceiling"

  @unit
  Scenario: A kind the table does not route holds the classifier's worst case too
    Given a routed call with a cost ceiling that asks a question the table does not route
    When the ceiling has no room for the classifier's worst case
    Then the classifier is not called and the text is skipped as "query_cost_ceiling", never as rate limited
    And the refusal is logged at warn on the router's logger, since it carries no routing flags

  @unit
  Scenario: A send's worst case bounds what it can bill
    Given a backend's prices and a text with its questions
    When its worst-case cost is read
    Then it prices every UTF-8 byte of what is sent as a token, plus a fixed slack per send
    And it counts the text as the backend's channel fits it: an LLM's content budget, or the budget the questions leave a decision model
    And it takes the dearer of the base and long-context rates
    And an LLM adds its output cap at its output rate: its own cap where the table sets one, else the reasoning cap where an effort is set
    And an LLM or Decisions backend is counted once per question, Jev once for all
    And a backend with no price can never be held

  # --- The LLM-judge caller (ADR-190 open question 2: one caller behind the flag) ---

  # LangWatch Evals (preview) is the router: the picker saves it as langwatch/instant-evals, the id the
  # previous release reads, and langwatch/evals-preview reads the same. The LangWatch Instant (preview) id,
  # langwatch/instant-preview, is the hosted decision model alone, never sent the llm_judge route (ADR-182);
  # its yes or no questions may send the search route behind the routed Instant flag (ADR-190 decision 14).

  @unit
  Scenario: An LLM judge on LangWatch Evals (preview) is routed when the flag is on
    Given the router flag is on for the project's organization
    And an LLM judge evaluation whose model is LangWatch Evals (preview)
    When it runs on Instant Evals
    Then the judge call carries the route for the "llm_judge" job
    And the flag is read for the project within its organization, so an organization rule applies

  @unit
  Scenario: An LLM judge on LangWatch Instant (preview) is never sent the llm_judge route
    Given the router flag is on and the routed Instant flag is off for the project's organization
    And an LLM judge evaluation whose model is LangWatch Instant (preview)
    When it runs on Instant Evals
    Then the judge call carries no route
    And the router flag is not read

  @unit
  Scenario: With the routed Instant flag a yes or no judge on LangWatch Instant sends the search route
    Given the routed Instant flag is on for the project's organization
    And the judge's own question and any it asks are all yes or no
    And the deployed table's search slots reach an LLM
    When an LLM judge evaluation whose model is LangWatch Instant (preview) runs on Instant Evals
    Then the judge call carries the route for the "search" job, with no mode
    And the flag is read for the project within its organization, so an organization rule applies
    And a judge saved on either LangWatch Evals id sends it too while the router flag is off
    And a verdict kept for it is recalled only by a call that sent the same route

  @unit
  Scenario: With the judge router flag on, LangWatch Evals keeps the llm_judge route
    Given the router flag and the routed Instant flag are both on
    And an LLM judge evaluation whose model is LangWatch Evals (preview)
    When it runs on Instant Evals
    Then the judge call carries the route for the "llm_judge" job
    And the routed Instant flag is not read

  @unit
  Scenario: A judge with no search table, or on an own model, sends no route
    Given the routed Instant flag is on for the project's organization
    When the deployed table's search slots reach no LLM, or the project judges on its own model
    Then the judge call carries no route
    And an own model reads no flag and asks the table nothing

  @unit
  Scenario: The routed Instant flag alone moves a guardrail as it moves the direct check
    Given the routed Instant flag is on for the project's organization and the every-call flag is off
    And a request or response guardrail whose judge is LangWatch Instant (preview)
    When the guardrail runs where a hosted classifier can answer
    Then the judge call carries the "search" route, marked as a guardrail

  @unit
  Scenario: A guardrail sends the route of the same check run directly, marked as a guardrail
    Given any combination of the judge router, routed Instant and every-call flags
    When a guardrail runs on LangWatch Instant (preview) or on LangWatch Evals (preview)
    Then the judge call carries the route the direct check sends: llm_judge where the judge router flag is on, else search
    And the route is marked as a guardrail, which only sets its time limits
    And with no hosted classifier it is sent whatever the flags say
    And a flag read or a table read that fails sends no route, as for a direct check

  @unit
  Scenario: A routing flag that does not answer in time reads as off
    Given a flag store that does not answer
    When a judge or a guardrail runs on LangWatch's hosted model
    Then its routing flags read as off after 2 seconds in all, and the call is judged
    And where no hosted classifier can answer it is still sent the search route

  @unit
  Scenario: With the every-call flag a score or category judge sends the search route
    Given the every-call flag is on for the project's organization and the routed flag is off
    When a score or category judge runs on LangWatch Instant (preview)
    Then the table is asked about every call, and the judge call carries the "search" route

  @unit
  Scenario: With the routed Instant flag off a judge on LangWatch Instant sends no route
    Given the routed Instant flag is off for the project's organization
    When an LLM judge evaluation whose model is LangWatch Instant (preview) runs
    Then the judge call carries no route
    But where the table names no hosted classifier it carries the "search" route, since it is routed anyway
    And a flag that cannot be read is off, which changes nothing there

  @unit
  Scenario: A judge with a reason or other non-yes/no question keeps the single call
    Given the routed Instant flag is on and the evaluator also asks a score, a category or a reason
    When it runs on Instant Evals
    Then the table says unrouted for those questions, and the judge call carries no route

  @unit
  Scenario: A judge saved on langwatch/instant-evals, the id the picker writes, is routed
    Given the router flag is on for the project's organization
    And an LLM judge evaluation whose model is stored as "langwatch/instant-evals"
    When it runs on Instant Evals
    Then the judge call carries the route for the "llm_judge" job, as before the split

  @unit
  Scenario: With the router flag off an LLM judge keeps today's single classifier call
    Given the router flag is off for the project's organization
    And an LLM judge evaluation whose model is LangWatch Evals (preview)
    When it runs on Instant Evals
    Then the judge call carries no route

  @unit
  Scenario: An own decision model is never routed
    Given the router flag is on for the project's organization
    And the project runs Instant Evals on its own decision model
    When an LLM judge evaluation runs on Instant Evals
    Then the judge call carries the own decision model and no route
    And the router flag is not read

  @unit
  Scenario: A routed result names the LangWatch Judge, never a backend
    Given a routed judgement that the decision model answered and the LLM leg escalated
    When the evaluation result is built
    Then its details name the LangWatch Judge
    And they say how many questions were escalated
    And they name no backend that answered
    And an unrouted result's details read exactly as before
