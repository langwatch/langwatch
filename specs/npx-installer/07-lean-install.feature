Feature: A laptop install only pays for what it uses
  As someone installing LangWatch on my own machine
  I want the install to carry only what running the product needs
  So that I am running it in minutes

  See _shared/contract.md §1, the promise is "~3 minutes to the full stack".

  Scenario: The install carries no build tooling at rest
    Given the installer has finished preparing the application
    When the server is running
    Then the application tree holds only what running it needs
    And no compiler, test runner or linter was ever installed on the machine
    # The app arrives prebuilt and pruned by the recipe the production image
    # uses (ADR-180, 09-prebuilt-app.feature), so nothing is pruned locally.

  # ===========================================================================
  # A saved evaluation that names a retired evaluator
  # ===========================================================================

  @integration
  Scenario: An old evaluation that still names a retired evaluator offers a replacement
    Given an evaluation saved long ago that names an evaluator LangWatch no longer has
    When they open its configuration page
    Then the page loads rather than failing
    And it names the evaluator that is no longer available
    And it offers the evaluators they can pick instead

  @unit
  Scenario: Running one fails naming the evaluator, not with an unknown error
    Given an evaluation saved long ago that names an evaluator LangWatch no longer has
    When it runs
    Then the failure names the evaluator that could not be found
    And it is reported as a known failure rather than an unknown one

