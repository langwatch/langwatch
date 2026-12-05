Feature: PostHog campaign conversion events
  As the team sending email campaigns
  I want sign in, sign up and paid subscription captured in PostHog with campaign attribution
  So that one funnel shows email click, app usage, sign up and paid

  Background:
    Given the browser stores first-touch attribution from "ref" and "utm_*" URL params and the referrer
    And langwatch.ai adds its first-touch referrer as "lw_referrer" and its PostHog id as "lw_did" to app links
    And posthog-js identifies a browser person by the user id
    And trackServerEvent uses that same user id as the distinct id so both sides join

  # ---------------------------------------------------------------------------
  # First touch through every sign-up path
  #
  # langwatch.ai links to the app root, which sends a signed-out visitor to
  # /auth/signin. An email sign-up finishes in the tab the confirmation mail
  # opens, and a bot check on the auth pages reloads them with the sign-in page
  # as the referrer. The first touch has to survive all three.
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A sign-up finished in the confirmation mail's tab keeps the first touch
    Given a visitor landed on the app with utm_source, lw_referrer and lw_did
    When they open the confirmation link in a new tab of the same browser
    Then the attribution the onboarding form reads there is the landing's

  @integration
  Scenario: A redirect to the sign-in page before any effect runs keeps the landing params
    Given a visitor lands on the app root with utm_source and lw_did
    And the app replaces the address with the sign-in page on its first render
    When the page finishes mounting
    Then the landing's utm_source and website id are stored

  @integration
  Scenario: A referrer from the app's own pages is never the first touch
    Given the page's referrer is the app's sign-in page, as after a bot check reload
    When the attribution capture runs
    Then no referrer is stored
    And a later landing from another site still records its referrer

  @integration
  Scenario: A forwarded referrer naming the app itself is dropped
    Given the URL carries lw_referrer pointing at the app's own sign-in page
    When the attribution capture runs
    Then no referrer is stored

  @integration
  Scenario: A first touch older than 30 days gives way to the next visit
    Given a first touch with utm_source "old" was stored 31 days ago
    When a visitor lands with utm_source "new"
    Then the stored utm_source is "new"

  @integration
  Scenario: A browser that refuses storage still renders the app and signs up without attribution
    Given the browser refuses device storage
    When the attribution capture runs and the onboarding form reads attribution
    Then nothing is thrown and every attribution field is empty

  # ---------------------------------------------------------------------------
  # signed_in: an identified user loaded the app
  # ---------------------------------------------------------------------------

  @unit
  Scenario: An identified user loading the app tracks signed_in with stored attribution
    Given first-touch attribution is stored with utm_source "newsletter" and utm_campaign "weekly"
    When an identified user loads the app
    Then one "signed_in" PostHog event is captured
    And it carries utm_source "newsletter" and utm_campaign "weekly"

  @unit
  Scenario: UTM params on the current URL are reported on signed_in
    Given first-touch attribution is stored with utm_source "google"
    And the current URL has utm_source "newsletter" and utm_content "cta"
    When an identified user loads the app
    Then the "signed_in" event carries utm_source "newsletter" and utm_content "cta"
    And it carries none of the stored attribution

  @unit
  Scenario: Site links with only lw_* params keep the stored campaign on signed_in
    Given first-touch attribution is stored with utm_source "linkedin" and utm_campaign "launch"
    And the current URL has only lw_referrer and lw_did from langwatch.ai
    When an identified user loads the app
    Then the "signed_in" event carries the stored campaign
    And it carries the referrer without its query and the website distinct id

  @unit
  Scenario: signed_in without any attribution carries no attribution properties
    Given no attribution is stored and the current URL has no UTM params
    When an identified user loads the app
    Then one "signed_in" PostHog event is captured with no properties

  @unit
  Scenario: signed_in is captured once per browser session
    Given an identified user already tracked "signed_in" in this browser session
    When the user loads the app again in the same session
    Then no further "signed_in" event is captured

  @unit
  Scenario: A different user signing in on the same tab tracks signed_in again
    Given user A tracked "signed_in" in this browser session
    When user B is identified on the same tab
    Then a "signed_in" event is captured for user B

  @unit
  Scenario: A user who already signed in on the tab is not counted again after another user
    Given user A and then user B tracked "signed_in" in this browser session
    When the tab reloads and user A is identified again
    Then no further "signed_in" event is captured

  @unit
  Scenario: Anonymous visitors track no signed_in event
    When a visitor without a session loads the app
    Then no "signed_in" event is captured

  # ---------------------------------------------------------------------------
  # organization_created: where sign-up attribution reaches the server
  #
  # The signed_up milestone is tracked at account creation, before the
  # browser has sent attribution. The onboarding form delivers it, so the
  # attribution is tracked there on its own event and on the person.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Organization creation tracks sign-up attribution in PostHog
    Given a user completes onboarding with utm_source "newsletter" and utm_medium "email"
    When the organization is initialized
    Then an "organization_created" PostHog event is tracked for that user id
    And it carries the organization id, utm_source "newsletter" and utm_medium "email"
    And the person properties signup_utm_source and signup_utm_medium are set once

  @unit
  Scenario: A sign-up from langwatch.ai joins the visitor's website journey in PostHog
    Given a user completes onboarding with the website PostHog id the site forwarded
    When the organization is initialized
    Then that website id is aliased to the user id in PostHog

  @unit
  Scenario: A sign-up without a website PostHog id sends no alias
    Given a user completes onboarding with no website id, the cookieless placeholder or their own user id
    When the organization is initialized
    Then no alias is sent

  @unit
  Scenario: Organization creation without attribution tracks no attribution properties
    Given a user completes onboarding with no attribution
    When the organization is initialized
    Then the "organization_created" event carries no attribution properties
    And no person property is set

  @unit
  Scenario: A failure while tracking organization_created does not fail onboarding
    Given tracking the event throws
    When the organization is initialized
    Then the error is captured and nothing is thrown

  @unit
  Scenario: Initializing an organization through the procedure tracks organization_created
    Given a user submits the onboarding form with utm_source "newsletter"
    When the initializeOrganization procedure succeeds
    Then an "organization_created" PostHog event is tracked with utm_source "newsletter"

  # ---------------------------------------------------------------------------
  # subscription_started: a subscription became active
  #
  # Billing records the fact on its lifecycle pipeline, with the plan and the
  # organization's members, only on the transition to active. Nurturing
  # subscribes to it and tracks the event for every member.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A started subscription tracks subscription_started for every organization member
    Given an organization with two members
    When its subscription becomes active on plan "GROWTH_SEAT_EUR_MONTHLY"
    Then a "subscription_started" PostHog event is tracked for each member user id
    And each carries the plan and the organization id

  @unit
  Scenario: A redelivered started subscription tracks subscription_started once
    Given a started subscription was delivered to nurturing
    When the same started subscription is delivered again
    Then each member gets one "subscription_started" event

  @unit
  Scenario: subscription_started is skipped when PostHog is not configured
    Given no PostHog key is configured
    When a started subscription is delivered to nurturing
    Then no event is tracked and nothing is thrown

  @unit
  Scenario: A failed member lookup does not break the webhook
    Given the organization member lookup fails
    When a subscription becomes active
    Then nothing is recorded and nothing is thrown

  @unit
  Scenario: A PostHog client that cannot be built does not fail the delivery
    Given building the PostHog client throws
    When a started subscription is delivered to nurturing
    Then the failure is logged and nothing is thrown

  @unit
  Scenario: The first successful payment reports the subscription as started
    Given a subscription that is not active yet
    When its invoice payment succeeds
    Then the subscription is reported as started with its plan and organization id

  @unit
  Scenario: A renewal payment does not report the subscription as started
    Given a subscription that is already active
    When a later invoice payment succeeds
    Then the subscription is not reported as started

  @unit
  Scenario: A Stripe update that activates a subscription reports it as started
    Given a subscription that is not active yet
    When Stripe reports the subscription as active
    Then the subscription is reported as started with its plan and organization id

  @unit
  Scenario: A Stripe update on an active subscription does not report it as started
    Given a subscription that is already active
    When Stripe reports a quantity change
    Then the subscription is not reported as started
