Feature: LangWatch Models is a product of its own
  As someone who calls LangWatch's own judge, eval and PII models
  I want a Models product in the switcher with its own sidebar
  So that I find the models, their usage and the keys to call them in one place

  The product sits right after Gateway and lives under /gateway/models, so no
  project slug can collide with it. It is released by `release_ui_models_enabled`
  and needs `gatewayUsage:view`. With the flag off nothing of it shows and its
  pages answer 404.

  Rule: The product is released by one flag

    @integration
    Scenario: Models is listed right after Gateway when it is on
      Given the Models flag is on and I may view gateway usage
      When the switcher lists the products I can open
      Then Models comes right after Gateway
      And its pitch reads "LangWatch's own judge, eval and PII models"

    @integration
    Scenario: Models is absent from the switcher, sidebar and command bar when it is off
      Given the Models flag is off
      When I look for Models in the switcher and in Quick Search
      Then I find no Models product and no Models page

    @integration
    Scenario: The Models pages answer 404 when the flag is off
      Given the Models flag is off
      When I open an address under /gateway/models
      Then the page is closed as a switched-off product

    @integration
    Scenario: Models is hidden without the gateway usage permission
      Given the Models flag is on and I may not view gateway usage
      When the switcher lists the products I can open
      Then Models is not among them

    @integration
    Scenario: Quick Search finds the Models pages but not its outside link
      Given Models is reachable
      When Quick Search lists the Models pages
      Then it lists Overview, Playground, Usage and API keys
      And it does not list Docs

  Rule: Models owns its own addresses

    @unit
    Scenario: /gateway/models is Models and /gateway/usage stays Gateway
      Given the addresses /gateway/models, /gateway/models/usage and /gateway/usage
      When each is mapped to a product
      Then the first two are Models and the last is Gateway

    @integration
    Scenario: Switching to an organization without the flag does not land on Models
      Given I am on a Models page
      And the organization I switch to does not have Models
      When the switch resolves where to land
      Then I do not land on Models

  Rule: The sidebar lists five entries on LangWatch cloud

    @integration
    Scenario: The sidebar shows exactly Overview, Playground, Usage, API keys and Docs
      Given I am on a Models page
      When the sidebar renders
      Then it lists Overview, Playground, Usage, API keys and Docs, in that order
      And it lists no Credits

    @integration
    Scenario: Playground, Usage and API keys are left out where the models API cannot be called
      Given the install is self-hosted
      When the sidebar renders
      Then it lists Overview and Docs, and no Playground, no Usage and no API keys
      And on LangWatch cloud it lists Playground, Usage and API keys too

    @integration
    Scenario: Docs opens outside the app
      Given I am on a Models page
      When I look at the Docs entry
      Then it opens in a new tab
