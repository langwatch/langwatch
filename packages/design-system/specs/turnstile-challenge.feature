@design-system
Feature: Turnstile challenge
  The Cloudflare Turnstile widget as one component: a page hands it the site key and takes back
  the token. Feature code never loads Cloudflare's script or touches its API itself.

  @integration
  Scenario: The Turnstile challenge renders Cloudflare's widget and hands back its token
    Given Cloudflare's script is on the page
    When the challenge renders with a site key
    Then one widget renders with that site key
    And the token it issues reaches the page
    And the widget is removed when the challenge leaves the page

  @integration
  Scenario: The Turnstile challenge loads Cloudflare's script once
    Given Cloudflare's script is not on the page yet
    When two challenges render
    Then the page asks for Cloudflare's script once
