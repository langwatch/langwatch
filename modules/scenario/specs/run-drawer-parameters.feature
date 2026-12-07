Feature: Parameters in the run drawers
  As a person reading a scenario run
  I want to see what the run was given before what it did with it
  So that I can tell which account, tenant or test data a result belongs to
  without hunting for it.

  Background: what a run records.
    A run records each parameter value it resolved, and the names of the
    secrets it used but never their values. A value is either a plain value
    (a string, number or boolean) or a fixture (one entity object or a list of
    them, for a connector's setup). Two drawers show a run: the run detail
    drawer and the run drawer opened from agent testing. Both list the
    parameters the same way.

  Rule: The parameters read first

    @integration
    Scenario: The run detail drawer lists the parameters before anything else
      Given a run that resolved "account_tier" as "platinum" and ran a setup hook
      When someone opens its run detail drawer
      Then the parameters are the first section
      And they read before the setup band

    @integration
    Scenario: The agent testing run drawer lists the parameters above the conversation
      Given a run opened from agent testing that resolved "account_tier" as "platinum" and ran a setup hook
      When its run drawer opens
      Then the parameters read before the setup band
      And nothing about the parameters sits under the results

    @integration
    Scenario: A run that recorded no parameters shows no parameters
      Given a run that recorded no parameters
      When its run drawer opens
      Then no parameters section shows

  Rule: Each row names the parameter, its value and where the value came from

    @integration
    Scenario: A plain value reads as text marked as a value
      Given a run that resolved "seats" as 12
      When its run drawer opens
      Then the "seats" row shows 12 marked "Value"

    @integration
    Scenario: A fixture reads as one line of JSON that opens into the whole value
      Given a run whose "users" fixture is one user with an email and the role "ADMIN"
      When its run drawer opens
      Then the "users" row is marked "Fixture" and shows its JSON on one line, closed
      When the reader opens the "users" row
      Then the whole value shows as foldable JSON, every string in full, with a button to copy it

    @integration
    Scenario: A secret reads as its name and a mask marked as a secret
      Given a run that used the secret "api_token"
      When its run drawer opens
      Then the "api_token" row shows "••••••••" marked "Secret" and no value
