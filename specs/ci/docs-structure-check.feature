Feature: Docs structure check
  As a developer changing the documentation site
  I want CI to fail when a page becomes unreachable, a redirect dead-ends, or the docs name a release we no longer ship
  So that the published site cannot quietly drift away from the repository

  # The docs site's link check (docs-site.yml) fails on a link that reaches no page
  # and on a redirect chain (apps/docs/specs/links.feature), and its build fails on
  # an OpenAPI document that does not parse. Two faults still build: a page in no
  # navigation group is served at its URL, and a $ref that names nothing shows an
  # empty schema. This check reports both from the sources alone, with no build.
  Background:
    Given docscheck reads docs.json, the pages on disk, and the chart's appVersion
    And the site serves every page file whether or not the navigation references it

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

  @unit
  Scenario: An OpenAPI reference that names nothing is reported
    Given an OpenAPI document under docs/api-reference holds a $ref to a schema it does not define, or to another file
    When docscheck runs
    Then it reports each such reference once, with the document that holds it

  @unit
  Scenario: An OpenAPI reference that resolves is left alone
    Given a $ref names a schema, a path written with ~1 for its slashes, or the schema it stands in
    When docscheck runs
    Then it raises no finding
    And a $ref under an x- extension is not read, because the site drops those

  @unit
  Scenario: Every reference of the published OpenAPI documents resolves
    When docscheck runs on this repository
    Then no OpenAPI reference is reported
