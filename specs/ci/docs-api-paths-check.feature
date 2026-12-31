Feature: Docs API paths check
  As a reader of the API reference
  I want the hand-written pages to name paths the API actually serves
  So that I can use the examples in my integration

  @unit
  Scenario: A path missing from OpenAPI is reported at its source
    Given the Traces overview names /api/v1/trace/{id}/share
    And OpenAPI lists /api/trace/{id}/share
    When docscheck checks the API paths
    Then it reports the wrong path, its file and line, and the OpenAPI document

  @unit
  Scenario: API references are read from Markdown and code examples
    Given a page names API paths in a table, prose, inline code, and a fenced block
    And some paths follow an HTTP origin or a variable, or have a query or fragment
    When docscheck reads the page
    Then it records each API path with its line number
    And ignores docs links and the bare /api prefix

  @unit
  Scenario: Parameters match by position and paths keep their segment counts
    Given OpenAPI publishes paths with parameter segments
    When docscheck reads examples with differently named placeholders or concrete values
    Then it accepts a placeholder or concrete value at a parameter position
    And rejects placeholders in literal positions and paths with a different segment count

  @unit
  Scenario: A family prefix must name published endpoints
    Given OpenAPI publishes a path under /api/v1/prompts/tags
    When a page uses a trailing asterisk to describe a family of paths
    Then docscheck accepts that family and reports unmatched or overly broad prefixes

  @unit
  Scenario: Only an OpenAPI frontmatter key marks a page as generated
    Given one page declares an openapi key in frontmatter
    And another mentions generated pages and openapi in its body
    When docscheck reads the pages
    Then it scans the hand-written page and skips the generated page

  @unit
  Scenario: Only the listed hidden paths and aliases are allowed
    Given a page names the hidden thread read and a listed unversioned alias
    And it names other paths absent from OpenAPI
    When docscheck checks the API paths
    Then it reports the unknown paths

  @unit
  Scenario: An alias requires its versioned endpoint
    Given a page names an allowlisted unversioned alias
    And its canonical endpoint has been removed from OpenAPI
    When docscheck checks the API paths
    Then it reports the alias and names the missing canonical endpoint

  @unit
  Scenario: Unused and published exceptions are reported
    Given one exception has no references and another is now published
    When docscheck checks the API paths
    Then it reports both exceptions as stale

  @integration
  Scenario: The default check reports handwritten API path drift in text and JSON
    Given a nested Markdown page under the API reference names a missing path
    When docscheck runs with its default checks
    Then it exits 1 and reports the page and line
    And JSON output includes the same API path finding

  @integration
  Scenario: The API path check can run by itself
    Given an API reference directory contains valid hand-written references and generated pages
    When docscheck runs with -api-paths
    Then it succeeds using only the API reference inputs

  @integration
  Scenario: An unreadable directory or unusable OpenAPI document fails the check
    Given the API reference directory cannot be opened or the OpenAPI document is missing, malformed, or has no paths
    When docscheck checks the API paths
    Then it exits 2 and reports the input error
