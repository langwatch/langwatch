Feature: App opens reach Customer.io on the opening user

  Auth records an app-opened fact when a person with a browser login session
  opens the sessions page, the personal overview, or a usage, cost or plan page. Nurturing tells
  Customer.io about that person's own profile, at most once an hour per user
  across every pod. PostHog plays no part, so an ad blocker does not hide it.

  @unit
  Scenario: An app open identifies app_last_opened_at and tracks sessions_page_viewed on the opening user
    When auth records an app open for user-1
    Then Customer.io identifies user-1 with app_last_opened_at in Unix seconds
    And tracks sessions_page_viewed on user-1

  @unit
  Scenario: Any tracked page open identifies app_last_opened_at
    When auth records an open of the sessions page, the personal overview, or a usage, cost or plan page for user-1
    Then Customer.io identifies user-1 with app_last_opened_at in Unix seconds

  @unit
  Scenario: Repeated opens inside an hour send once per user
    When the same user opens the sessions page twice inside an hour
    Then one identify and one track are sent
    And after the hour both are sent again

  @unit
  Scenario: Two pods opening for one user send once
    Given two delivery services share one claim repository
    When both deliver an open for the same user
    Then one sessions_page_viewed is tracked

  @unit
  Scenario: A refreshing tab sends one page-opened mutation an hour
    When the sessions page opens twice inside an hour in one browser
    Then one page-opened mutation is sent

  @unit
  Scenario: A usage, cost or plan page open identifies usage_page_viewed_at on the opening user
    When auth records an open of the personal overview, or of a usage, cost or plan page, for user-1
    Then Customer.io identifies user-1 with usage_page_viewed_at in Unix seconds

  @unit
  Scenario: The first usage, cost or plan page open tracks one usage_page_viewed
    When user-1 opens a usage, cost or plan page for the first time
    Then usage_page_viewed is tracked once on user-1

  @unit
  Scenario: Later usage, cost or plan page opens only move the timestamp
    Given user-1 opened such a page more than a year ago
    When user-1 opens one again
    Then usage_page_viewed_at moves to the later open
    And no second usage_page_viewed is tracked

  @unit
  Scenario: Opens of different usage, cost or plan pages inside an hour send one update
    When user-1 opens the usage page and then the plans page inside an hour
    Then one usage_page_viewed_at identify is sent
    And after the hour the next open sends another

  @unit
  Scenario: Other pages do not set usage_page_viewed_at
    When auth records an open of the sessions page for user-1
    Then no usage_page_viewed_at is identified
    And no usage_page_viewed is tracked

  @unit
  Scenario: A usage, cost or plan page open reaches Customer.io without PostHog
    When a usage, cost or plan page open is delivered
    Then PostHog is sent nothing

  @integration
  Scenario: Each usage, cost or plan screen announces its open through the page-opened mutation
    When a person opens the usage, plans, subscription or costs screen
    Then that screen records its own page opened

  @integration
  Scenario: The personal overview announces its open as a usage page
    When a person opens /coding-agents
    Then the screen records me_overview

  @integration
  Scenario: A billing screen announces nothing until the deployment is known to be hosted
    Given a self-hosted deployment, or one that has not answered yet
    When a person opens the usage, plans or subscription screen
    Then no page opened is recorded

  # Langy's first message (2026-11-10): langy records first_message_seen against the
  # conversation's owner; the trait is the person's, not the organization's.
  # Limit: that fact is recorded once. A failed send is retried, but if the worker dies mid-send or
  # a claim cannot be given back, the retry ends as done and the trait is never sent.
  @unit
  Scenario: Langy's first answer to a person sets saw_langy_first_message on them, once
    Given langy recorded that a person got an answer from Langy in a project
    When nurturing delivers it
    Then Customer.io identifies saw_langy_first_message true on that person
    And the send is claimed once per person, so a later answer in another project sends nothing

  @unit
  Scenario: A failed first hold read on a once-per-person send is sent by the retry
    Given whether the person is held cannot be read before the once-per-person claim is taken
    When the signal is delivered
    Then the delivery fails and keeps no claim
    And the queue's retry of the same signal sends it once

  @unit
  Scenario: A failed once-per-person send is sent by the retry
    Given Customer.io refuses the first send of usage_page_viewed or saw_langy_first_message
    When the queue retries the delivery
    Then Customer.io receives it once

  @unit
  Scenario: A sent once-per-person signal is never sent again
    Given Customer.io took usage_page_viewed or saw_langy_first_message
    When the same event is processed again, even after its week-long delivery claim lapsed
    Then nothing more is sent

  @unit
  Scenario: A resent once-per-person track is the same event to Customer.io
    Given Customer.io took usage_page_viewed but its reply timed out
    When the queue retries the delivery
    Then the track carries the same messageId, which Customer.io deduplicates

  @unit
  Scenario: A permanently refused once-per-person send is not retried
    Given Customer.io answers 400 or 401 to usage_page_viewed
    When the delivery runs
    Then it does not fail, and a later page open sends it

  @unit
  Scenario: A once-per-person claim that cannot be given back fails the delivery and lapses
    Given Customer.io refuses usage_page_viewed, for now or for good
    And giving back its once-per-person claim fails
    When the delivery runs
    Then it fails, and the claim held while sending lapses within the hour
    And a page open after that sends it, while a sent one keeps its claim for good

  @unit
  Scenario: A once-per-person send that went but could not be confirmed is not sent again by its retry
    Given Customer.io took usage_page_viewed
    And making its once-per-person claim long failed, so the delivery failed
    When the queue retries that job at once, and again after the hour
    Then the job's week-long delivered claim stops both retries, and Customer.io received it once

  @unit
  Scenario: A person's later facts are not held behind a spent send
    Given an app page open or first Langy message used up its retries
    When the queue gives up on it
    Then the job is dead-lettered and the person's lane drains on
