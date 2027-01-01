Feature: Docs API paths check
  As a reader of the documentation
  I want hand-written pages across docs/ to name paths the API actually serves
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
  Scenario: Multiword placeholders and interpolated segments preserve the full path
    Given an API path contains an angle-bracketed label with spaces or a template expression
    When docscheck reads the page
    Then it checks the entire path, including segments after the placeholder
    And a placeholder matches a parameter position only

  @unit
  Scenario: Only known third-party URL hosts are skipped
    Given a page shows vendor URLs and LangWatch URLs with an /api path
    When docscheck checks the paths
    Then it skips the known vendor hosts and checks LangWatch and self-hosted hosts
    And it checks paths on localhost, behind shell variables, and without a host
    And it reports a vendor host exception when no path references the host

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

  @unit
  Scenario: Explicit exceptions keep unknown siblings and aliases visible
    Given a page names a verified alias and an internal route family
    And it uses an ellipsis to refer to published descendants of a path
    When docscheck checks the page
    Then it accepts those mentions and reports unknown sibling paths and broad prefixes

  @unit
  Scenario: A file-scoped exception applies only to its exact mention
    Given the self-hosting security page names an operator-defined ingress block
    When another page repeats the path or the security page names an unknown child path
    Then docscheck reports those paths
    And it reports the exception as stale if the original mention is removed or becomes published

  @integration
  Scenario: The default check reports handwritten API path drift in text and JSON
    Given a nested Markdown page under the API reference names a missing path
    When docscheck runs with its default checks
    Then it exits 1 and reports the page and line
    And JSON output includes the same API path finding

  @integration
  Scenario: The API path check can run by itself
    Given the docs contain valid hand-written references and generated pages
    When docscheck runs with -api-paths
    Then it exits 0 with no findings without loading the other site inputs

  @integration
  Scenario: The focused check reports an unknown path outside the API reference
    Given a hand-written Governance page names the singular /api/v1/trace/* path family
    And OpenAPI publishes the plural /api/v1/traces family
    And a generated OpenAPI page sits beside it
    When docscheck runs with -api-paths
    Then it exits 1 and reports the hand-written page and line
    And it skips the generated page

  @integration
  Scenario: An unreadable directory or unusable OpenAPI document fails the check
    Given the docs directory cannot be opened or the OpenAPI document is missing, malformed, or has no paths
    When docscheck checks the API paths
    Then it exits 2 and reports the input error
