Feature: Preview and test an online evaluation over the API
  As a developer working from a terminal or a coding agent
  I want to see which traces an online evaluation picks and try its judge on them with an API key
  So that I can get it right before I save it or turn it on

  Background:
    Given a project with the online evaluations editor on

  Rule: A preview lists the traces a query picks

    The API runs the same reads as the editor's preview, as the key: a saved evaluation by its id,
    with any changes sent beside it, or a query that is not saved.

    @integration
    Scenario: A key previews the traces a saved evaluation picks
      Given a saved online evaluation whose query matches two traces
      When a key sends its id to POST /api/v1/monitors/preview-traces
      Then the two traces are answered with the variables the evaluator would read
      And no judge runs and no cost is written

    @integration
    Scenario: A key previews a query that is not saved
      When a key sends a query and no evaluation id
      Then the traces it matches are answered

    @integration
    Scenario: Without a window the newest matches are read
      Given a saved online evaluation at trace level
      When a key previews or tests it without a window
      Then the newest matches of the last 7 days are read

    @integration
    Scenario: A query sent beside a saved evaluation is the one previewed
      Given a saved online evaluation
      When a key sends its id with another query
      Then the other query is read and the saved one is unchanged

    @integration
    Scenario: A saved evaluation without a query asks for one
      Given a saved online evaluation made before queries
      When a key previews it by its id alone
      Then the request is refused with 422 and asks for a query

  Rule: A test runs the judge under a spending limit

    Judge calls are paid. Over a key an evaluator that can cost money needs limitUsd, the
    spending limit of the request, and the answer says what it cost. A call counts from its start
    at the highest price seen, or the estimated one, so the total can end above the limit. Some
    costs cannot be read, and then the number of rows is the only cap: those of a workflow, of
    custom code, of the organization's own decision model and of a model with no known price. A
    topic evaluation groups up to 100 texts in one go, which no limit can stop.

    @integration
    Scenario: A key tests a saved evaluation and reads the verdicts and the cost
      Given a saved online evaluation whose query matches two traces
      When a key tests it with a limit of 1 USD
      Then each trace is answered with its verdict and cost
      And the answer has the limit, the total cost and the number of judge calls
      And each priced call is one cost row that names the key

    @integration
    Scenario: A key tests a judge that is not saved
      When a key sends a query with an evaluator type and its settings
      Then the traces are judged with those settings

    @integration
    Scenario: A key tests a saved evaluator at a version
      When a key sends a query with an evaluator id and a version
      Then the traces are judged with that version of the evaluator

    @integration
    Scenario: A test runs the evaluator it names, not another on the same workflow
      Given two saved evaluators that share a workflow, each with its own workflow version
      When a key tests an evaluation that uses one of them, on traces or on a dataset
      Then that evaluator's own workflow version runs, as in its online runs

    @integration
    Scenario: A test that can cost money is refused without a limit
      When a key tests an evaluation without limitUsd
      Then the request is refused with 422, names limitUsd and gives an example
      And no trace is read and no judge runs

    @integration
    Scenario: A workflow or custom code evaluator always needs a limit
      When a key tests a workflow evaluator without limitUsd
      Then the request is refused with 422

    @integration
    Scenario: A check that calls no model needs no limit
      When a key tests a rule-based check without limitUsd
      Then the traces are judged, the limit is null and the cost is zero

    @integration
    Scenario: The judge calls stop at the spending limit
      Given ten matching traces and a judge that costs 0.10 USD a call
      When a key tests them with a limit of 0.35 USD
      Then three traces are judged and the total cost is 0.30 USD
      And the others are answered as skipped because of the limit

    @integration
    Scenario: A limit below the price of one call is refused
      Given a judge call that is estimated at 0.20 USD
      When a key tests with a limit of 0.05 USD
      Then the request is refused with 422 and the reason names both amounts

    @integration
    Scenario: A cost that cannot be read is never answered as zero
      Given a workflow evaluator that answers no cost
      When a key tests it on three traces with a limit
      Then the three are judged, the total cost is null and three calls have an unknown cost

    @integration
    Scenario: A judge on the organization's own decision model has an unknown cost
      Given an evaluation judged by the organization's own decision model, whose answers carry a cost of 0
      When a key tests it on three traces with a limit
      Then the total cost and each trace's cost are null and three calls have an unknown cost
      And no cost row of 0 is written

    @unit
    Scenario Outline: The judge's model decides whether its cost can be read
      Given a judge on <model>
      When a test asks whether LangWatch learns what a call costs
      Then the answer is <answer>

      Examples:
        | model                                           | answer |
        | the organization's own decision model           | no     |
        | LangWatch's hosted decision model               | yes    |
        | a decision model that cannot be looked up       | no     |
        | an LLM with a known price                       | yes    |
        | an LLM a project cost rule prices at 0          | yes    |
        | an LLM with no known price                      | no     |
        | an LLM while the cost rules cannot be read      | no     |

    @integration
    Scenario: A paid call that failed is counted at its cost
      Given a judge call that fails after its provider charged 0.02 USD
      When a key tests an evaluation on two traces
      Then the total cost is 0.04 USD and no call has an unknown cost
      And each failed call is one cost row

    @integration
    Scenario: An evaluator that was replaced is priced as the judge that answers for it
      Given a retired evaluator that the organization's own decision model answers for
      When a key tests it with a limit
      Then the total cost is null and every call has an unknown cost

    @integration
    Scenario: A judge saved without a model runs on the default its price was read for
      Given an LLM judge without a model, and a project with a default model
      When a key tests it
      Then the traces are judged on the project's default model

    @integration
    Scenario: Conditions sent for a batch refuse the test
      Given a saved online evaluation at batch level, which reads no conditions
      When a key previews or tests it with conditions
      Then the request is refused with 422 and says to put them in the query
      And no judge runs

    @integration
    Scenario: Saved conditions that cannot be read refuse the test
      Given a saved online evaluation whose conditions are in a form its runs cannot read
      When a key previews or tests it
      Then the request is refused with 422 and names the saved conditions
      And no judge runs

    @integration
    Scenario: Conditions sent in place of unreadable saved ones are the ones read
      Given a saved online evaluation whose conditions are in a form its runs cannot read
      When a key tests it with conditions of its own
      Then the test runs with the conditions sent

    @integration
    Scenario: A cost below zero is unknown
      Given a workflow evaluator that answers a cost of -5 USD a call
      When a key tests it
      Then the total cost is unknown and makes no room under the limit

    @integration
    Scenario: A spent budget that blocks refuses the test
      Given an organization budget that blocks and is spent
      When a key tests an evaluation with a limit
      Then the request is refused with 402 and names the budget
      And no trace is read and no judge runs

    @integration
    Scenario: A caller that hangs up starts no new judge calls
      Given ten matching traces and a key that closes the request during the first calls
      Then the running calls finish and no other call starts

    @integration
    Scenario: A test leaves no evaluation result behind
      When a key tests an evaluation
      Then the project has no new evaluation result

    @unit
    Scenario: The first call runs alone when nothing prices it
      Given a judge whose price is not known
      When four calls ask to run
      Then the others wait until the first shows its cost

    @unit
    Scenario: A failed call opens the way for one other, not for all
      Given a judge whose price is not known yet
      When the first call fails and says no cost
      Then one other call starts, and the rest wait until one shows its cost

  Rule: Langy asks the person before a paid run

    A key Langy works with starts a test only after the person clicked Yes on a card for exactly
    that request, as specs/langy/langy-spending-confirmation.feature says. Other keys
    are not asked, and a preview costs nothing. A limit below the price of one call, and a dataset
    or column that does not exist, are refused only after the Yes, with nothing spent.

    @integration
    Scenario: Langy's test waits for a click that names the limit
      Given a saved online evaluation "Angry customers"
      When Langy tests it on up to 10 traces with a limit of 0.5 USD
      Then the request is refused with langy_confirmation_required and no judge runs
      And the card names the evaluation, the 10 traces and the 0.5 USD
      And after a Yes the same request runs once

    @integration
    Scenario: Langy's test on a dataset waits for a click too
      When Langy tests a judge on a dataset
      Then the request is refused with langy_confirmation_required and no judge runs
      And the card says how many dataset rows it judges at most

    @integration
    Scenario: The card says the limit cannot stop a topic test
      When Langy tests a topic evaluation with a limit of 1 row and 1 USD
      Then the card says it groups the texts of at most 100 traces in one go
      And it says the limit cannot stop it

    @integration
    Scenario: The card counts the traces picked by id
      When Langy tests an evaluation on two trace ids with a limit of 1 row
      Then the card says it judges at most 2 traces

    @integration
    Scenario: The card says when the limit cannot stop a run
      Given an online evaluation judged by a workflow, custom code or a model whose cost cannot be read
      When Langy tests it with a limit
      Then the card says its cost cannot be read, so the limit cannot stop it

    @integration
    Scenario Outline: A Yes does not cover what was changed since
      Given the person clicked Yes on the card to test a saved online evaluation
      And its saved <part> is changed
      When Langy sends the same test
      Then the request is refused with langy_confirmation_required and no judge runs
      And a second card asks again

      Examples:
        | part                |
        | query               |
        | judge model         |
        | judge prompt        |
        | workflow version    |

    @integration
    Scenario Outline: A Yes does not cover what the project changed since
      Given the person clicked Yes on the card to test a saved online evaluation
      And the evaluation leaves its <part> to the project
      When the project's <part> changes and Langy sends the same test
      Then the request is refused with langy_confirmation_required and no judge runs

      Examples:
        | part                                                    |
        | published version of a workflow evaluator               |
        | default model of an LLM judge                           |
        | decision model that answers for a retired evaluator     |

    @integration
    Scenario: What changes while the request is read is not judged
      Given Langy sends a test of an evaluation that costs nothing, so no card is shown
      When the evaluation is saved with a paid judge before the test reads it
      Then the request is refused with langy_confirmation_required and no judge runs

    @integration
    Scenario: A paid run that would be refused shows no card
      When Langy sends a test without a limit, with a spent budget or of an unknown evaluation
      Or it tests a topic evaluation on a dataset, whose rows have no topics
      Then the request is refused for that reason
      And no card is shown

    @integration
    Scenario: What costs nothing asks for no click
      When Langy previews an evaluation, or tests a check that calls no model
      Then the request runs
      And no card is shown

    @integration
    Scenario: Another key tests without a click
      When a person's own API key tests an evaluation
      Then the test runs
      And no card is shown

  Rule: A test compares the answers

    @integration
    Scenario: A test of a saved evaluation compares with the results it stored
      Given a saved online evaluation that passed one of your traces and failed another
      When a key tests it and every trace passes
      Then each trace has its earlier result and whether the two agree
      And the answer counts one match out of two

    @integration
    Scenario: A test with nothing to compare with answers the results alone
      Given an evaluation that is not saved, or one whose stored results cannot be read
      When a key tests it
      Then each trace has its result and cost, and nothing is compared

    @integration
    Scenario: A test on a dataset compares with the expected answers
      Given a dataset of two rows with the expected answer in a column
      When a key tests a judge on it
      Then each row has its verdict and expected answer, and the answer counts the matches

  Rule: A key does only what it may do

    A preview needs evaluations:manage and traces:view. A test also needs cost:view, and a test on
    a dataset needs datasets:view in place of traces:view.

    @integration
    Scenario: Each missing permission refuses the request
      Given a key without one of the permissions a route needs
      When it sends the request
      Then the request is refused with 403

    @integration
    Scenario: Content the project hides from a key is not judged
      Given a project that hides captured content from the key
      When the key tests an evaluation
      Then the judge gets no hidden text
      And the answer says content is hidden

    @integration
    Scenario: An evaluation of another project is not found by a test
      When a key previews or tests an id its project does not have
      Then the request is refused with 404

    @integration
    Scenario: A test is refused while the editor is off
      Given a project with the online evaluations editor off
      When a key previews or tests an evaluation
      Then the request is refused with 403

    @integration
    Scenario: A body that names no query or judge says what to send
      When a key sends neither an evaluation id nor a query, or names its evaluator twice
      Or it sends conversation ids without the traces they go with
      Then the request is refused with 422 and names the field
