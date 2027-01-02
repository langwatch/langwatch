Feature: Every evaluator failure is filed under its own cause with a plain message
  An evaluator failure is filed under one cause of one taxonomy
  (modules/evaluation/contract/src/evaluator-failure.ts). The stored and shown error is the
  cause's plain sentence, never the raw exception: a provider body, an internal host name or
  a stack stays out of it. Error codes, the monitor's auto-pause and the evaluate API's `kind`
  all read the same causes. A setup problem in the project (a broken key, a disabled or retired
  model, no credit) is an error the user can see and that can pause the evaluation; a trace
  that lacks a field its check cannot judge without is a skip, so neither ever reads as a failed verdict.

  The cause is set where the failure happens and stored in the run's Reason. Message text is
  matched only for langevals and model provider errors, whose text is all there is, and for runs
  stored before their cause was. A customer's code or workflow is never matched: it keeps its own
  message, whatever the message says.

  @unit
  Scenario Outline: Each failure cause lands in its own category with a plain message
    Given an evaluator that fails with "<raw>"
    When its error is stored
    Then it is filed under "<cause>"
    And the stored text is that cause's plain sentence, without the raw provider text

    Examples:
      | raw                                                                                                  | cause                        |
      | Error code: 401 - {'error': {'message': 'Incorrect API key provided: sk-ab**yz', 'code': 'invalid_api_key'}} | evaluator_credential_invalid |
      | Provider openai is not enabled                                                                       | evaluator_model_disabled     |
      | The model `gpt-5-nano` has been deprecated, learn more here: https://platform.openai.com/docs/deprecations | evaluator_model_retired      |
      | Error code: 429 - You exceeded your current quota, please check your plan and billing details. insufficient_quota | evaluator_out_of_credit      |
      | Your credit balance is too low to access the Anthropic API.                                          | evaluator_out_of_credit      |
      | This organization's prepaid credits are used up; buy more on Plan & billing to continue. Nothing was charged | evaluator_credits_used_up |
      | LangWatch models calls are paid from prepaid credits; buy credits on Plan & billing to start. Nothing was charged | evaluator_credits_used_up |
      | 402 budget_exceeded: the virtual key's monthly budget is spent                                       | evaluator_gateway_budget_reached |
      | The project spending limit (per month) for this request has been reached. Contact your LangWatch admin to raise it. | evaluator_gateway_budget_reached |
      | Error code: 429 - Rate limit reached for gpt-6-luna                                                  | evaluator_rate_limited       |
      | Evaluator input is too large, shorten the text sent to this evaluator                                | evaluator_input_too_large    |
      | This trace has no contexts, so the evaluator skipped it                                              | evaluator_missing_field      |
      | 400 {"detail":[{"type":"string_type","msg":"Input should be a valid string"}]}                       | evaluator_output_format      |
      | The judge model answered without calling the verdict tool                                            | evaluator_no_verdict         |
      | The security token included in the request is invalid.                                                | evaluator_credential_invalid |
      | Resource not found                                                                                   | evaluator_address_not_found  |
      | The API deployment for this resource does not exist. If you created it within the last 5 minutes, wait. | evaluator_address_not_found  |
      | The provided model identifier is invalid.                                                            | evaluator_model_retired      |
      | No provider on this key serves the model "no-such-model"                                             | evaluator_model_disabled     |
      | Your request was flagged as potentially violating our usage policy                                   | evaluator_content_filtered   |
      | 500 Internal Server Error                                                                            | evaluator_internal_error     |
      | Instant Evals could not judge this trace: instant_eval_free_budget_exhausted. This organization has used its $1 of free Instant Evals. | evaluator_free_evals_used_up |
      | LangWatch's hosted models are switched off for this organization. Contact LangWatch, or use a model of your own. | evaluator_hosted_models_off |
      | LangWatch Judge (preview) is not turned on for this organization. Pick another model for this judge. | evaluator_langwatch_judge_off |
      | LangWatch Judge (preview) is not set up to answer this yet. Pick another model for this judge.       | evaluator_langwatch_judge_not_set_up |
      | Cannot connect to API: getaddrinfo ENOTFOUND acme-langwatch-nlp                                      | evaluator_cannot_run         |
      | Cannot connect to API: connect ECONNREFUSED 127.0.0.1:5561                                           | evaluator_provider_unavailable |

  @unit
  Scenario: A stored plain message reads back as the same cause, and storing it again changes nothing
    Given an error already stored as a cause's plain sentence
    When it is read back or stored again
    Then it is filed under the same cause and its text is unchanged

  @unit
  Scenario: Code that got no turn in the sandbox reads as busy, with what to do
    Given a code evaluator whose code never started, because too many were running
    When its error is stored or shown
    Then it is filed under evaluator_busy
    And the text says that too many code evaluators are running, and to try again in a moment

  @unit
  Scenario: A check the server cannot run keeps the text that says what is missing
    Given an exact check on a server with no NLP service, no Python, or running code switched off
    When its error is stored or shown
    Then it is filed under evaluator_cannot_run
    And the text and the hint say what is missing

  @unit
  Scenario: A model host the server does not allow is filed as a check the server cannot run
    Given a judge whose model provider has an address the server's outbound policy refuses
    When its error is stored or shown
    Then it is filed under evaluator_cannot_run
    And the text says to ask the server's administrator, without the host or a setting's name

  @unit
  Scenario: An unnamed failure keeps one plain line of its own message
    Given a code evaluator that raises ValueError("boom") from a request to http://langevals.svc.cluster.local:5562
    When its error is stored
    Then the stored text reads "ValueError: boom" on one line
    And it names no internal address or host

  @unit
  Scenario Outline: A customer's own error message never decides its cause
    Given a code or workflow evaluator that fails with "<raw>"
    When its error is stored
    Then the stored text is "<raw>"
    And it is filed under evaluator_error, not under a model provider cause

    Examples:
      | raw                                |
      | ValueError: order 401 has no items |
      | field 'plan' is deprecated         |
      | KeyError: 'quota'                  |

  @unit
  Scenario: An experiment files an evaluator's failure under the cause its answer names
    Given an experiment whose code evaluator answers with "ValueError: order 401 has no items"
    When the cell is recorded
    Then the cell shows the code's own message, not a refused provider key
    And the run on its trace is stored with the cause evaluator_error
    And an answer from an engine that names no cause is read by its text, as before

  @unit
  Scenario: A scenario run files an evaluator's failure under the cause it was set
    Given a scenario run whose code evaluator fails with "ValueError: order 401 has no items"
    When the run's evaluations are recorded
    Then the run shows the code's own message
    And the run on its trace is stored with the cause evaluator_error

  @unit
  Scenario: Every error type our own code sets names its cause without its text
    Given each error type set by the query, code, workflow, test and PII engines
    When a result carries it with a message naming a status code or a quota
    Then the message never decides its cause

  @unit
  Scenario: A workflow's failed model call is filed by the provider's error
    Given a workflow evaluator whose model node fails with a refused key
    When its error is stored
    Then it is filed under evaluator_credential_invalid
    And a code node of the same workflow keeps its own message and evaluator_error

  @unit
  Scenario: A run the engine never finished is not filed as the customer's own error
    Given a code or workflow evaluator whose engine fails on our side, cannot be reached or answers too late
    When its error is stored
    Then its cause is evaluator_internal_error or evaluator_timeout
    And a caller that stopped waiting names no cause

  @unit
  Scenario: A code evaluator's run over the size limit says how large it is
    Given a code evaluator whose code and inputs are over the size limit of the engine
    When its run is refused
    Then its error names the size of the run, the limit and what to do

  @unit
  Scenario: A trace re-evaluated on demand stores its failure's cause
    Given a member re-evaluates one trace with an evaluator that fails or skips it
    When the run is recorded
    Then its Reason is the cause of the failure, or the code of the skip

  @unit
  Scenario: Every code Instant Evals refuses with is filed under a cause without reading its text
    Given each refusal and skip code of Instant Evals
    When its result is filed
    Then the cause is read from the code
    And a decision model that is not configured is filed under evaluator_model_disabled, not as retired

  @integration
  Scenario: A run stores the cause of its error or skip
    Given a code evaluator that raises "ValueError: order 401 has no items"
    And a judge whose provider answers 401
    And a judge that skips a trace too large for it
    When their runs are stored
    Then the code run's error keeps its own message and its Reason is evaluator_error
    And the judge run's Reason is evaluator_credential_invalid
    And the skipped run's Reason is the skip's code, beside the sentence that names it
    And the causes are stored whether or not the project has the online evaluations editor

  @unit
  Scenario: A code evaluator that no longer exists is not filed as the customer's own error
    Given an online evaluation whose code evaluator, or the version it names, no longer exists
    When it evaluates a trace
    Then the run's cause is evaluator_not_found, set by the lookup that failed

  @integration
  Scenario: An error stored before its cause was reads as it did
    Given a stored error of a refused key with no Reason
    And a stored code error naming order 401 whose Reason is evaluator_error
    When their error codes are read in memory and in ClickHouse
    Then the first reads evaluator_credential_invalid from its text
    And the second reads "other"

  @unit
  Scenario: The evaluate API's kind never grows past the names its SDKs know
    Given every cause of the taxonomy
    Then each maps to one of the six kinds the evaluate API published

  @unit
  Scenario: The error code of a stored message is its cause
    Given stored error messages of every cause
    When their error code is read in memory and in ClickHouse
    Then both read the cause's name, and an unnamed failure reads "other"

  @unit
  Scenario: A project setup problem is an error, not a skip
    Given an online evaluation whose provider is not enabled in Model Providers
    When a trace is evaluated
    Then the evaluation settles as an error filed under evaluator_model_disabled
    And it counts toward the monitor's error rate

  @unit
  Scenario: A run without a field its evaluator requires says which field
    Given a scenario or "Test it" run whose evaluator requires "expected_output" and gets none
    When its error is stored
    Then the text names "expected_output" and says it is empty or not mapped
    And only a run of an online evaluation is told to map it in the online evaluation
    And the text reads back as the same cause, and storing it again changes nothing

  @unit
  Scenario: A trace without a field its check cannot judge without is skipped, not failed
    Given a Ragas Summary Score online evaluation, which has nothing to score without contexts
    And a trace with no contexts
    When the trace is evaluated
    Then the evaluation is skipped with "This trace has no contexts, so the evaluator skipped it"
    And no verdict is recorded

  @unit
  Scenario: An empty required field is judged where the check has a verdict for it
    Given an online evaluation that maps every field its built-in check requires
    When a trace has one of them missing, null or empty
    Then the check judges it as an empty text or list, for example an exact match, an answer match without an output or a faithfulness without contexts
    And only a check that gives no verdict without the field skips the trace, for example an off topic check without an input
    And an output that is the word "null" is judged as it was said

  @unit
  Scenario: Text rules read a missing text as an empty one
    Given a "langevals/basic" online evaluation that maps an input and an output
    When a trace lacks one of them, or both
    Then its rules are judged on the empty text: "contains" fails and "not_contains" passes
    And a pattern matches when it matches an empty text

  @unit
  Scenario: A trace without an optional field is still evaluated
    Given an online evaluation that maps an input, an output and contexts, none of which its evaluator requires
    When a trace with an empty input, an empty output or no contexts is evaluated or scored again
    Then the evaluator is asked with the values the trace has, in the app or on langevals
    And an LLM judge or a decision model skips a trace where all three are empty with "No content to evaluate"

  @unit
  Scenario: An expected output mapped to an empty list is no expected output
    Given a BLEU or ROUGE online evaluation whose expected output is mapped to spans, contexts or another list
    When a trace has none of them, so the list is empty
    Then the trace is skipped, as for an empty expected output
    And an expected output that says "[]" in the trace's metadata is judged as it was written

  @unit
  Scenario: A judge reads an expected output mapped to an empty list as none
    Given a project with the new editor on
    And an online evaluation on an LLM judge whose expected output is mapped to spans or another list
    When a trace has none of them
    Then the judge's expected output is empty, not the text "[]"
    And an expected output that says "[]" in the trace's metadata stays as it was written

  @unit
  Scenario: A judge reads an empty list as the text it is with the new editor off
    Given a project with release_online_evaluations_editor off
    And an online evaluation on an LLM judge whose expected output is mapped to spans or another list
    When a trace has none of them
    Then the judge's expected output is the text "[]"

  @unit
  Scenario: A judge's own prompt reads a mapped field that is empty on the trace
    Given an online evaluation on a judge a person wrote, whose prompt names a mapped expected output
    When a trace has none, whatever the editor flag says
    Then the judge is asked with the expected output empty
    And a condition on it takes its other side

  @unit
  Scenario: An optional field nothing maps is no error
    Given an online evaluation that maps only the fields its built-in check requires
    When a trace is evaluated
    Then the check runs without the optional fields
    And the run settles without an error, so it never counts towards the pause

  @unit
  Scenario: The native judge's failed call names its cause, not only a reference
    Given an LLM judge whose provider refuses the project's key
    When the judge call fails
    Then the result is an error filed under evaluator_credential_invalid with a reference to the log line

  @unit
  Scenario: A judge whose Azure address answers 404 says what to check
    Given an LLM judge on an Azure provider whose endpoint, deployment name or api-version is wrong
    When Azure or the gateway in front of it answers 404
    Then the error starts with "Azure OpenAI" and names the endpoint, the deployment name and the API version
    And it does not say that the model is retired
    And it names no address

  @unit
  Scenario: A bare not found asks for the provider's address and the model's name
    Given any provider's address that answers only "Not Found" or "404 page not found"
    When the failure is stored
    Then it is filed under evaluator_address_not_found
    And its text asks to check the provider's address and the model's name, and names no Azure setting

  @unit
  Scenario: A judge whose provider has no API key saved says to add one
    Given an LLM judge on an Azure provider saved with an address and no API key
    When the judge call is refused before it leaves LangWatch
    Then the error starts with "Azure OpenAI" and says to add the API key
    And it does not say that the provider rejected the credentials

  @unit
  Scenario: The native judge's failure names the provider and what to do
    Given an LLM judge whose provider refuses the key, the model or the content, or fails without a named cause
    When the judge call fails
    Then the error starts with the provider's name and says what to do next
    And stored again it keeps the provider's name and its cause
    And a judge that names no model of its own names the provider of the model that ran

  @unit
  Scenario: A decision model's failure names its provider
    Given an LLM judge on the project's own decision model, which has no key or is rate limited
    When the judge call fails
    Then the error starts with the provider's name, and keeps it when it is stored
    And the name never shortens the message, which ends in what to do
    But a failure of LangWatch's own judge names no provider

  @unit
  Scenario: An out of credit judge is not retried
    Given a queued LLM judge whose provider answers 429 insufficient_quota
    When the judge call fails
    Then the result is an error filed under evaluator_out_of_credit at once, with no retry

  @unit
  Scenario: A judge stopped by the organization's own credits or budget blames no provider
    Given a queued LLM judge whose call the gateway refuses for spent prepaid credits or a blocking budget
    When the judge call fails
    Then the result is an error at once, with no retry, that says which of the two ran out and where to fix it
    And it names no model provider

  @unit
  Scenario: Structured trace output reaches a text evaluator as text
    Given a trace whose output is a JSON object
    When a built-in text evaluator reads the output
    Then the evaluator receives the object as JSON text

  # Issue 10942: the evaluation reads the plan where the judge's refusal reaches the run.
  @unit
  Scenario: A paying organization's refused judge call is stored without an upgrade
    Given an organization on a paid plan whose Instant Evals reached the limit
    When the judge refuses an online evaluation's call with instant_eval_free_budget_exhausted
    Then the run's error is filed under evaluator_instant_evals_limit_reached
    And its text says to pick another model or contact LangWatch, and never to upgrade

  @unit
  Scenario: A free organization's refused judge call keeps the free evals words
    Given an organization on a free plan whose free Instant Evals are used up
    When the judge refuses an online evaluation's call with instant_eval_free_budget_exhausted
    Then the run's error is filed under evaluator_free_evals_used_up with today's words

  @unit
  Scenario: A refused judge call whose plan cannot be read is never told to upgrade
    Given the organization's plan cannot be read
    When the judge refuses an online evaluation's call with instant_eval_free_budget_exhausted
    Then the run's error is filed under evaluator_instant_evals_limit_reached

  @unit
  Scenario: A monitor whose paying organization reached the Instant Evals limit still pauses at ten runs
    Given ten settled runs whose errors are filed under evaluator_instant_evals_limit_reached
    Then the monitor counts them as setup errors and pauses
