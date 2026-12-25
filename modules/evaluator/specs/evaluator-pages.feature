Feature: Evaluators are created and edited on their own pages
  As a LangWatch user who keeps evaluators in a library
  I want each evaluator to have a page of its own
  So that I can link to it and see its settings beside its history

  Creating an evaluator and editing one take a page each instead of a drawer over the list. The
  drawers stay for screens that open one over their own work and wait for its answer, such as the
  experiments workbench, the studio and scenarios. Behind release_online_evaluations_editor.

  Background:
    Given a project with release_online_evaluations_editor on

  Rule: The list leads to the pages

    @integration
    Scenario: New Evaluator, Edit and History open the pages
      Given the evaluators page
      When the member picks New Evaluator, then Edit and History on a card
      Then the first opens the new evaluator page and the others the evaluator's own page

  Rule: A new evaluator is made on its page

    @unit
    Scenario: Each step of a new evaluator has its own address
      Given the new evaluator page
      When the address names a category, an evaluator type, code or a workflow
      Then the page opens on that step
      And a category or a type it does not know opens the first step

    @integration
    Scenario: A new evaluator goes from its category to its settings
      Given the new evaluator page
      When the member picks a category, then an evaluator
      Then each pick moves on in the address, so Back returns to the step before

    @integration
    Scenario: Creating a built-in evaluator opens its page
      Given the settings of a new built-in evaluator
      When the member names it and picks Create Evaluator
      Then it is created with those settings and its own page opens

    @integration
    Scenario: Creating a code evaluator opens its page
      Given the form of a new code evaluator
      When the member names it and picks Create evaluator
      Then it is created with its code and its own page opens

    @integration
    Scenario: Creating a workflow evaluator opens the studio
      Given the form of a new workflow evaluator
      When the member names it and picks Create & Open Editor
      Then the workflow and its evaluator are created and the studio opens on the workflow

    @integration
    Scenario: Leaving a new evaluator that was started asks first
      Given the settings of a new evaluator, its name typed and not created
      When the member picks Cancel, a link above the title or Back
      Then the page asks before leaving, and stays when the member declines
      And creating it asks nothing

  Rule: An evaluator's page edits it and shows its history

    @integration
    Scenario: An evaluator's page saves its settings and stays open
      Given the page of a built-in evaluator
      When the member changes its name and saves
      Then the evaluator is updated, the page says so and its versions are read again

    @integration
    Scenario: A code evaluator's page edits its code
      Given the page of a code evaluator
      When it opens
      Then it shows the saved name and code, and Save changes updates that evaluator

    @integration
    Scenario: An evaluator's page shows its versions and activity
      Given the page of an evaluator with versions and labels
      When it opens
      Then the versions, their labels and who changed it are listed beside the form
      And Deploy points a label at a version

    @integration
    Scenario: Leaving an evaluator with unsaved changes asks first
      Given the page of an evaluator whose name was changed and not saved
      When the member picks Cancel, the link back to the list or Back
      Then the page asks before leaving, and stays when the member declines
      And once the changes are saved it asks nothing

    @integration
    Scenario: What is typed while an evaluator's page saves is still unsaved
      Given the page of an evaluator whose save has not been answered
      When the member types on and the save works
      Then what was typed stays, and leaving the page asks first

    @integration
    Scenario: A save that works takes away the error of the one before
      Given the page of an evaluator whose save was refused
      When the member saves again and it works
      Then the error is no longer shown and the fields keep their values

    @integration
    Scenario: Every field of an evaluator's page starts at the same place
      Given the page of an evaluator with a model and a prompt
      When it opens
      Then each setting is under its label, as wide as the evaluator's name

    @integration
    Scenario: The page of an evaluator the project does not have says so
      Given an address naming an evaluator the project does not have
      When the member opens it
      Then the page says the evaluator does not exist and links back to the list

  Rule: Old drawer addresses land on the pages

    @unit
    Scenario: Each evaluator drawer has the page that took its place
      Given the addresses of the evaluator drawers, with and without an evaluator
      When their page is looked up
      Then an address naming an evaluator leads to its page and any other to the step it opened on

    @integration
    Scenario: An evaluator drawer opened on its own lands on the page
      Given an address naming an evaluator drawer on the evaluators, traces or online evaluations page
      When a member opens it
      Then the evaluator's page replaces that address, and no drawer opens

    @integration
    Scenario: A drawer another screen waits for stays a drawer
      Given an evaluator drawer opened over the workbench, over another drawer, or by a screen waiting for the saved evaluator
      When it opens
      Then the drawer opens over that screen and the address stays

    @integration
    Scenario: Without the flag every evaluator drawer opens as before
      Given release_online_evaluations_editor is off
      When a member opens an address naming an evaluator drawer
      Then the drawer opens and the address stays

  Rule: Quick Search leads to the pages

    @unit
    Scenario: New Evaluator in Quick Search opens the page
      Given Quick Search
      When the member picks New Evaluation
      Then the new evaluator page opens, and without the flag the drawer opens instead

    @integration
    Scenario: A visited evaluator page is kept in Recent
      Given the page of an evaluator and the new evaluator page
      When each is visited
      Then the evaluator is kept in Recent, and the new evaluator page is not

    @unit
    Scenario: An evaluator address that cannot be read is not kept in Recent
      Given an evaluator address with a percent sign that encodes nothing
      When it is visited
      Then the page opens as it would and nothing is kept in Recent
