Feature: Sign in with Claude
  As somebody with a Claude account
  I want to sign in to LangWatch, or link my account, with Claude
  So that I need no other password to get in

  Claude is a social sign-in method beside Google, GitHub, GitLab and
  Microsoft (dev/docs/adr/268-sign-in-with-claude-is-a-social-method.md). It
  is Anthropic's login-only OpenID Connect: the ID token is the only identity
  source, `email_verified` is true or absent, and `access_denied` means the
  sign-in did not complete, whatever the reason. The claimed-domain guards of
  specs/identity/native-social-at-a-claimed-domain.feature run for Claude too.

  Rule: Claude mounts only where an operator registered it

    @unit
    Scenario: Claude mounts through genericOAuth when its id and secret are both set
      Given CLAUDE_CLIENT_ID and CLAUDE_CLIENT_SECRET are set outside email mode
      When enterprise SSO shapes the providers Better Auth mounts
      Then Claude mounts as a genericOAuth provider from Anthropic's discovery document
      And it uses PKCE, client_secret_post and a verified ID token
      And it calls back on /api/auth/callback/claude
      And without the secret Claude mounts nothing

    @unit
    Scenario: Email mode mounts Claude no more than any other social provider
      Given the deployment is in email mode with Claude's credentials set
      When enterprise SSO shapes the providers Better Auth mounts
      Then nothing mounts

    @unit
    Scenario: The rail and the Connect list offer Claude after Microsoft
      Given Google, Microsoft and Claude are registered
      When the sign-in rail and the settings Connect list are built
      Then both offer Claude last, under the id "claude"

    @unit
    Scenario: Claude's development base swaps only its discovery document
      Given CLAUDE_SIGN_IN_BASE points at the identity-provider simulator
      When the genericOAuth configs are mounted
      Then Claude's discovery document is read from that base
      And every other provider is unchanged
      And with no base set, Anthropic's own discovery document is read
      And a production deployment ignores the base and reads Anthropic's own

    @integration
    Scenario: The Helm chart hands Claude's id and secret to the app container
      Given the chart is rendered with Claude's client id and client secret
      Then the application container receives CLAUDE_CLIENT_ID and CLAUDE_CLIENT_SECRET
      And it receives nothing belonging to any other provider
      And either credential can be read from a referenced secret instead

  Rule: Only an address Claude vouched for signs anybody in

    @integration
    Scenario: A new person signs in with Claude from a verified ID token alone
      Given Claude vouches for a new person's address
      When they sign in with Claude
      Then the account is made from the ES256 ID token, with no userinfo call
      And the client secret travels in the token request body, never as Basic

    @integration
    Scenario: A Claude ID token that fails verification signs nobody in
      Given a Claude ID token with a wrong signature or a wrong nonce
      When the callback is handled
      Then no account and no session is written

    @integration
    Scenario: A Claude callback naming another issuer goes no further
      Given a Claude callback whose iss names another issuer
      When the callback is handled
      Then it is refused with issuer_mismatch and nothing is written

    @unit
    Scenario: A Claude callback without an issuer goes no further
      Given a Claude callback, a success or a refusal, that carries no iss
      When it arrives
      Then it is refused before the code is exchanged

    @integration
    Scenario: An address Claude did not vouch for is never trusted
      Given Claude leaves email_verified out, or names an address that is not plain ASCII
      When the person signs in with Claude
      Then the address counts as unverified
      And it is never linked to the account that holds that address

    @integration
    Scenario: A verified Claude address joins the account that holds it
      Given an account holds a verified address
      And Claude vouches for the same address
      When its owner signs in with Claude
      Then Claude is linked to that account and no second account is made

    @unit
    Scenario: A sign-up from an address Claude did not vouch for is refused
      Given Claude left a new person's address unverified
      When the account would be created
      Then it is refused with claude_address_unverified
      And the error screen says Claude didn't confirm the address and points at another way in
      And linking Claude from settings with that address is refused too

    @integration
    Scenario: A Claude ID token handed to better-auth directly is refused
      Given a request posts a Claude ID token to the social sign-in or link route
      When it arrives
      Then it is refused before any account is read or written

  Rule: Claude is offered only once its release flag is on

    LangWatch Cloud's Claude OAuth app waits for Anthropic's approval, and until then
    everybody but its test users lands on Anthropic's "Can't sign in" page. The SYSTEM
    flag release_sign_in_with_claude holds Claude back without unmounting it, so an
    operator turns it on from Ops > Feature Flags with no deploy.

    @unit
    Scenario: LangWatch Cloud keeps Sign in with Claude off until an operator turns it on
      Given the release flag release_sign_in_with_claude has no rule
      When LangWatch Cloud resolves it for the whole deployment
      Then it is off
      And a self-hosted install resolves it on, its operator having registered their own Claude app

    @unit
    Scenario: With the flag off, neither the sign-in nor the sign-up rail offers Claude
      Given Google and Claude are mounted and the release flag is off
      When the deployment's sign-in methods are resolved for the rail
      Then Google is offered and Claude is not
      And once the flag is on, Claude is offered after Google again
      And a deployment that names Claude as its own provider leaves Claude off its rail and keeps its other providers and its password setting
      And that deployment shows its sign-in page rather than sending everyone on to Claude

    @integration
    Scenario: With the flag off, a Claude sign-in or link started directly is refused
      Given Claude is mounted and the release flag is off
      When a request starts a Claude sign-in at /sign-in/social or a Claude link at /link-social
      Then it is refused with CLAUDE_SIGN_IN_UNAVAILABLE before anything is sent to Claude
      And a person refused is told Claude is not available here, not to try again
      And once the flag is on, the same start is sent on to Claude
      And the generic OAuth spellings /sign-in/oauth2 and /oauth2/link send nothing to Claude either

    @integration
    Scenario: With the flag off, Settings does not offer Claude in the Connect menu
      Given the deployment mounted Google, GitHub and Claude and the release flag is off
      When the reader opens the "Connect" menu in settings
      Then Google and GitHub are listed and Claude is not
      And a Claude account the reader already linked still shows in the list
      And the menu takes what is held back from the server, as the rail and the start routes do
      And while the server cannot say what is held back, the menu offers nothing to connect

  Rule: Claude's refusals say what Anthropic allows, and its buttons match the other providers'

    @unit
    Scenario: Claude's access_denied says the sign-in didn't complete
      Given Claude answers access_denied
      When the person lands on the error screen
      Then it says the Claude sign-in didn't complete
      And it never says they declined or that their company refused

    @integration
    Scenario: A signed-in reader whose Claude link did not finish goes back to Settings
      Given a signed-in person whose Claude link from settings did not finish
      When they land on the error screen
      Then it offers no way on until their session has answered
      And then it sends them back to Settings, not to the sign-in page

    @integration
    Scenario: Claude's rail button is drawn like Google's and GitHub's
      Given the method set offers Google, GitHub and Claude
      When the rail renders
      Then Claude's button is the same button as Google's and GitHub's: the same light border, the mark pinned left at the same size, the label centred
      And it reads "Continue with Claude" beside Claude's mark in Claude's colour
      And pressing it starts the Claude sign-in
      And the screen that sends one person on to Claude uses the same button as for any other provider

    @integration
    Scenario: Settings offers Claude in the Connect menu with Claude's mark
      Given the deployment offers Claude and the reader has not linked it
      When the reader opens the "Connect" menu in settings
      Then Claude is listed with Claude's mark in Claude's colour
      And picking it links Claude through the account-linking route

  Rule: Turning Claude off or rolling it back locks nobody out

    @unit
    Scenario: A Claude-only account gets back in by email once Claude is turned off
      Given an account that holds only Claude
      And the deployment no longer offers Claude but issues passwords
      When its address is submitted to the router
      Then the picker offers the instance's default methods, the password among them

    @unit
    Scenario: The previous release routes a Claude-holding account by its other methods
      Given an account that holds Claude and Google
      And a release that does not offer Claude
      When its address is submitted to the router
      Then it is sent to Google, never to Claude
