Feature: PII detection in the online evaluation editor points at Data privacy
  How to judge offers PII detection as an engine of its own. It runs on our PII
  Redaction Model or the simple check inside LangWatch (ADR-213), and saves the "presidio/pii_detection" evaluator with
  the specialised engine naming it, which every supported release reads (ADR-234). Finding personal data after it is stored is the weaker answer:
  redacting it as traces arrive keeps it out of storage, for the kinds the level covers. So the PII body shows the project's PII
  redaction level from Data privacy, and offers to turn redaction on (modules/data-privacy/adrs/002).

  Background:
    Given a project with release_online_evaluations_editor on
    And a member who manages evaluations opens the editor

  # The PII body

  @integration
  Scenario: Picking PII detection shows what it looks for
    When the member picks PII detection
    Then the body lists the kinds of personal data to find, with person names, locations, email addresses and phone numbers ticked
    And it shows the confidence a finding needs, 0.5 by default

  @unit
  Scenario: A PII draft saves the PII detection evaluator with the specialised engine naming it
    Given a PII draft looking for person names and email addresses at a confidence of 0.7
    When the draft is written
    Then the evaluator type is "presidio/pii_detection" with those kinds switched on and every other kind off
    And its minimum threshold is 0.7
    And its engine is the specialised engine naming "presidio/pii_detection", so a previous release reads it

  @unit
  Scenario: A saved PII evaluator opens in the PII body
    Given an online evaluation on a saved "presidio/pii_detection" evaluator
    When the editor reads it
    Then the PII body shows its kinds and its threshold, and can be edited
    And a kind its settings do not name keeps the catalogue default

  @unit
  Scenario: A PII evaluator saved before the national ID kinds opens with them ticked
    Given a saved PII evaluator whose settings turn Aadhaar numbers off and name no CPF or other national ID
    When the editor reads it
    Then Aadhaar numbers, CPF and every other national ID kind are ticked

  @unit
  Scenario: A save keeps the settings the PII body does not show
    Given a saved PII evaluator whose settings hold a key the body does not edit
    When the member saves a new threshold
    Then that key is kept

  @unit
  Scenario: PII detection reads the input and the output
    Given the query selects neither input nor output
    When the member saves a PII draft
    Then Save says PII detection reads input and output and writes nothing

  @unit
  Scenario: PII detection needs a kind to look for
    Given a PII draft with every kind unticked
    When the member saves it
    Then Save says to pick at least one kind of personal data and writes nothing

  @unit
  Scenario: A threshold outside 0 to 1 is refused
    Given a PII draft with a threshold of 1.5
    When the member saves it
    Then Save says the confidence is a number from 0 to 1 and writes nothing

  # The redaction note

  @integration
  Scenario: With redaction off the note offers to turn it on
    Given the project's PII redaction is off in Data privacy
    And the member may manage the project
    When the member picks PII detection
    Then the note says redaction is off, that redaction replaces personal data before it is stored, and which kinds Essential and Strict cover
    And it offers "Turn on redaction"

  @integration
  Scenario: Turn on redaction switches the project to Essential and lands in Data privacy
    Given the project's PII redaction is off in Data privacy
    And the member may manage the project
    When the member picks PII detection and turns on redaction, confirming the dialog
    Then the dialog says Essential replaces emails, phone numbers, card numbers, IPs and national IDs as traces arrive, at no cost
    And the project's PII redaction is set to Essential
    And the member lands on the Data privacy settings page

  @integration
  Scenario: Turn on redaction that fails says so and stays in the editor
    Given the project's PII redaction is off in Data privacy
    And the member may manage the project
    When the member turns on redaction and the write is refused
    Then a failure notice is shown
    And the member stays in the editor with the draft as it was

  @integration
  Scenario: A member who cannot manage the project is sent to Data privacy instead
    Given the project's PII redaction is off in Data privacy
    And the member may not manage the project
    When the member picks PII detection
    Then the note asks a project admin to turn redaction on
    And it links to Data privacy, with no Turn on redaction button

  @integration
  Scenario: With Essential on the note says names are kept as sent
    Given the project's PII redaction is Essential
    When the member picks PII detection
    Then the note says emails, phone numbers and IDs are replaced before traces are stored
    And that person names and addresses are kept as sent, with a link to Data privacy to redact them too

  @integration
  Scenario: With Strict on the note says stored traces hold markers, not values
    Given the project's PII redaction is Strict
    When the member picks PII detection
    Then the note says redaction is on and that stored traces hold markers such as [PERSON] in place of the values
    And it says each marker still counts as found
    And Save stays available

  @integration
  Scenario: A redaction level that cannot be read shows no note
    Given the project's PII redaction level cannot be read
    When the member picks PII detection
    Then no redaction note is shown and the body still works

  # Where the PII model is unavailable

  @integration
  Scenario: PII detection older than its price is saved without the plan
    Given a saved PII evaluation from before PII checks needed a payer, in an organization without the plan
    When the member renames it and saves
    Then it is saved, as the simple check answers it
    And the body says it runs the free simple check, and offers to upgrade for the PII model
    And one made since is not saved, and neither is one on a self-hosted server without the licence

  @integration
  Scenario: PII detection older than its price is moved to another PII evaluator without the plan
    Given a saved PII evaluation from before PII checks needed a payer, in an organization without the plan
    When the member picks another PII evaluator for it and saves
    Then it is saved, as the evaluation keeps its age

  @integration
  Scenario: Test it of PII detection names the evaluation it edits
    Given a saved PII evaluation that is open in the editor
    When the member tests it
    Then the test names the evaluation, which the check is dated by
    And a test of another judge does not

  @integration
  Scenario: The body says when the free simple check runs
    Given PII detection older than its price without a payer, or a self-hosted server without the PII model
    When the member opens it in the editor, or picks PII detection there
    Then the body says the free simple check runs
    And where our PII model answers, it says neither

  @integration
  Scenario: An organization without a plan for the PII model is told to upgrade
    Given the organization has no plan the PII model runs on
    When the member picks PII detection
    Then the body says PII detection needs a paid plan, or on a self-hosted server an Enterprise licence, naming only the one that applies
    And it has a button to the plan or licence page, or says whom to ask
    And Save says PII detection cannot run here and writes nothing
