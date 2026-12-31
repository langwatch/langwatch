Feature: A topic clustering online evaluation writes each item's topic as its result
  Behind release_online_evaluations_editor, a batch-level online evaluation can run the topic
  clustering engine (evaluator type langwatch/topic_clustering). Each closed window of its
  schedule reads its items as any batch does, groups them into topics through the topic module,
  and writes one evaluation result per item whose label is its topic, on its trace with its
  conversation. The Results tab reads each topic's share and, joined on the conversation with
  another evaluation's results, the share that was resolved. ADR-262
  (dev/docs/adr/262-online-evaluation-topic-clustering.md). The daily cap and the blocking budgets
  are asked before a window's first call, for its embeddings and naming models, and its later calls
  finish (ADR-275).

  Background:
    Given a project with release_online_evaluations_editor on
    And a batch-level online evaluation over FROM conversations that runs the topic clustering engine

  # --- One window ---

  @unit
  Scenario: A topic window groups its items once and sends each item with its topic
    Given the window matches 300 conversations
    When the window runs
    Then the topic module is asked once with the 300 items' texts
    And each item is sent to the run with its topic, its conversation and the window
    And no judge is called

  @unit
  Scenario: A topic item's result is its topic name, with the window's cost shared
    Given an item sent with the topic "Refund requests" and a window that cost 0.30 USD over 300 items
    When the item is run
    Then its result is processed with the label "Refund requests", no verdict and no score
    And its cost is 0.001 USD

  @unit
  Scenario: An item that fits no topic reads Other
    Given an item the topic module left without a topic
    When the item is run
    Then its result is processed with the label "Other"

  @unit
  Scenario: A conversation is grouped by what was said in it
    Given an evaluation whose text is the whole conversation
    When the window's items are grouped
    Then each text starts with the first message
    And its heading, dates, costs, system prompt and turn headings are left out

  @unit
  Scenario: An item with no text is skipped
    Given an item whose variables hold no text
    When the item is run
    Then its result is skipped with "The conversation has no text to group"

  @unit
  Scenario: A first window with too few items skips each item and says why
    Given the window matches 6 conversations and the evaluation has no topics yet
    When the window runs
    Then each item is skipped with "At least 10 conversations with text are needed to find topics; this window had 6"

  @unit
  Scenario: A topic window reads at most 5,000 items
    Given the window matches 7,000 conversations
    When the window runs
    Then 5,000 items are grouped and sent
    And the window reads limited

  # A Data privacy rule may stop the project itself reading what its topics are made from. The daily
  # clustering never asked it, so the evaluation LangWatch made in its place goes on too (ADR-266).

  @unit
  Scenario: LangWatch's topic evaluation goes on under a rule that restricts its statement
    Given the topic evaluation LangWatch made, and a rule on input or output that refuses its saved statement
    When its window runs, with the rule set before the move or after it
    Then it groups each trace's input, read with LangWatch's own statement, and nothing else
    And once the rule is removed the next window reads the saved statement again

  @unit
  Scenario: A rule on tool calls alone leaves the topics per conversation
    Given the topic evaluation LangWatch made, and a rule that restricts tool calls alone from the project
    When its window runs
    Then it groups each conversation with the saved statement, as a saved query's background run may

  @unit
  Scenario: A topic item's inputs are read again with the statement its window used
    Given a window of LangWatch's topic evaluation that read each trace's input under a rule on output
    When an automation's dataset row or the trace drawer reads an item's inputs again
    Then they are that trace's input, while the rule stands and once it is removed
    And also after a member changed only the evaluation's schedule
    And an item of a window that read conversations gives its conversation

  @unit
  Scenario: A topic item whose inputs a rule withholds gives a dataset row no variables
    Given an item of LangWatch's topic evaluation in a project whose rule withholds input
    When an automation's dataset row reads its inputs
    Then the row is written with no variables, and the read is not tried again

  @unit
  Scenario: LangWatch's topic evaluation waits while the privacy policy cannot be read
    Given the topic evaluation LangWatch made and a privacy policy that cannot be read
    When its window comes due
    Then no window is claimed and nothing is grouped
    And the window runs once the policy can be read
    And a run asks the policy once, so one lost during it fails no window

  @unit
  Scenario: A topic evaluation a member made or changed keeps the project's own reading
    Given a topic evaluation a member made, or one LangWatch made that a member repurposed
    And a rule that restricts its statement from the project
    When its window runs
    Then the window fails with the reason and nothing is grouped

  @unit
  Scenario: A spent daily cap stops a topic window before anything is embedded
    Given the evaluation's daily cap is spent
    When the window runs
    Then the topic module is not asked and the window reads capped

  @unit
  Scenario: A provider budget of either model stops a topic window before anything is embedded
    Given a spent blocking budget for the provider of the embeddings or naming model the grouping would call
    When the window runs
    Then the topic module is not asked and the window reads capped

  @unit
  Scenario: The budgets are asked for the model the grouping would call
    Given a project whose topic naming call resolves to a model
    When the model whose budget is asked is looked up
    Then it is the model the call resolves to, not the project's saved default
    And there is none when no model is set, or none that the feature may use

  @unit
  Scenario: A project with no topic models still has its other budgets asked
    Given the project has no embeddings and no naming model set
    When the window runs
    Then the daily cap and the budgets without a provider are asked before the topic module is

  @unit
  Scenario: A topic window's calls name the online evaluation they are made for
    When the window runs
    Then the topic module is told the evaluation's id and name
    And each of its embedding and naming calls writes a spend row that names the evaluation

  @unit
  Scenario: A topic window writes its cost once
    Given the window's grouping cost 0.30 USD
    When the window runs
    Then one cost row of 0.30 USD is written under a key the window fixes, with the UTC day it started
    And a replay of the window writes no second row

  @unit
  Scenario: A topic window's cost row is written when the first write fails
    Given the window's grouping cost 0.30 USD
    And the cost ledger refuses the first write
    When the window runs
    Then the cost row is written on a second try under the same key

  @unit
  Scenario: A grouping that fails after its embeddings writes what they cost
    Given the window's embeddings cost 0.02 USD
    And naming its topics then fails
    When the window runs
    Then one cost row of 0.02 USD is written
    And the window fails with the naming failure's reason

  @unit
  Scenario: Too few texts after a model change writes the embeddings' cost
    Given the evaluation's embeddings model changed and the window has 6 texts
    And embedding them cost 0.02 USD
    When the window runs
    Then each item is skipped as too few
    And one cost row of 0.02 USD is written

  @unit
  Scenario: An organization nobody confirmed spends nothing on topics
    Given the project's organization has no confirmed member on an installation that sends email
    When the window runs
    Then the topic module is not asked
    And each item's run records the unconfirmed-organization skip

  @unit
  Scenario: An unpriced window leaves its items unpriced
    Given the window's grouping could not be priced
    When an item is run
    Then its result carries no cost, not a zero

  @unit
  Scenario: A grouping that fails fails the window with its reason
    Given the topic module fails because the project has no embeddings model
    When the window runs
    Then the window fails with what it matched and no item is sent
    And its reason says the project has no embeddings model and where to choose one

  @unit
  Scenario: A model lookup that fails fails the window as the grouping's failure
    Given the models the grouping would call cannot be looked up
    When the window runs
    Then nothing is embedded and no item is sent
    And the window's reason says topic clustering failed over it

  @unit
  Scenario Outline: A failed topic window names the model that failed
    Given the topic module fails because <cause>
    When the window runs
    Then the window fails with a reason that names <what failed>
    And never with the reason for a statement that could not be read

    Examples:
      | cause                                         | what failed                                   |
      | the provider key cannot call embedding models | the embeddings provider refusing the call     |
      | the naming model refuses the call             | the topic naming model and where to change it |
      | the embeddings provider is busy or down       | the embeddings provider being busy or down    |
      | the naming model is busy or down              | the topic naming model being busy or down     |
      | a content filter refuses the texts            | the provider's content filter                 |
      | an unexpected error                           | topic clustering failing over the window      |

  @unit
  Scenario: A topic clustering run outside a batch window is skipped
    Given a run of the topic clustering engine that carries no window
    When it is run
    Then it is skipped with "Topic clustering runs only at batch level"

  # --- Topics and Resolved on the Results tab ---

  @integration
  Scenario: The topics read counts each conversation once at its latest topic
    Given topic results for 10 conversations in the period, one of them grouped twice
    When the topics are read
    Then each topic lists its conversations and its share of the 10
    And the conversation grouped twice counts once, under its latest topic

  @integration
  Scenario: Resolved is the share of a topic's conversations whose outcome passed
    Given a conversation-level evaluation that passed 3 of the 4 conversations of "Refund requests"
    When the topics are read with that evaluation as the outcome
    Then "Refund requests" reads 75% resolved
    And a topic none of whose conversations has an outcome reads no resolved share

  @integration
  Scenario: The outcome defaults to the evaluation with a verdict sharing the most conversations
    Given two evaluations with verdicts, one sharing 8 conversations with the topics and one sharing 2
    When the topics are read with no outcome named
    Then the outcome is the one sharing 8
    And both are offered as outcomes

  @integration
  Scenario: Without an evaluation sharing conversations there is no Resolved
    Given no other evaluation has results on the topics' conversations
    When the topics are read
    Then no outcome is named and no topic reads a resolved share

  @unit
  Scenario: Without the flag the topics read answers nothing
    Given release_online_evaluations_editor is off for the project
    When the topics are read
    Then no topic is listed
