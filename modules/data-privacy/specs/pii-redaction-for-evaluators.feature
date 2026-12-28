Feature: The PII evaluator reads and turns on the project's PII redaction
  The online evaluation editor's PII body shows the project's PII redaction level and offers to
  turn redaction on (modules/data-privacy/adrs/002). Whether the PII model runs there is read from
  the evaluator catalogue, as the evaluator drawer reads it (ADR-213).
  dataPrivacy.getPiiRedactionLevel reads the level; dataPrivacy.turnOnPiiRedaction writes
  Essential into the project's own rule. Strict is not offered here: on Cloud it is priced and
  needs an organization admin to accept the price, which the Data privacy page asks for.

  Rule: The read is a project read

    @unit
    Scenario: The read asks only to view the project
      When the read's route is declared
      Then it asks for project:view on the project named
      And a project member is answered the level, and someone without access is refused

  Rule: Turning redaction on writes Essential into the project's own rule

    @unit
    Scenario: Redaction that is off is turned on at Essential
      Given a project whose PII redaction is off
      When a project admin turns on PII redaction
      Then the project's own rule is written with the level Essential, keeping every other field it sets
      And the answer is the level "ESSENTIAL"

    @unit
    Scenario: Redaction that is already on is left as it is
      Given a project whose PII redaction resolves to Strict
      When a project admin turns on PII redaction
      Then nothing is written
      And the answer is the level "STRICT"

    @unit
    Scenario: A level set on another server since the last read is left as it is
      Given a server that last read the project's PII redaction as off
      And another server has since set it to Strict
      When a project admin turns on PII redaction on the first server
      Then the project's rule keeps Strict
      And the answer is the level "STRICT"

    @unit
    Scenario: Turning redaction on asks to manage the project
      When the write's route is declared
      Then it asks for project:manage on the project named, as a project rule written in Data privacy does

    @unit
    Scenario: A member who may not manage the project is refused before anything is written
      Given a member with only project:view
      When the member turns on PII redaction
      Then the call is refused as forbidden
      And nothing is written
