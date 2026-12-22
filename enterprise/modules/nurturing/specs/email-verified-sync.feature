Feature: Nurturing tells Customer.io whether each person confirmed their email
  Every 15 minutes one job reads each person's email_verified from user's own rows and sets it
  on the person's existing Customer.io profile. It is off at release and switched on in stages:
  one profile, a small group, then everyone at a slow pace (process README, "Switching on the
  email verified sync").

  # Off unless NURTURING_EMAIL_VERIFIED_SYNC is "on".
  @unit
  Scenario: The email verified sync sends nothing until it is switched on
    Given a deployment that sets no email verified sync switch
    When the sync runs over people with confirmed and unconfirmed addresses
    Then nothing is sent to Customer.io and no account is read

  # The CDP identify creates unknown people; the Track API's update with _update: true never does.
  @unit
  Scenario: Every email verified call the sync makes is update-only
    Given the sync is switched on over several people
    When it runs
    Then every call is a Track API person update carrying _update true
    And no call goes to the identify, batch or any other creating endpoint

  @unit
  Scenario: A confirmed person is sent true and an unconfirmed one false
    Given the sync is switched on over a confirmed and an unconfirmed person who sign in with a password
    When it runs
    Then Customer.io is told email_verified true for the first and false for the second

  # Microsoft may create an account unconfirmed when the tenant sends no verification claim.
  @unit
  Scenario: An unconfirmed person whose only sign-in is Microsoft is sent no value
    Given the sync is switched on over an unconfirmed person who signs in only with Microsoft
    And an unconfirmed person who signs in with Microsoft and a password
    And a confirmed person who signs in only with Microsoft
    When it runs
    Then nothing is sent for the first, false for the second and true for the third

  @unit
  Scenario: A refused send is sent again on the next run
    Given the sync is switched on over more people than one page holds
    And Customer.io refuses a call in the second page
    When the sync runs, fails, and runs again once Customer.io takes calls
    Then the second run sends the whole second page and everything after it
    And the first page, sent before the refusal, is not sent again

  @unit
  Scenario: Many people changed at the same instant are each sent once
    Given the sync is switched on over more people than two pages hold, all changed at one instant
    When it runs, in one run and across runs capped below a page
    Then every person is sent exactly once

  # Stages one and two of the switch-on.
  @unit
  Scenario: A list of people limits the sync to them and moves no watermark
    Given the sync is switched on with a list of two user ids
    When it runs twice
    Then each run sends those two people only
    And the walk over everyone has not started

  # Changes that bump no updatedAt (a linked sign-in method) are caught by the weekly full pass.
  @unit
  Scenario: A walk that caught up starts over from the first person a week after its pass began
    Given the sync walked everyone and caught up
    When it runs a week after the pass began
    Then the next run sends everyone again from the first person
