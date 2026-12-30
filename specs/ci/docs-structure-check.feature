Feature: Docs structure check
  As a developer changing the documentation site
  I want CI to fail when a page becomes unreachable, a redirect dead-ends, or the docs name a release we no longer ship
  So that the published site cannot quietly drift away from the repository

  # Why this exists rather than leaning on the Mintlify CLI.
  #
  # `mint validate` builds the site and `mint broken-links` follows links, but a
  # page that no longer appears in any navigation group still builds, and
  # Mintlify still serves it at its URL. An unreferenced page is therefore not a
  # dead file — it is a live page nobody is maintaining, and nothing upstream
  # reports one. Three internal engineering notes were published that way.
  #
  # `mint broken-links --check-redirects` checks that a redirect destination
  # resolves, which leaves the case where the destination is itself another
  # redirect's source. Mintlify does not follow two hops, so the reader stops on
  # the intermediate path.
  Background:
    Given docscheck reads docs.json, the pages on disk, and the chart's appVersion
    And Mintlify serves every page file whether or not the navigation references it

  @unit
  Scenario: Site implementation files are excluded from content scanning
    Given apps/docs holds compiler sources and internal design notes outside the public docs directory
    And public content includes docs/sub/site/page.mdx
    When docscheck loads the documentation content
    Then files under apps/docs are not counted as pages or release references
    And public MDX under docs/ remains included

  @unit
  Scenario: A page missing from the navigation is reported
    Given a page file exists on disk
    And no navigation group references it
    When docscheck runs
    Then it reports the page as published and unmaintained
    And the remedy offers moving an internal note under dev/docs/ instead

  @unit
  Scenario: A navigation entry with no page behind it is reported
    Given a navigation entry names a page
    And no .mdx or .md file exists for it
    When docscheck runs
    Then it reports the entry as missing its file

  @unit
  Scenario: One page reachable from two navigation groups is reported once
    Given the same page appears in two navigation groups
    When docscheck runs
    Then it reports the page once, with the number of times it appears

  @unit
  Scenario: A navigation entry written with a leading slash is reported
    Given a navigation entry starts with a slash
    And every other entry omits it
    When docscheck runs
    Then it reports the entry as inconsistent
    And it still resolves the entry to its file, so no missing-page finding is raised

  @unit
  Scenario: A redirect that lands on another redirect is reported
    Given a redirect destination is itself the source of another redirect
    When docscheck runs
    Then it reports the redirect as a chain
    And the remedy says to point it at the page the chain ends on

  @unit
  Scenario: A redirect that lands on nothing is reported
    Given a redirect destination is neither a page nor another redirect's source
    When docscheck runs
    Then it reports the redirect as a dead end

  @unit
  Scenario: An off-site redirect destination is left alone
    Given a redirect destination is an external URL
    When docscheck runs
    Then it raises no finding, because keeping that URL working is somebody else's job

  # Mintlify's documented way to move a whole section carries the wildcard
  # through to the destination, so the destination is a pattern rather than a
  # page. Resolving it against the page list would fail a correct redirect.
  @unit
  Scenario: A redirect that carries its wildcard through to the destination is left alone
    Given a redirect sends /old-section/:path* to /self-hosting/:path*
    When docscheck runs
    Then it raises no finding, because the destination is a pattern, not a page

  @unit
  Scenario: A protocol-relative redirect destination counts as off-site
    Given a redirect destination begins with a double slash
    When docscheck runs
    Then it raises no finding, because the destination leaves the docs site

  @unit
  Scenario: An internal page whose slug begins with http is still checked
    Given a redirect destination is an internal path starting with the letters http
    When docscheck runs
    Then it is still resolved against the pages, so a dead end is reported

  @unit
  Scenario: A release version the chart no longer ships is reported
    Given a page names a LangWatch image tag
    And the chart's appVersion is a different release
    When docscheck runs
    Then it reports the drift with the file and line
    And the remedy names the release the chart ships

  @unit
  Scenario: A version that is not a LangWatch release is left alone
    Given a page names a Kubernetes, Python, or Helm version
    When docscheck runs
    Then it raises no finding, because a check that fires on unrelated versions gets switched off

  # `--version`, `tag:` and `targetRevision:` say nothing about whose release
  # they pin, so they only count when a LangWatch chart or image is named within
  # a few lines. Otherwise the remedy would tell an author to change another
  # project's version to ours, and a rule that fires on unrelated versions is a
  # rule people switch off.
  @unit
  Scenario: A pinned release for another project's chart is left alone
    Given a page pins a version for a chart that is not LangWatch's
    And no LangWatch chart or image is named nearby
    When docscheck runs
    Then it raises no finding

  @unit
  Scenario: A placeholder tag cannot drift
    Given a rollback example names the release to roll back to as a placeholder
    When docscheck runs
    Then it raises no finding, because no concrete version is claimed

  # The collector reads a key only from `Authorization: Bearer <key>`, `Basic`
  # credentials or `X-Auth-Token`, and answers 401 to anything else, so an
  # example that sends the bare key exports nothing. The in-app onboarding
  # snippets are the same examples, so they are read too.
  @unit
  Scenario: An Authorization header that sends a bare key is reported
    Given a page, a docs snippet or an onboarding snippet sets Authorization to a LangWatch key without "Bearer",
      by assignment or by a call such as .addHeader("Authorization", key)
    When docscheck runs
    Then it reports the line
    And the remedy is to write "Bearer" before the key

  @unit
  Scenario: An Authorization header with a scheme, or a word that is no key, is left alone
    Given a page sets Authorization to "Bearer" or "Basic" credentials, or names the word authorization in prose or code
    When docscheck runs
    Then it raises no finding
