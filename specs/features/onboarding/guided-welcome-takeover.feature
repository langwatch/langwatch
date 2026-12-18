Feature: Guided welcome flow and takeover screens
  As a person who just signed up in the guided onboarding variant
  I want Langy to take over the screen after the first two questions
  So that I pick what to set up and connect a provider before landing in the product

  # The screens after "tailor your experience" are Langy speaking: a typed
  # greeting, a multi-pick value question and a provider connect step. The
  # organization and the project exist before the takeover starts, and every
  # answer is written to the organization so a reload continues where it was.
  #
  # Tests live beside their subject under
  # modules/onboarding/browser/src/features/guided-onboarding/{model,ui/takeover}/__tests__/.

  Background:
    Given I signed up and the "experiment_onboarding_langy_guided" flag resolves enabled for me

  # ============================================================================
  # The screens and their order
  # ============================================================================

  @unit
  Scenario: The guided flow shows the organization, tailor, hello, value and provider screens in that order
    When the welcome flow is configured for the guided variant
    Then the screens are organization, tailor, hello, value and provider
    And the intent, desires and role screens are not among them

  @unit
  Scenario: A self-hosted install gets the same guided screens
    When the welcome flow is configured for the guided variant on a self-hosted install
    Then the screens are organization, tailor, hello, value and provider

  @unit
  Scenario: The classic flow is untouched when the flag is off
    When the welcome flow is configured for the classic variant
    Then the screens are exactly the ones the classic wizard had

  @integration
  Scenario: The classic variant creates the organization at the end of the wizard
    Given the flag resolves disabled for me
    When I leave the tailor step
    Then no organization is created yet
    And the wizard continues to its next screen

  # ============================================================================
  # Organization and tailor steps
  # ============================================================================

  @integration
  Scenario: The tailor step starts with nothing selected and expands for a company
    Given I created my organization
    When the tailor step opens
    Then none of Company, Clients and Myself is selected
    When I pick Company
    Then I am asked for my phone number, my company size and how I plan to deploy LangWatch

  @integration
  Scenario: A company cannot leave the tailor step before its size and deploy plan are picked
    Given I am on the tailor step
    When I pick Company
    Then Next stays disabled
    When I pick my company size
    Then Next stays disabled
    When I pick how I plan to deploy LangWatch
    Then Next is enabled

  @integration
  Scenario: Leaving the tailor step creates the organization and the project with the variant recorded
    Given I am on the tailor step
    When I answer it and click Next
    Then the organization and its project are created with the guided variant
    And Langy takes over the screen with the hello greeting

  @integration
  Scenario: A failed organization creation keeps the user on the tailor step
    Given I am on the tailor step
    When the organization cannot be created
    Then I see the named error
    And I stay on the tailor step with my answers intact

  # ============================================================================
  # Hello
  # ============================================================================

  @integration
  Scenario: Langy greets the user letter by letter and offers Next when the greeting lands
    Given the takeover opens on the hello screen
    Then the greeting types out "Hello Rogerio, I'm Langy 👋" and then "I'll be your guide today."
    And Next is not offered while the greeting is still typing
    When the greeting has landed
    Then Next fades in shortly after

  @integration
  Scenario: A user without a name is greeted without a placeholder
    Given my account has no name, or only spaces, or only my email address
    When the hello screen opens
    Then the greeting types out "Hello, I'm Langy 👋"
    And it does not call me "there" or by my email address

  # ============================================================================
  # Value
  # ============================================================================

  @integration
  Scenario: The value question names the organization
    Given I said I use LangWatch for my company "ACME"
    When the value screen opens
    Then Langy asks "So tell me, Rogerio, what are the most valuable things we can set up for ACME today?"

  @integration
  Scenario: The value question leaves the name out when the account has none
    Given my account has no name
    When the value screen opens
    Then Langy asks "So tell me, what are the most valuable things we can set up for ACME today?"

  @integration
  Scenario: The value question says "you" when the user is on their own
    Given I said I use LangWatch for myself
    When the value screen opens
    Then Langy asks what to set up for "you"

  @integration
  Scenario: The four paths are offered with their titles and descriptions
    When the value screen opens
    Then I see "Evals & LLM Ops", "Coding Agent Tracking", "Gateway" and "Governance"
    And each card carries its one-line description

  @integration
  Scenario: Picking cards numbers them in pick order
    When I pick Gateway and then Evals & LLM Ops
    Then the Gateway card shows 1 and the Evals & LLM Ops card shows 2

  @unit
  Scenario: The pick order reads as white on a filled brand orange square
    When a card is picked
    Then its number sits in white on a filled brand orange square
    And every brand colour the takeover screens name exists in the theme

  @integration
  Scenario: Unpicking a card renumbers the ones picked after it
    Given I picked Gateway, Evals & LLM Ops and Governance
    When I unpick Gateway
    Then Evals & LLM Ops shows 1 and Governance shows 2

  @integration
  Scenario: Next appears with the first pick
    When the value screen opens
    Then Next is not offered
    When I pick a card
    Then Next is offered
    When I unpick it again
    Then Next is not offered

  @integration
  Scenario: The value screen says what to do while nothing is picked
    When the value screen opens
    Then a hint reads "Pick at least one to continue."
    When I pick a card
    Then the hint is gone and Next is offered

  @integration
  Scenario: Leaving the value screen records the picks in order
    Given I picked Gateway and then Evals & LLM Ops
    When I click Next
    Then the organization records the paths gateway then llmops
    And the provider screen opens

  @integration
  Scenario: A failed record keeps the user on the value screen
    Given I picked a card
    When the picks cannot be recorded
    Then I see the named error
    And I stay on the value screen with my picks intact

  # ============================================================================
  # Provider
  # ============================================================================

  @integration
  Scenario: Langy says "that up" for one pick and "those up" for several
    Given I picked one path
    When the provider screen opens
    Then Langy says "Awesome! I'll help you set that up."
    Given I picked two paths
    When the provider screen opens
    Then Langy says "Awesome! I'll help you set those up."

  @integration
  Scenario: The provider marks are one row with Codex first and preselected
    When the provider screen opens
    Then the marks read Codex, OpenAI, Anthropic, Gemini, Azure, Bedrock, DeepSeek, Groq and Custom in that order
    And Codex is selected
    And the connect panel offers "Sign in with ChatGPT"

  @integration
  Scenario: An API key provider asks for the key and offers the default chat models
    When I select OpenAI
    Then the connect panel has an API key field
    And the default chat model pills show the recommended model first, marked "recommended"
    And Connect is disabled until a key is typed

  @integration
  Scenario: The picked chat model pill is the model the connection uses
    When I select OpenAI
    Then the default chat model pills show the recommended model first, marked "recommended"
    When I pick another pill and connect with a key
    Then the connection saves the model I picked and Langy runs on it
    And the pills can no longer be changed once connected

  @unit
  Scenario: The recommended model is the newest main-tier model in the catalog
    Given the committed model catalog
    When the chat models are listed for OpenAI, Anthropic, Gemini or DeepSeek
    Then the first pill is the provider's recommendation, the newest main-tier model the catalog carries
    And it is the model the provider's latest alias resolves to where one exists
    And no pill is a typed id: every pill is a bare name the catalog carries for that provider
    # The catalog is synced weekly; a typed default went stale next to it.

  @integration
  Scenario: Bedrock and Custom take credentials and a typed model name
    When I select Bedrock
    Then the connect panel asks for the credentials and a chat model
    And the hint reads "Type it exactly as deployed: Bedrock has no model list we can read for you."
    When I select Custom
    Then the hint names Custom
    When I type a model and connect
    Then the connection saves the typed model as the provider's model and Langy runs on it

  # Azure OpenAI hosts OpenAI's models, so its card borrows OpenAI's pills.
  # No deployment mapping is written: the deployment name is the model id.
  @integration
  Scenario: Azure offers OpenAI's chat models and an optional deployment name
    When I select Azure
    Then the connect panel asks for the endpoint and the key
    And the default chat model pills show OpenAI's recommended model first, picked
    And a "Deployment name" field is empty
    And the hint reads "Pick the model you deployed. If your deployment has a different name, type it instead."

  @integration
  Scenario: Azure connects with the picked model as the deployment
    Given I selected Azure and typed an endpoint and a key
    When I pick a model pill and connect
    Then the key is checked against a deployment of that name
    And the connection saves that model as the provider's model and Langy runs on it

  @integration
  Scenario: Connecting a stored Azure row keeps its own models
    Given an Azure row is already stored with models of its own
    And the recommended model pill is picked
    When I pick another model pill and connect
    Then the saved models are the stored ones plus that pick
    And the recommended model is not saved

  @integration
  Scenario: A stored Azure deployment mapping names the deployment checked
    Given an Azure row is already stored with a deployment mapping for the picked model
    When I type a new key and connect
    Then the key is checked against the mapped deployment, the one the model runs on

  @integration
  Scenario: A typed Azure deployment name wins over the picked model
    Given I selected Azure and typed an endpoint and a key
    When I type a deployment name
    Then no model pill is picked
    And connecting checks and saves the typed deployment name as the model

  @integration
  Scenario: A missing Azure deployment is named and checked again once corrected
    Given I selected Azure and typed a deployment name the resource does not have
    When I click Connect
    Then I read that there is no deployment by that name
    And the message sits under the deployment name, not under the endpoint it says works
    And nothing is saved
    When I correct the deployment name and click Connect
    Then the key is checked again against the corrected deployment

  @integration
  Scenario: Connecting with a key checks it and then reports Connected
    Given I selected OpenAI and typed a key
    When I click Connect
    Then the button reads "Checking the key…" while the key is checked
    And it reads "Connected" once the provider is saved

  @integration
  Scenario: A rejected key shows the named error on the field
    Given I selected OpenAI and typed a key the provider refuses
    When I click Connect
    Then the field shows the refusal in the words the error registry chose
    And nothing is saved

  @integration
  Scenario: A refused key stays in the field for the user to fix
    Given I selected OpenAI and typed a key the provider refuses
    When the provider list refreshes after the check
    Then the key I typed is still in the field

  @integration
  Scenario: A key already set on the server is used unless the user pastes their own
    Given the server carries a key for OpenAI in its environment
    When I select OpenAI
    Then the panel says the server already has a key for OpenAI
    And Connect uses that key when I paste none

  @integration
  Scenario: The pending Codex sign-in shows the code with a copy button and a Cancel on the status row
    Given I started the Codex sign-in
    When OpenAI gives me a one-time code to approve
    Then "Waiting for ChatGPT…" reads as a status, not as a button
    And Cancel sits on that same row and stops the sign-in
    And I see "Enter this code on OpenAI's device page to approve the sign-in:"
    And the code, a copy button and "Open openai.com" share one row
    And copying the code puts it on my clipboard and confirms with a check

  @integration
  Scenario: A Codex sign-in that times out says so and lets the user try again
    Given I started the Codex sign-in
    When the sign-in is not approved in time
    Then I see "The sign-in timed out before it was approved."
    And I can start the sign-in again

  @integration
  Scenario: A connected provider is saved at the organization and becomes Langy's model
    Given I selected OpenAI, typed a valid key and kept the recommended model
    When I click Connect
    Then the provider is saved for the whole organization
    And the picked model is the Default model and Langy's model for the organization
    And the organization records the provider and the model

  @integration
  Scenario: Connecting a provider lands the user on the first pick
    Given I picked Gateway first
    When the provider connects
    Then I land on the Gateway home

  @integration
  Scenario: Each path lands on its own page
    Then Evals & LLM Ops lands on the project's traces
    And Gateway lands on the gateway home
    And Governance lands on governance
    And Coding Agent Tracking lands on the personal usage page

  # ============================================================================
  # Skip
  # ============================================================================

  @integration
  Scenario: Skip Guided Tour asks the user to confirm
    When I click "Skip Guided Tour"
    Then I see "Are you sure sure?" and "It's much easier to get Langy to setup everything for you."
    And the choices are "Skip anyway" and "Keep the guide"

  @integration
  Scenario: Keep the guide closes the dialog
    Given the skip dialog is open
    When I click "Keep the guide"
    Then the dialog closes and the provider screen stays

  @integration
  Scenario: Skip anyway records the skip and lands the user on the first pick
    Given the skip dialog is open
    When I click "Skip anyway"
    Then the organization records that the provider was skipped
    And I land on the first pick's page

  # Skip anyway skips the provider step only. The tour is app UI and needs no
  # model, so the landing still shows the product; Langy asks for a model after
  # it, inline in the panel (specs/langy/langy-inline-model-setup.feature).
  @integration
  Scenario: Skip anyway leaves the tour to run
    When the provider skip is recorded
    Then the organization records the provider skip and nothing else
    And the tour is not recorded as skipped, so the landing still runs it
    And only the provider skipped event reaches the onboarding event hook

  # ============================================================================
  # Self-hosted
  # ============================================================================

  @integration
  Scenario: The takeover offers Codex wherever the panel's model setup does
    # One availability rule for both pickers, the provider registry's own
    # per-surface rule, so a self-hosted install never hides Codex from the
    # takeover while the panel's inline model setup offers it.
    Given the install is self-hosted
    When the provider screen opens
    Then the marks start with Codex, selected
    And every mark is a provider the panel's inline model setup also offers

  # ============================================================================
  # Resume and continuation
  # ============================================================================

  @integration
  Scenario: A reload after the organization exists resumes at the hello screen
    Given my organization was created in the guided variant and has no paths recorded
    When I open the welcome page again
    Then the hello screen opens instead of the organization form

  @integration
  Scenario: A reload after the picks resumes at the provider screen
    Given my organization has the paths recorded and no provider yet
    When I open the welcome page again
    Then the provider screen opens

  @integration
  Scenario: An organization that already has a provider skips only the provider step
    Given my organization has the paths recorded and a provider recorded
    And the tour has not completed or been skipped
    When I open the welcome page again
    Then the provider screen is not shown
    And I am sent to the page of the path being guided, where the tour continues

  @integration
  Scenario: A reload after the guide ended leaves the welcome page
    Given my organization has the provider step skipped, or a provider recorded and the tour completed or skipped
    When I open the welcome page again
    Then I am sent into the product

  @integration
  Scenario: A classic organization is never shown the takeover
    Given my organization was created in the classic variant
    When I open the welcome page again
    Then I am sent into the product

  @integration
  Scenario: A pending continuation wins over the landing
    Given I arrived with a return_to continuation
    When the provider step finishes
    Then I am sent to the continuation instead of the first pick's page

  # ============================================================================
  # Analytics
  # ============================================================================

  @integration
  Scenario: The takeover reports its steps without ever carrying a key
    When I go through hello, value and provider
    Then the viewed, selected, clicked, connected and skip events carry the screen, the paths and the provider
    And no event carries the API key

  # ============================================================================
  # LangWatch Models (cloud only, behind release_onboarding_models_card and release_ui_models_enabled)
  # ============================================================================

  @integration
  Scenario: LangWatch Models is a fifth card when both flags are on
    Given LangWatch Models is offered to my organization
    When the value screen opens
    Then a fifth card titled "LangWatch Models" comes last, tagged "New", across the full width
    And its description is "LangWatch's own judge, eval and PII models"

  @integration
  Scenario: With either flag off, or while the flags load, the value and provider screens are as before
    Given LangWatch Models is not offered
    When the value screen and the provider screen open
    Then the four cards and the providers are shown, with no LangWatch card or mark

  @unit
  Scenario: Both flags are needed, and they are read for the new organization
    Given the card flag and the Models area flag
    When either is off, still loading or failed, or no organization is known
    Then LangWatch Models is not offered
    And the Models area is available whenever its own flag is on

  @unit
  Scenario: A self-hosted install never sees LangWatch Models
    Given a self-hosted install with both flags on
    When the offer is read
    Then it is not offered, the Models area is not available and no flag is asked

  @integration
  Scenario: A flag that answers after the question is typed does not change the cards
    Given the value question has finished typing
    When the flags answer afterwards
    Then the cards stay as they were

  @integration
  Scenario: Models takes its place in the pick order
    When I pick LangWatch Models first, in the middle, last and alone
    Then its badge shows 1, 2, 3 and 1 and the other cards renumber around it
    And the paths are recorded in that order

  @integration
  Scenario: The value cards stack in one column on a narrow screen
    When the value screen opens on a phone-width screen
    Then the cards sit one above the other, each as wide as the screen allows
    And from the medium breakpoint up they sit two to a row

  @integration
  Scenario: A Models-only pick sees LangWatch alone on the provider step
    Given LangWatch Models is offered to my organization
    And Models is the only thing I picked
    When the provider screen opens
    Then the line says LangWatch's own models need no key, so there is nothing to connect
    And only the LangWatch panel is shown, with its free amount when there is one
    And there is no row of provider marks, no key form, no word about a chat model and no "Skip Guided Tour" link
    And the button reads "Continue" and records the provider step as skipped
    And when LangWatch is not offered the provider step is as before

  @integration
  Scenario: While LangWatch is saving, nothing else on the screen can be changed
    Given I chose the LangWatch mark
    When I press "Continue without a chat model" and the save is still running
    Then the provider marks and the button are disabled and the button shows it is busy

  @integration
  Scenario: The free amount keeps its line while it loads
    Given I chose the LangWatch mark
    When the free amount is still being read
    Then the line's place is held, so the button does not move when the amount arrives

  @integration
  Scenario: LangWatch is the first mark and the selected one
    Given LangWatch Models is offered to my organization together with other picks
    When the provider screen opens
    Then the LangWatch mark comes first and is the pressed one
    And its panel is shown, not a provider form
    And the line says LangWatch's models need no key and that Langy still needs a provider to keep talking
    And Codex and the other providers stay one click away

  @integration
  Scenario: The LangWatch panel says Langy still needs a chat model
    When I choose the LangWatch mark
    Then I read "Langy still needs a chat model."
    And no credential form is shown

  @integration
  Scenario: The free amount is shown only when the organization has one
    When the allowance is whole or partly used
    Then the line reads "Free for Instant, Evals and Judge: 0.999 of 1.00 USD left", worded as the Models page words it
    And when it is spent, null or unreadable there is no line

  @integration
  Scenario: Continuing with LangWatch records the provider as skipped and nothing else
    Given I chose the LangWatch mark
    When I press "Continue without a chat model"
    Then the skip is recorded on my organization
    And no provider is recorded and no model role is assigned
    And I land on the first pick's page

  @integration
  Scenario: A failed save of the LangWatch choice keeps the person on the provider screen
    Given I chose the LangWatch mark
    When the skip cannot be recorded
    Then I see the named error "Couldn't continue without a chat model"
    And I stay on the provider screen

  @unit
  Scenario: Models lands on the Models Overview, or on the traces when the area is not available
    When the first pick is Models
    Then I land on "/gateway/models" if the area is available, else on the project's traces

  @integration
  Scenario: Every landing opens in the organization just set up
    Given I am an administrator of an older organization and create a second one
    When the guide ends on any landing, also after a reload
    Then the landing selects the new organization first, so the Models page shows its money and not the older one's
    And a pending continuation is followed as it was asked for
    And with only one organization the landing asks for nothing
    And when the new organization cannot be found the Models page is not opened in the older one: the person lands on the home page instead

  @integration
  Scenario: A resumed landing on models waits for the flag, and no other path waits
    Given an organization resumed with its provider connected
    When its landing path is models the redirect waits for the Models area flag, for at most three seconds, then lands on the traces
    Then every other landing path redirects at once

  # ============================================================================
  # End to end, in a real browser (apps/ui/e2e/langy/guided-onboarding.e2e.test.ts)
  # ============================================================================

  @e2e
  Scenario: A fresh sign-up goes through the guided screens and lands with the panel open
    Given the guided variant is on for my browser
    When I sign up with a new account
    Then I create my organization and answer the tailor step
    And Langy greets me letter by letter and I press Next
    And I pick Evals & LLM Ops first and Gateway second, numbered in that order
    And I connect OpenAI with a working key and see Connected
    And I land on my project's traces page with the Langy panel already open

  @e2e
  Scenario: Skipping the guided tour on the provider screen lands on the personal home with the panel asking for a model
    Given the guided variant is on for my browser
    And I signed up, created my organization and picked Coding Agent Tracking
    When I choose "Skip Guided Tour" on the provider screen
    Then I am asked "Are you sure sure?"
    When I confirm with "Skip anyway"
    Then I land on my personal home with the Langy panel open
    And below the tour card Langy asks for the model the provider step would have connected
    And no offer is shown there, because the coding path is the one being guided
    And the skip is recorded on my organization, with the tour not skipped

  @e2e
  Scenario: With the flag off the classic wizard is unchanged
    Given the guided variant is off for my browser
    When I sign up with a new account and create my organization
    Then the classic "What do you want to do?" step follows
    And no Langy takeover screen is shown
