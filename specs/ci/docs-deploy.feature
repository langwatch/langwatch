Feature: Deploy the docs to their bucket from main
  As the person responsible for langwatch.ai/docs
  I want main to publish the static docs build itself
  So that the docs need no image, no second repository and no hand step to ship

  # .github/workflows/docs-site.yml `deploy`; the bucket, distribution, redirect
  # store and role are langwatch-saas infrastructure/docs-site.tf.

  @unit
  Scenario: Only main deploys, and only after the docs checks pass
    Given the docs-site workflow
    Then the deploy job needs the verify, build, links and check jobs
    And it runs only when build, links and check passed and verify passed or was skipped
    And a skipped, failed or cancelled build, links or check stops it
    And a failed or cancelled verify, or a cancelled run, stops it
    And it runs only for a push or a dispatch on main
    And it is skipped while the docs bucket variable is unset
    And it is skipped when the push changed nothing the site shows
    And one deploy runs at a time

  @unit
  Scenario: The docs site builds, audits and deploys only when what it shows changed
    Given the docs-site workflow's change detector
    Then the build, the browser checks, the audit and the deploy wait for its docs-site filter
    And that filter lists the docs, the docs app, every workspace package the site build reads and the deploy tooling
    And it leaves out packages the site build never reads
    And a push to main is diffed against the commit the site was last published from rather than run in full

  @unit
  Scenario: A pull request runs the docs browser checks only when it changes the site's code
    Given a pull request that changes only docs pages
    When the docs-site workflow runs
    Then the unit tests run, and the site is built once, under /docs
    And its links and its search and agent data are checked
    And the typecheck, the lint, the build at the root and the browser checks are skipped
    But a pull request that changes the docs app or a package it builds from runs them all
    And every run on main runs them all, so no deploy passes on a skipped check

  @unit
  Scenario: Lighthouse runs on main and never on a pull request
    Given the docs-site workflow
    Then its audit job runs on main or by hand only, on mobile, and never in the merge queue
    And the deploy does not wait for it
    And the weekly run audits every page on mobile and desktop

  @unit
  Scenario: A docs merge whose run was cancelled or failed is published by the next run
    Given a docs merge whose run a newer merge cancelled while it waited, or whose build, checks or deploy failed
    When the next push to main reaches the change detector
    Then it is diffed against the head commit of the newest run whose deploy succeeded
    And so the docs changes of the cancelled or failed runs build and deploy with it
    And when the newest deploy that ran failed or was cancelled, the push runs in full
    And when no deploy can be found, the runs cannot be read or the commit cannot be fetched, the push runs in full
    And a push that changes nothing the site shows since that commit still skips the heavy jobs
    And a re-run of the newest run, after its own deploy or the one before it failed, runs in full
    And a re-run of a run older than the newest deploy that ran leaves the newer site alone
    And the verify job checks each push whose own diff it covers, and also every push that builds the site
    And so a push that touches no docs still verifies and deploys the docs changes waiting since that commit

  @unit
  Scenario: A deploy caches each file by its name and keeps hashed files
    Given the /docs build the build job uploaded
    Then content-hashed files upload first, as immutable, and are never deleted
    And other static files upload next with an hour's cache
    And Markdown exports upload as text/markdown, revalidated
    And pages and indexes upload last, revalidated
    And only files the build no longer has are deleted, never a hashed one

  @unit
  Scenario: The deploy writes the build's redirects into the edge's redirect store
    Given the build's redirects.json
    When the deploy publishes it
    Then each exact source is one key, and the pattern sources are one list in file order
    And only new or changed keys are written, then keys the build dropped are deleted
    And every update names the store version it read, at most 50 keys at a time
    And a redirect the store cannot hold fails the deploy

  @unit
  Scenario: A deploy tells IndexNow which pages it changed
    Given the sitemap the site served before the deploy and the build's sitemap
    When the deploy has uploaded the build and refreshed the distribution
    Then the pages the build adds or dates anew are submitted to IndexNow with the build's key and its location
    And a first deploy, with no live sitemap, submits every page
    And no changed page sends nothing
    And a refused submission warns without failing the deploy
