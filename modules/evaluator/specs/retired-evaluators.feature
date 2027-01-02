Feature: A retired evaluator is a judge with a prompt you can read
  As a team that still names a built-in evaluator LangWatch retired
  I want it to run as a judge whose model and question I can see
  So that nothing answers for me behind a name that is not what runs

  ADR-286. A retired evaluator is not in the catalogue. One table, old id and settings to judge, says
  what it means: the upgrade writes that judge for a saved one, and a call by the old id through the
  API, an SDK, an experiment, a workflow or a guardrail runs it. "lingua/language_detection" is
  one row: the question of the "Replies in the right language" template. "ragas/bleu_score" and
  "ragas/rouge_score" counted shared words, and are now one question: do the two texts say the same?

  ADR-288 adds the checks a Python service, Azure Content Safety or OpenAI's moderation API answered:
  "azure/content_safety", "azure/jailbreak", "azure/prompt_injection", "openai/moderation" and, under
  "langevals/", "off_topic", "competitor_llm", "competitor_llm_function_call", "query_resolution",
  "sentiment", "similarity" and "llm_answer_match".

  A guardrail call over the API blocks what was not judged only while the project has
  release_guardrails_block_unjudged on, which is off by default (ADR-282). Where a scenario says
  that such a call does not pass "with the editor on", that flag is on too.

  @unit
  Scenario: A retired evaluator is not in the catalogue
    When the built-in evaluators are listed
    Then "lingua/language_detection" is not one of them
    And a row or a result that still names it reads as "Language Detection"

  @unit
  Scenario: A call by the old id runs the judge the upgrade writes
    Given a project whose decision questions run on a decision model of its own
    And a call that names "lingua/language_detection" and no expected language
    When it is evaluated
    Then that model is asked the template's question over the input and the output
    And a reply in the wrong language answers not passed, and one in the right language passed
    And the details name the judge and the model that ran
    And the result carries what the call cost

  @unit
  Scenario: A named language is what the question asks for
    Given settings set to "output matches a language" with Dutch named
    When the judge is read from the table
    Then its question asks whether the reply is in Dutch and reads the output only
    And set to "input matches output" its question asks whether both are in Dutch

  @unit
  Scenario: Each check of a retired service asks what its settings said
    Given a saved check of one of the ids ADR-288 retires, with settings of its own
    When the judge is read from the table
    Then content safety and moderation ask about the categories that are switched on
    And off topic offers each allowed topic and "other", and "other" fails
    And settings under which nothing could fail, or everything did, keep that result
    And the competitor checks name the company and its competitors
    And similarity fails a text that breaks its rule, whichever way the rule goes
    And answer match keeps the prompt it was saved with
    And sentiment answers positive, negative or neutral, and neither passes nor fails
    And a text in the settings that looks like a variable is not read as one

  @unit
  Scenario: A category check answers with one of its labels
    Given a call that names "langevals/off_topic" with two allowed topics
    When it is evaluated
    Then the decision model is offered both topics and "other"
    And an answer of "other" does not pass, and an answer of a topic does

  @unit
  Scenario: A check whose service was never set up still judges nothing
    Given a project with no Azure Safety keys
    When a call by one of the "azure/" ids is evaluated
    Then the result is skipped with the message that names the Azure Safety provider
    And no model is asked
    And "openai/moderation" is skipped the same way on the hosted product, and on a self-hosted install with no OpenAI key
    And where the keys are there its judge answers

  @unit
  Scenario: A guardrail whose service was never set up still lets the text through
    Given a guardrail by one of the "azure/" ids in a project with no Azure Safety keys
    When a text is checked, with the new online evaluation editor on or off
    Then the guardrail answers passed, as it did before

  @unit
  Scenario: With the new editor off a guardrail that was not judged answers as it did before
    Given a guardrail call by a retired id whose judge fails or skips
    When release_guardrails_block_unjudged is off, with the new online evaluation editor on or off
    Then it answers passed, as these checks did before they became judges
    But "lingua/language_detection" answers not passed, and so does any of them that ran out of time
    And with release_guardrails_block_unjudged on each of them answers not passed

  @integration
  Scenario: With the new editor off a guardrail on a moved check whose judge fails answers as before
    Given a project with release_online_evaluations_editor off and a guardrail on a check the upgrade moved
    When its judge fails, or it is sent only blank texts
    Then over the API and at the gateway it answers as it did by the old id
    And over the API so it does with the editor on, while release_guardrails_block_unjudged is off
    And a moved language check does not pass over the API, and every other moved check does
    But one whose question a member changed answers as any LLM judge

  @unit
  Scenario: A moved check needs only the texts it needed before
    Given a content safety, moderation or competitor check the upgrade moved
    When a guardrail call sends only the input, or only the output
    Then the judge is asked about that text alone, and nothing is reported as missing
    And a call with neither text is refused
    And a prompt injection check needs no contexts
    And an answer match needs no input
    And a gateway guardrail on one may leave the same variables out

  @integration
  Scenario: A moved check still requires the fields it required before
    Given a saved answer match, BLEU or ROUGE score the upgrade moved to a judge
    When the evaluate API is called without the expected output, or with an empty one
    Then the call is refused as it was before the move, naming the field and the check
    And no model is asked and nothing is charged
    And so are a moved language detection without an output, and a moved off topic, sentiment, jailbreak or prompt injection check without an input

  @integration
  Scenario: With the new editor off a moved check ends a run that lacks a field as before
    Given a project with release_online_evaluations_editor off and a check the upgrade moved, whose question no member changed
    When an online run, the evaluate API, a guardrail call or the gateway gives it a missing or blank text
    Then the run ends as it did by the old id, and no model is asked where none was asked
    And the API refuses a call without a field the check required, as a guardrail too
    And an online run is skipped without a field the check had no verdict on, a list that is empty included
    And an online run whose required field nothing maps is a setup error
    And a check with nothing to compare or no conversation to read is skipped
    And a language guardrail at the gateway that gets only one of the input and the output lets the text through
    And with the new editor on the run ends as it does for any moved check

  @integration
  Scenario: The new editor decides how a moved check reads an empty list and the word null
    Given a moved check whose question no member changed
    When a run gives it an empty conversation, an expected output from an empty list, or an output that is the word null
    Then with release_online_evaluations_editor off the run ends as it did by the old id
    And with it on an empty conversation and an empty list skip the run, and the word null on a trace is judged as text

  @integration
  Scenario: With the new editor off a guardrail on a moved check answers without the field
    Given a project with release_online_evaluations_editor off and a moved check whose question a member changed
    When a guardrail call over the API or the gateway leaves out a field the check required
    Then the judge reads what was sent, and the guardrail passes or blocks on its answer
    And a guardrail with no text at all is skipped and passes on a self-hosted install
    And with the editor on a guardrail over the API does not pass, and names the field
    And with the editor on a gateway guardrail skips the check, and the reason names the field

  @unit
  Scenario: A moved check on an Azure model misses a field before any judge is asked
    Given a project with release_online_evaluations_editor off whose moved off topic check runs on an Azure model
    When the evaluate API is called without the input
    Then the call is refused, naming the field, and langevals is not asked
    And with the input langevals is asked once

  @integration
  Scenario: A moved check still skips a run it has nothing to read for
    Given a saved similarity, competitor or content safety check the upgrade moved
    When the evaluate API is called without any text its question names
    Then the result is skipped as it was before the move, and no model is asked
    And so is a query resolution whose conversation is missing or has no turn with text, moved or not
    And so is a language detection without an input, while its question still reads the input after an edit

  @unit
  Scenario: A run plan is refused at the start when a moved check misses a required field
    Given a test suite with an answer match the upgrade moved, whose expected output is not mapped
    When a run of the suite is started
    Then it is refused with "suite_evaluator_mappings_missing", naming the expected output
    And the moved check lists the expected output as required, so it can be mapped and reaches the judge
    And a judge a person wrote, or a moved one whose question no longer reads the field, requires nothing new

  @unit
  Scenario: Every run of a saved moved check keeps its required fields
    Given a moved answer match with no expected output
    When a scenario grades with it, a dataset row is evaluated with it, or a member tests it in the editor
    Then the result is an error that names the field and no model is asked
    And with the new editor on an online evaluation skips the trace and says why

  @unit
  Scenario: A guardrail on a moved check reads the conversation it was sent
    Given a project with the new editor on and a moved query resolution on an ordinary model
    When a guardrail call sends a conversation with a turn
    Then its judge is asked, and the call is not answered as an empty conversation
    And a call without a conversation, or with one that has no turn, is still skipped

  @unit
  Scenario: A moved check judges an output that is the word null
    Given a project with the new editor on and an online evaluation of a moved answer match
    When a trace's output is the word null
    Then its judge is asked
    And an expected output read from metadata as null is still no value, so the trace is skipped

  @unit
  Scenario: A moved check online with the new editor off is judged as before
    Given a project with release_online_evaluations_editor off and an online evaluation of a moved check whose question a member changed
    When a trace lacks a field the check required
    Then its judge is asked

  @unit
  Scenario: A moved check's online run is judged by the version it runs
    Given an online evaluation pinned to a label of its saved evaluator
    When it evaluates a trace
    Then the check it was moved from is read at the version of that label
    And the run and its cost are stored under the online evaluation, as before

  @unit
  Scenario: A moved check online whose required field nothing maps is a setup error
    Given a project with the new editor on and an online evaluation of a moved answer match that maps no expected output
    When it evaluates a trace
    Then the run is an error that says to map the expected output in the online evaluation
    And no model is asked

  @unit
  Scenario: A moved check scored again is skipped as its online run is
    Given a moved answer match and a trace without an expected output
    When a person scores the trace again with the saved evaluator named
    Then with the new editor on the trace is skipped, and with it off the judge is asked

  @integration
  Scenario: A moved check tried out on samples names its saved evaluator
    Given the old edit page of an online evaluation on a saved evaluator
    When a person runs it on samples
    Then each run names the saved evaluator and the version the online evaluation runs
    And once another check is picked in the form, it names none

  @unit
  Scenario: A moved check whose versions cannot be read is tried again
    Given an online evaluation of a moved check on a trace without a field its question names
    When reading the evaluator's versions fails
    Then the attempt fails and the queue tries it again
    And no skip is recorded and no model is asked

  @unit
  Scenario: Every question the upgrade writes reads the fields its check required
    Given each retired evaluator
    When the upgrade writes the question of its judge
    Then the question names every field the evaluator required

  @unit
  Scenario: A judge a person wrote requires no more than before
    Given a judge that was never a retired evaluator, or that a person rewrote before the upgrade
    When it runs without a value its prompt names
    Then it is asked as before
    And so is a moved judge whose prompt no longer reads the field, or reads it inside a condition

  @unit
  Scenario: The check an evaluator was moved from is read from its versions
    Given an evaluator the upgrade moved, changed by a person since
    When a run lacks a value its prompt names
    Then the check it was before the upgrade says what is required
    And a copy of it in another project requires the same
    And a run that lacks nothing does not read the versions

  @unit
  Scenario: An answer match the upgrade has not moved asks its question once
    Given an online evaluation that still names "langevals/llm_answer_match" with a prompt of its own
    When it is evaluated
    Then the run is handed the prompt as it was saved
    And the judge's question holds it once, with the texts named once

  @unit
  Scenario: The settings no question reads are accepted
    Given settings that carry "min_words", "threshold" or a language nothing is called
    When the judge is read from the table
    Then its question is the same as without them

  @unit
  Scenario: A self-hosted install asks its own decision model
    Given a self-hosted install whose project has a decision model of its own
    When a call by the old id is evaluated
    Then the first of the project's own decision models is asked the same question

  @unit
  Scenario: With no decision model the project's normal model judges
    Given a self-hosted install whose project has no decision model of its own
    When a call by the old id is evaluated
    Then the project's normal evaluator model is asked the same question as an LLM judge
    And a reply in the wrong language answers not passed, and one in the right language passed
    And the details name the judge and that model

  @unit
  Scenario: An online run sends only what the question names
    Given a self-hosted install whose project has no decision model of its own
    And an online evaluation that still names "lingua/language_detection"
    When it is evaluated on a trace that carries the agent's system instructions
    Then the normal model is sent the input and the output
    And the system instructions are not sent

  @unit
  Scenario: A moved online check still reads the fields it was given
    Given an online evaluation of "ragas/bleu_score", "langevals/llm_answer_match" or "langevals/query_resolution" the upgrade moved
    And its mappings fill the expected output or the conversation, which an LLM judge does not declare
    When it is evaluated on a trace
    Then its question is sent the mapped expected output or conversation
    And with the new editor on a trace that has none is skipped, and the skip names the field

  @unit
  Scenario: A moved online check skipped with nothing to read says a field is missing
    Given an online evaluation of "langevals/similarity" or "langevals/query_resolution" the upgrade moved
    And the new editor is on
    When it is evaluated on a trace without an output or without a conversation
    Then the result is skipped with the reason "evaluator_missing_field"

  @unit
  Scenario: A conversation alone is enough for a check that reads one
    Given a self-hosted install whose project has a normal model and no decision model
    When a conversation is evaluated as "langevals/query_resolution" or by the judge the upgrade wrote for it, with the editor flag on or off
    Then the normal model is sent the conversation
    And a call with an empty conversation is skipped

  # Which model answers where the project has no decision model, on Cloud and self-hosted alike.
  # The new editor changes none of it: a customer's text goes only to a model they chose.
  @unit
  Scenario: A self-hosted check runs on its saved model
    Given a self-hosted install whose project has no decision model of its own
    And an older check saved with a model the project can call
    When the check is evaluated
    Then the saved model is asked, and not the project's normal evaluator model

  @unit
  Scenario: A check whose old settings held no model runs on the model it is given
    Given a sentiment, similarity, BLEU, ROUGE or language detection check with a model in its settings
    When it is evaluated over the API
    Then the model reaches the choice of the judge's model as it was given
    And a check with no model of its own is not read as saved with the evaluator's default

  @unit
  Scenario: A project whose default model cannot be called uses a provider it switched on
    Given a project whose normal evaluator model is an OpenAI one, with OpenAI switched off
    And one provider switched on with the project's own key: Azure OpenAI, Anthropic or Bedrock
    When an older check is evaluated
    Then the cheapest current chat model of that provider that can judge is asked, and the details name it
    And the same holds for a project with no default model at all

  @unit
  Scenario: A default model behind the project's own address keeps its own dates
    Given a project whose normal evaluator model has the name of one its vendor shut down
    And its calls go to an address that is not the vendor's, with or without that model listed
    And that address is saved on the provider, or only in the server's settings
    When an older check is evaluated
    Then the normal model is asked

  @unit
  Scenario: A vendor's own address, regional or not, keeps the vendor's dates
    Given a provider saved with the vendor's own address, such as "https://eu.api.openai.com/v1"
    And an older check saved with a model that vendor shut down
    When the check is evaluated or moved
    Then the project's normal model is asked or saved

  @unit
  Scenario: The project's providers are read once to choose a model
    Given a project whose saved and normal models cannot be called
    When a model is chosen for an older check
    Then the project's providers are read once, however many models are considered
    And an evaluation reads them once to choose and does not check the chosen model again

  @unit
  Scenario: The model picked for a project is its provider's cheapest current one
    Given a project with one provider switched on with its own key
    When a model is picked for the project
    Then it is the cheapest by the catalogue's prices that takes the tool a judge answers with
    And a model from the catalogue is of the generation of the provider's small model, never an older one
    And a model its own vendor shut down, or will within 30 days, is not picked while the provider has another
    But those dates do not count for a model on Azure, Bedrock, Vertex AI or an address of the project's own

  @unit
  Scenario: The model picked for a project is always the same
    Given a project with several providers switched on with its own keys
    When the model is picked, in whatever order the providers are read
    Then it is the same model
    And a provider with a small model in the catalogue comes before one that only has listed models

  @unit
  Scenario: A key that is not the project's own is never used
    Given providers that are switched off, set up by the server, managed by LangWatch or saved without a key
    When a model is picked for the project
    Then none of them is used, and neither is a provider with no chat model or one kept for coding assistants

  @unit
  Scenario: A check that ends on an Azure model goes where Azure models go
    Given a Cloud project with the new online evaluation editor off and only its own Azure provider on
    When an older check that names no model is evaluated
    Then its judge is answered by langevals on the project's Azure deployment

  @unit
  Scenario: With the new editor on an older check keeps the model that answered it
    Given a Cloud project with the new online evaluation editor on and no ready decision model of its own
    When an older check of any retired id is evaluated
    Then the model it was saved with is asked, or the project's normal model when it names none
    And LangWatch Instant is not asked, also when the project has no model at all

  @unit
  Scenario: A moved check goes on asking the project's default model
    Given a Cloud project whose older check ran on the project's default evaluator model
    And the upgrade moved it to a judge saved without a model
    When the project's default model changes
    Then the moved check runs on the new one, online and when it is called or guards
    And with no default model it asks the cheapest current model of the project's own providers
    And with no such provider it answers an error that says the project has no model
    And no model the project did not choose or switch on is ever asked
    But one moved with a saved model stays on that model

  @unit
  Scenario: A moved check is sent the fields its check was sent
    Given an older check of any retired id, and the judge the upgrade wrote for it
    When both run online, by a call or as a guardrail, with an input, an output, contexts and a conversation
    Then both judges are sent the same: the fields the question names
    And not the other fields, the agent's own instructions or the files of the trace
    And a language detection for French is not sent an input in another language
    And without a saved mapping the input is the plain input, not the whole trace

  @integration
  Scenario: Test it and a backtest send a moved check what its online run sends
    Given an online evaluation of a moved check without saved mappings
    When a member runs Test it, or a backtest on past traces, with its question unchanged
    Then the judge is sent what an online run sends, not the whole trace
    And the listed traces and How to judge name the plain input
    But where the draft changes the question, each of them reads the whole trace, as its online run will

  @unit
  Scenario: A moved check whose question a member changed reads as any LLM judge
    Given a saved judge whose question is not the one the upgrade wrote
    When it runs with an input its question does not name
    Then the input is sent beside the question

  @unit
  Scenario: A judge a member saved without a model is called as before
    Given a saved judge no upgrade wrote, without a model
    When it is called outside an online evaluation
    Then its settings reach the judge as they are

  @unit
  Scenario: With the new editor off an older check runs on its saved model
    Given a Cloud project with the new online evaluation editor off, or whose flag cannot be read
    And no decision model of its own, and an older check saved with a model the project can call
    When the check is evaluated by a call or an online evaluation
    Then the saved model is asked the question as an LLM judge, and the details name it
    And LangWatch Instant is not asked

  @unit
  Scenario: With the new editor off an older check falls back to the normal model
    Given a Cloud project with the new online evaluation editor off and no decision model of its own
    When a check is evaluated that names no model
    Then the project's normal evaluator model is asked, and LangWatch Instant is not
    And the same holds when its saved model is shut down, is not served by the project's providers, or is a decision model

  @unit
  Scenario: An online answer match without a model runs on the project's normal model
    Given a Cloud project with the new online evaluation editor off whose normal evaluator model is on Azure
    And an online evaluation that names "langevals/llm_answer_match" and no model
    When it is evaluated on a trace
    Then the Azure model is asked as an LLM judge, on the same route as every other judge

  @unit
  Scenario: With the new editor off the project's own decision model still comes first
    Given a Cloud project with the new online evaluation editor off whose Instant Evals run on its own ready decision model
    When an older check saved with another model is evaluated
    Then the project's decision model is asked

  @unit
  Scenario: With the new editor off a project with no model is told what to set up
    Given a Cloud project with the new online evaluation editor off and no model it can call
    When an older check is evaluated
    Then the result is an error that says the project has no model, and no model is asked

  @integration
  Scenario: With the new editor off a guardrail that is sent no text passes
    Given a "langevals/competitor_llm" guardrail called with an empty input and output
    When the new online evaluation editor is off
    Then the guardrail answers passed and no model is asked
    But with release_guardrails_block_unjudged on it answers not passed

  @unit
  Scenario: With no model at all the result says what to set up
    Given a self-hosted install whose project has no decision model, no normal model and no provider of its own switched on
    When a call by the old id is evaluated
    Then the result is an error that says the project has no model and names Settings > Model Providers
    And no text is reported as passed

  @integration
  Scenario: A self-hosted guardrail without a decision model still judges
    Given a self-hosted install whose project has a normal model and no decision model
    When a Dutch reply to a check that wants French is evaluated over the API as a guardrail, by the old id or saved
    Then the project's normal model judges it, before and after the upgrade moved the check
    And the guardrail does not pass the Dutch reply and passes a French one

  @unit
  Scenario: A decision model that refuses is an error, not another model's answer
    Given a Cloud project whose Instant Evals run on its own decision model
    And that model refuses the call
    When a call by the old id is evaluated
    Then the result is an error that says so and no other model is asked

  @integration
  Scenario: A guardrail by the old id that was not judged does not pass
    Given a "lingua/language_detection" guardrail called over the API
    When its judge answers an error, or the call has no input and no expected language
    Then the guardrail answers not passed

  @integration
  Scenario: A language is kept wherever a run reads it from
    Given a check that wants a French reply
    And the language is in the call, in the evaluator's settings, at the top level of its config or on its online evaluation
    When a Dutch reply is evaluated over the API
    Then it does not pass
    And after the upgrade moved the evaluator it still does not pass

  @unit
  Scenario: The details name the model that answered
    Given a project whose Instant Evals run on its own decision model
    When a call by the old id is evaluated
    Then that model is asked and the details name it

  @unit
  Scenario: The judge gets only the fields its question names
    Given settings set to "output matches a language" with Dutch named
    When a call sends an input and an output
    Then the input is not sent to the model

  @unit
  Scenario: With no input and no expected language the check is skipped
    Given a call by the old id with an empty input and no expected language
    When it is evaluated
    Then the result is skipped, says why, and no model is asked

  @unit
  Scenario: The budget and the variables of an unmoved online evaluation are its judge's
    Given an online evaluation that still names "lingua/language_detection"
    When it is evaluated
    Then its budgets are asked for the model that will answer, a decision model or the project's normal model
    And a query that does not select a field the question names records an error naming the field

  @unit
  Scenario: The BLEU and ROUGE scores ask whether the two texts say the same
    Given a Cloud project whose Instant Evals run on its own decision model
    And a call that names "ragas/bleu_score" or "ragas/rouge_score"
    When it is evaluated
    Then that model is asked whether the output says the same as the expected output
    And one that does answers passed with a score of 1, and one that does not a score of 0

  @unit
  Scenario: BLEU and ROUGE ask the project's normal model whatever the editor flag says
    Given a self-hosted install with a normal model and no decision model
    And release_online_evaluations_editor is off
    When "ragas/bleu_score", "ragas/rouge_score" or the judge the upgrade saved for one is evaluated
    Then the normal model is asked in our own process, not in langevals
    And it is sent the expected output

  @integration
  Scenario: An Azure model given to an older check judges it
    Given a Cloud project with release_online_evaluations_editor off and an Azure model
    When a BLEU, ROUGE, sentiment, similarity or language detection check is called with that model in its settings
    Then the judge the check became is asked on that model, and the details name both
    And langevals is never called by the old id, whose BLEU and ROUGE only compare words

  @unit
  Scenario: With no expected output there is nothing to compare
    Given a run that names "ragas/bleu_score" and has no expected output
    When it is evaluated
    Then the result is skipped, says why, and no model is asked
    But the evaluate API refuses such a call before it runs, naming the missing field

  @unit
  Scenario: A retired evaluator with no template says to create a judge
    When a new evaluator that names "ragas/bleu_score" is created
    Then it is refused and the message says to create an LLM judge with a question of its own

  @unit
  Scenario: A retired evaluator cannot be saved as a new one
    When a new evaluator that names "lingua/language_detection" is created in the app or over REST
    Then it is refused and the message names the template to use
    And a copy of an evaluator saved before is still made

  @unit
  Scenario: A check the upgrade has not moved shows its settings in the editor
    Given a saved "lingua/language_detection" evaluator with an expected language
    When its settings are read for the editor
    Then the editor shows the four settings it was saved with

  @integration
  Scenario: The evaluator drawer shows the language a check keeps at the top level of its config
    Given a saved "lingua/language_detection" evaluator with its expected language outside "settings"
    When a person opens it in the evaluator drawer
    Then the form shows that language

  @integration
  Scenario: The old edit page still shows a check the upgrade has not moved
    Given an online evaluation that still names "lingua/language_detection"
    When a person opens its old edit page
    Then the page shows its settings and does not call the evaluator unavailable

  @unit
  Scenario: A check the upgrade has not moved can be tried out
    Given the old edit page of an online evaluation that still names "lingua/language_detection"
    When it asks for matching traces or runs the check on one
    Then the id is accepted, and an id the product never had is still refused

  @unit
  Scenario: A gateway guardrail runs a check the upgrade has not moved
    Given a gateway guardrail that names a saved language detection check
    When a reply is checked before the upgrade moves it
    Then the guardrail runs the check by its old id
