Feature: A laptop install only pays for what it uses
  As someone installing LangWatch on my own machine
  I want the install to skip the parts I am not going to use
  So that I am running the product in minutes instead of waiting on a download
    the size of the rest of the install put together

  See _shared/contract.md §1, the promise is "~3 minutes to the full stack".

  # Context. The evaluator environment installs the evaluators that run on the
  # machine. No language model is downloaded: personal data is checked inside
  # the LangWatch process.

  # ===========================================================================
  # The default install is the lean one
  # ===========================================================================

  Scenario: No language model is downloaded for personal data
    Given someone runs the installer for the first time
    When the evaluator environment is prepared
    Then no language model for personal data is downloaded
    And there is no setting that asks for one

  Scenario: The install carries no build tooling at rest
    Given the installer has finished preparing the application
    When the server is running
    Then the application tree holds only what running it needs
    And no compiler, test runner or linter was ever installed on the machine
    # The app arrives prebuilt and pruned by the recipe the production image
    # uses (ADR-180, 09-prebuilt-app.feature), so nothing is pruned locally.

  # ===========================================================================
  # An evaluator this install cannot run is named, never shrugged at
  # ===========================================================================

  # An evaluator can be retired from the product while a saved evaluation still
  # names it, so the question is what the person who opens that evaluation sees. A blank page, an "internal error" or a silent
  # pass all mean the same thing to them, which is that the product will not
  # tell them what is wrong or what to do about it.

  @integration
  Scenario: An old evaluation that still names a retired evaluator offers a replacement
    Given an evaluation saved long ago that names an evaluator this install no longer has
    When they open its configuration page
    Then the page loads rather than failing
    And it names the evaluator that is no longer available
    And it offers the evaluators they can pick instead

  @unit
  Scenario: Running one fails naming the evaluator, not with an unknown error
    Given an evaluation saved long ago that names an evaluator this install no longer has
    When it runs
    Then the failure names the evaluator that could not be found
    And it is reported as a known failure rather than an unknown one

