Feature: Docs links in the product open a real docs page
  As someone who clicks a docs link in the app, an email, the CLI or an API answer
  I want it to open the page that explains the thing beside it
  So that a help link never lands me on "page not found"

  # Issue #11512. Five links in the product had answered 404 for months, on the
  # old docs address and the new one, and nothing in CI looked at them. docscheck
  # now reads every docs link written in product source (apps, modules,
  # enterprise, packages, sdks, mcp, services, plugins and feature-map.json,
  # READMEs and notebooks included; tests, stories, changelogs and the docs
  # site's own code left out) and resolves it against the pages, headings
  # (imported snippets included), titled steps, published files and redirects
  # in docs/, the way the site answers them. A listed folder that is missing
  # stops the check rather than dropping its links unseen.
  # Nothing is requested over the network.
  Background:
    Given docscheck reads the docs pages, docs.json and the product source

  @unit
  Scenario: A link to a page that does not exist is reported
    Given product source links to langwatch.ai/docs/features/scenarios
    And no page and no redirect answers that path
    When docscheck runs
    Then it reports the link with its file and line as dead

  @unit
  Scenario: A link to a heading the page does not have is reported
    Given product source links to a page that exists, with a #heading
    And no heading on that page has that anchor
    When docscheck runs
    Then it reports the link with its file and line as a dead heading

  @unit
  Scenario: A link that a redirect answers is accepted
    Given product source links to a path that is a redirect's source, exactly or through a :name or :path* pattern
    And the redirect lands on a page
    When docscheck runs
    Then it raises no finding for that link

  @unit
  Scenario: The forms a docs link is written in are all read
    Given a full address on langwatch.ai/docs or docs.langwatch.ai
    Or a docs path given to docsPath, docHref, docsUrl or a docs object's internal, or kept in a Go DocsPath map, a *_DOCS object or a *_DOCS_PATH constant
    Or a path or #heading joined to a constant holding a docs address, defined in the file or once in the product
    When docscheck reads the source
    Then each one is held against the pages, Markdown exports and site files included
    And a link with a template value in its path is left alone, because its path is not known

  @unit
  Scenario: Test files and the docs site's own code are not read
    Given a docs address in a test, a story, a changelog or under apps/docs
    When docscheck reads the source
    Then it is not held against the pages

  @integration
  Scenario: Every docs link in the product resolves today
    Given the repository as it is
    When docscheck runs
    Then it reports no dead docs link and no dead heading
