# The evaluator drawer's whole-form slot. The example refusal is ADR-219's.
# Scenario ids (EVD-nn) are the handles spec/red.log uses.
Feature: The evaluator drawer says why a save was refused
  A refusal that names no field has no input to sit beside, so the create and edit drawer shows it
  in its whole-form slot, in the presentation registry's words, instead of dropping it. The slot
  is the drawer's only report of such a refusal: no toast is raised beside it.

  # EVD-01
  @integration
  Scenario: Saving an evaluator while the email address is unconfirmed says what to do
    Given a person whose email address is not confirmed has the new evaluator drawer open
    When they save the evaluator and the server refuses with email_confirmation_required
    Then the drawer shows "Confirm your email address to continue"
    And it points them to Settings > Security for a new confirmation link
