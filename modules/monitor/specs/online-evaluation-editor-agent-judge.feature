Feature: The agent judge in the online evaluation editor
  An agent judge looks things up before it judges: it reads spans, runs queries on the project and
  opens links the judged text holds, all of them read-only (ADR-293). How a run works is in
  modules/evaluation/specs/online-evaluation-agent-judge.feature. Here a member picks it in How to
  judge, chooses its tools, and saves it. One run may take eight model calls, so a new evaluation
  starts on a small share of its matches, and one that judges every match needs a daily cap.

  Background:
    Given a project with release_online_evaluations_editor on
    And a member who manages evaluations opens the editor

  # Picking it

  @integration
  Scenario: The agent judge asks for a model, a prompt and its tools
    When the member picks Agent judge
    Then How to judge shows a model, a prompt, the result type and the answers
    And it offers the tools "Read and search spans", "Run queries" and "Open links"
    And only "Read and search spans" is ticked
    And it offers no examples and no list of messages

  @integration
  Scenario: Opening links warns what a trace could do with it
    Given the member picked Agent judge
    When the member ticks "Open links"
    Then a warning says a trace could make the judge send data away
    And the warning goes when the member unticks it

  @unit
  Scenario: A new agent judge without a model takes the project's default
    Given the project has a default chat model
    When the member picks Agent judge
    Then its model is the project's default, as an LLM judge's is

  @unit
  Scenario: An agent judge without a model cannot be saved
    Given an agent judge with a prompt and no model
    Then the editor says to pick a model for the judge

  # Spend

  @unit
  Scenario: A new evaluation starts an agent judge on a share of its matches
    Given a new evaluation on every match
    When the member picks Agent judge
    Then the evaluation judges 2% of its matches

  @unit
  Scenario: A saved agent judge picked by name starts on a share of its matches too
    Given a new evaluation on every match
    When the member picks a saved agent judge
    Then the evaluation judges 2% of its matches

  @unit
  Scenario: A new evaluation opened on a saved agent judge starts on a share of its matches
    When the member starts a new evaluation from a saved agent judge
    Then it opens on 2% of its matches
    And a saved evaluation opens on the share it was saved with

  @unit
  Scenario: Leaving Agent judge gives a new evaluation its share back
    Given a new evaluation that Agent judge moved to 2% of its matches
    When the member picks another way to judge
    Then the evaluation judges every match again
    And a share the member set stays

  @unit
  Scenario: Picking an agent judge keeps a share the member already chose
    Given a new evaluation on half of its matches
    When the member picks Agent judge
    Then the evaluation still judges half of them

  @unit
  Scenario: Picking an agent judge on a saved evaluation keeps its share
    Given a saved evaluation on every match
    When the member picks Agent judge
    Then the evaluation still judges every match

  @unit
  Scenario: An agent judge on every match needs a daily cap
    Given an agent judge on every match and no daily cap
    Then the editor says to set a daily cap or judge a share of the matches
    And nothing is saved
    And with a cap, or on a share of the matches, it can be saved
    And a batch, which has no share, is asked for a cap alone

  @integration
  Scenario: The cost strip shows no price it cannot know
    Given an agent judge is picked
    When the strip has counted the matches
    Then it says up to 8 model calls a match
    And it says the cost depends on what the judge looks up

  # Saving

  @unit
  Scenario: Saving writes the agent judge with its tools
    Given an agent judge with a model, a prompt and two tools
    When it is saved
    Then the evaluator is written as langwatch/agent_judge with its result type and tools
    And it holds no messages, examples or extra questions

  @unit
  Scenario: A saved agent judge opens as it was saved
    Given a saved agent judge that sorts into categories and reads spans and links
    When its evaluation is opened
    Then the editor shows Agent judge with the same model, prompt, categories, failing answers and tools

  @unit
  Scenario: An agent judge saved without a model opens on the project's default
    Given an agent judge made over REST without a model
    When a member opens it in the editor
    Then the editor names no model of its own and takes the project's default
    And picked by name for another evaluation, it needs no model

  @integration
  Scenario: The list names an agent judge
    Given an online evaluation that runs an agent judge
    When the list of online evaluations shows it
    Then it reads "Agent judge" and not the evaluator's id

  @unit
  Scenario: An agent judge turned into an LLM judge keeps no tools
    Given a saved agent judge
    When the member picks LLM judge and saves
    Then the evaluator is written as an LLM judge with the same prompt
    And its settings hold no tools

  @unit
  Scenario: A version that changed the tools says so
    Given two versions of an agent judge with different tools
    When they are compared
    Then the comparison shows the tools before and after

  # Langy

  @unit
  Scenario: Langy fills in an agent judge
    Given a prompt is on the form
    When Langy sets the judge to langwatch/agent_judge with spans and queries as its tools
    Then the form holds an agent judge with those tools and the prompt it had

  # Other places

  @unit
  Scenario: An agent judge offers no guardrail code
    Given a saved agent judge
    Then its evaluator offers no code to call it on a live request
