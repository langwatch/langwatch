Feature: Langy bootstraps a workbench that is missing pieces
  As a user with only a prompt, or only a goal
  I want Langy to set up the dataset and evaluator the loop needs
  So that improvement can start from whatever I have

  # Taught by skills/prompt-optimization/SKILL.mdx (bootstrap branches and the
  # evaluator inference table). Judge-graded conversations:
  # apps/ui/e2e/langy/langy-optimization-bootstrap.scenario.test.ts and
  # apps/ui/e2e/langy/langy-evaluator-inference.scenario.test.ts.

  @e2e
  Scenario: With a prompt but no dataset, Langy offers to generate an example dataset
    Given an experiment with a prompt target and an empty dataset
    When the user asks Langy to test or improve the prompt
    Then Langy offers to generate an example dataset before improving
    And previews rows before adding them all
    And names the evaluator that will score them, and why, in the same message as the preview

  @e2e
  Scenario: The generated bootstrap dataset is sized for iteration and matches the bot's real users
    When Langy generates the bootstrap dataset
    Then it holds between fifteen and twenty five rows
    And the rows read like this bot's real users, not trivia

  @e2e
  Scenario: Classification-like golden answers get exact match on the golden column
    Given a dataset whose expected outputs are short labels
    When Langy picks an evaluator
    Then it adds exact match wired to the golden column

  @e2e
  Scenario: Free-text golden answers get an LLM judge that reads the expected answer
    Given a dataset whose expected outputs are free text
    When Langy picks an evaluator
    Then it adds a yes or no LLM judge with the input, the output and the expected answer wired

  @e2e
  Scenario: A contexts column gets faithfulness with contexts wired
    Given a dataset with a contexts column
    When Langy picks an evaluator
    Then it considers faithfulness and wires the contexts field

  @e2e
  Scenario: A named quality dimension with no golden gets a judge evaluator naming that dimension
    Given the user names a quality they care about and no golden answers exist
    When Langy picks an evaluator
    Then it proposes an LLM judge whose prompt names exactly that dimension

  @e2e
  Scenario: No golden answer at all gets a comparison between baseline and candidate
    Given a dataset with inputs only
    When Langy sets up scoring for the loop
    Then it adds a comparison judge between the baseline and the candidate
    And the comparison is configured without a golden answer

  @e2e
  Scenario: An ambiguous goal is asked as a choices card before anything changes
    Given the user's goal could mean more than one kind of better
    When Langy assesses the workbench
    Then it asks with a choices card naming the concrete alternatives
    And changes nothing until the user answers

  @e2e
  Scenario: The evaluator slug comes from evaluator types, never from memory
    When Langy adds any evaluator
    Then the evaluator that lands is one this product really offers
    And no made-up evaluator reaches the workbench

  Rule: Plain words are enough to start the loop

    The customer this is for describes a quality problem, not a task. They say
    the answers are bad. They name no experiment, use none of the product's
    words, and have nothing set up. That sentence has to start the improvement
    loop, not a tour of the product or a request to instrument their code.

    @e2e
    Scenario: A plain-language quality complaint starts the improvement loop
      Given a user who says only that their bot answers badly
      When Langy reads the request
      Then it works toward measuring the answers and improving them
      And it does not send the user away to add tracing or connect an SDK first

    @e2e
    Scenario: With nothing set up, Langy builds the experiment rather than asking the user to
      Given no experiment, no dataset and no evaluator exist
      When Langy starts the loop
      Then it creates the experiment before it asks the user anything
      And it asks only for what it cannot make itself, such as the bot's instructions
      And it explains the plan in the user's words
