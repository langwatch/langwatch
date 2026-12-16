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
  # Nothing is written to the device: the first touch is held in memory for
  # one page load and travels between page loads in URLs. langwatch.ai links
  # to the app root, which sends a signed-out visitor to /auth/signin with the
  # landing URL as its callbackUrl. An email sign-up finishes wherever the
  # confirmation mail is opened, so the server carries the first touch on the
  # link. A bot check on the auth pages reloads them with the sign-in page as
  # the referrer.
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Attribution is held in memory and never written to the device
    Given a visitor lands on the app with utm_source, lw_referrer and lw_did
    When the attribution capture runs
    Then the first touch is held
    And nothing is written to session or local storage

  @integration
  Scenario: The sign-in redirect keeps the landing's first touch in its callbackUrl
    Given a signed-out visitor landed from another site, so the landing holds that referrer
    And the app sends them to the sign-in page with the landing URL as its callbackUrl
    When the sign-in page loads
    Then the callbackUrl carries the held first touch and the marker
    And the landing's utm_source, the other site as referrer and the website id are held

  @integration
  Scenario: A redirect to the sign-in page before any effect runs keeps the landing params
    Given a visitor lands on the app root with utm_source and lw_did
    And the app replaces the address with the sign-in page on its first render
    When the page finishes mounting
    Then the landing's utm_source and website id are held

  @integration
  Scenario: A sign-up request carries the held first touch to the server
    Given a first touch is held with utm_source, a referrer and a website id
    When the sign-up form asks for a confirmation link
    Then the request carries that first touch
    And a field the contract refuses, such as a script address as referrer, is left out

  @unit
  Scenario: A sign-up confirmed on another device keeps the first touch the link carries
    Given a sign-up request carries utm_source, utm_campaign, the site's referrer and visitor id
    When the confirmation link is mailed
    Then the link carries them and the marker that it carries the whole first touch

  @unit
  Scenario: The sign-up request refuses a first touch that is not one
    Given a sign-up request whose first touch names a script address as referrer or a website id that is not a PostHog id
    When the request is validated
    Then it is refused

  @integration
  Scenario: A sign-up confirmed in a new tab keeps the first touch from its link
    Given a confirmation link that carries utm_source, lw_referrer, lw_did and the marker
    When it is opened in a new tab from a mail client
    Then the link's first touch is held
    And the mail client is not taken for the referrer

  @integration
  Scenario: The sign-up's full navigations carry the held first touch
    Given a first touch is held
    When the sign-up navigates in full to a path on this site, such as the join step or the app root
    Then that path carries the first touch and the marker
    And params already on the path win
    And a path naming its own campaign gets none of the held campaign fields
    And an address off this site, before or after normalising, is left untouched

  @integration
  Scenario: Provider sign-in and sign-up links carry the held first touch
    Given a first touch is held
    When the sign-in or sign-up screen hands the visitor to Google, GitHub or a company connection
    Then the provider's callback carries the first touch
    And the link to create an account carries it in its callbackUrl

  @integration
  Scenario: The join step's departures carry the held first touch
    Given a first touch is held when sign-up reaches the join step
    When the step moves on to workspace creation or into the joined organization
    Then the address it leaves for carries the first touch

  @integration
  Scenario: The CLI sign-in stamps its lead source on the held first touch
    Given onboarding lends a held first touch with no lead source yet
    When the CLI sign-in screen records its lead source
    Then onboarding holds "cli" as the lead source

  @integration
  Scenario: Without a held first touch the sign-up's navigations are unchanged
    Given no first touch is held
    When the sign-up navigates in full to a path on this site
    Then the path is left as it was

  @integration
  Scenario: A referrer from the app's own pages is never the first touch
    Given the page's referrer is the app's sign-in page, as after a bot check reload
    When the attribution capture runs
    Then no referrer is held
    And a later landing from another site still records its referrer

  @integration
  Scenario: A forwarded referrer naming the app itself is dropped
    Given the URL carries lw_referrer pointing at the app's own sign-in page
    When the attribution capture runs
    Then no referrer is held

  @integration
  Scenario: A browser that refuses storage still captures and signs up with the first touch
    Given the browser refuses session and local storage
    When the attribution capture runs and the onboarding form reads attribution
    Then nothing is thrown and the landing's first touch is read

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
