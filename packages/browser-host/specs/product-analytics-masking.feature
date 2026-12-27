# What product analytics and session recordings may carry out of the browser.
Feature: Product analytics never carry page content

  Pages show traces, prompts and messages. PostHog needs to know which control was used and
  which page was open, never what was written there. The masks are stated in the application,
  so a switch in the PostHog project cannot undo them.

  Background:
    Given a deployment with a PostHog key

  @integration
  Scenario: A click names its control without its words
    Given a button with an id, a test id, a data-attr, a label and a title
    When it is clicked
    Then the event carries the data-attr and the element type, and a code for the id and the test id
    And neither its text, label, title, alt text nor placeholder

  @integration
  Scenario: A name in an id leaves the browser as a code
    Given a control whose id and test id are built out of a name a member typed
    When it is clicked or recorded
    Then a short code stands for each, the same code every time
    And the name is sent nowhere

  @integration
  Scenario: A clicked link keeps its path and drops the search words
    Given a link whose address holds search words in its query and hash
    When it is clicked
    Then the event carries the path alone
    And a link that leaves the application is named by its site alone

  @integration
  Scenario: A page view drops the title and the search words of its address
    Given a page whose title and address hold a search
    When the page view is sent
    Then the event carries neither, on the event or on the person
    And the campaign parameters stay

  @unit
  Scenario: An address drops what is not a route
    When an address is masked
    Then its query, hash and written-out path segments are gone
    And its ids stay

  @integration
  Scenario: An error is sent without its message
    When the page throws an error that quotes a message
    Then the event carries the error's type and stack
    And not what it says

  @integration
  Scenario: A raw stack is sent without the message above it
    Given an error whose message quotes content, on one line or on several
    When a module reports it with the browser's raw stack
    Then the event carries the frames of the stack
    And not what the error says

  @integration
  Scenario: A recording keeps the design of the page and none of its words
    Given a page with a style element, and one marked as quoting content
    When the page is recorded
    Then the recording holds the first and not the second
    And no text, input value or attribute that holds words

  @integration
  Scenario: A switch in the PostHog project cannot send console lines or addresses
    Given a PostHog project that captures console lines and evaluates feature flags
    When the page writes a console line and a member is identified
    Then no console line is sent
    And no feature flag request, which would carry the first address

  @unit
  Scenario: A recording draws the page without its content
    When a session is recorded
    Then all text and inputs are masked, and media is left out
    And every attribute is hidden that is not known to hold no words
    And neither console output nor request bodies are recorded

  @unit
  Scenario: A click whose elements cannot be read is sent without them
    Given an attribute value that breaks the quoting of the elements
    When the click is masked
    Then the event carries no elements