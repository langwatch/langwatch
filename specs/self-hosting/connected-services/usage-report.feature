Feature: The usage report a self-hosted install sends
  Every install reports what it is and what it does, once a day. The fields are
  declared in one dictionary, so the report, the docs page and the screen that
  shows a customer their own payload all come from the same list and cannot
  disagree.

  Every field carries a category. The optional category is switchable as a
  whole, and hostname on its own, because it names the customer's own network.
  Trace content, prompts, dataset contents, evaluation inputs and outputs,
  project names, user names, email addresses, IP addresses and keys are never
  collected, and the docs page says so.

  As a customer running LangWatch on my own infrastructure
  I want to see exactly what my install reports, and switch off the parts I would rather keep
  So that I can answer my own security review without taking anybody's word for it

  Background:
    Given a self-hosted install with usage reporting left on

  # ============================================================================
  # The dictionary is the one list
  # ============================================================================

  @unit
  Scenario: Every field the report carries declares a category and a reason
    When the dictionary is read
    Then each field names one of the four categories
    And each field carries the sentence that explains why it is collected
    And each field names where its value is read from
    And no field is declared twice

  @unit
  Scenario: The receiver names every field the dictionary declares
    When the dictionary is compared with the receiver
    Then every declared field is one the receiver accepts
    And a field the dictionary does not declare never reaches the report

  @unit
  Scenario: The docs page lists every field the dictionary declares
    When the docs page is rendered from the dictionary
    Then every field appears with its window and the reason it is collected
    And the page names the schema version it describes
    And the list of what is never collected is on it

  @unit
  Scenario: The docs page fails the build when it is stale
    Given a field was added to the dictionary and the page was not regenerated
    When the committed page is compared with the dictionary
    Then the build fails and names the command that regenerates the page

  @unit
  Scenario: The docs page states what is never collected
    When the list of what is never collected is read
    Then it names trace content, prompts, dataset contents and evaluation inputs and outputs
    And it names project names, user names, email addresses and IP addresses
    And it names keys of every kind

  # ============================================================================
  # What a customer can switch off
  # ============================================================================

  @unit
  Scenario: Switching the optional category off removes it from the report
    Given a customer who switched the optional category off
    When the report is taken
    Then it still says which release runs and how many projects the install carries
    But it carries no usage counts, no onboarding dates and no email domains

  @unit
  Scenario: Hostname has a switch of its own
    Given a customer who switched hostname off and nothing else
    When the report is taken
    Then the hostname is absent
    And the rest of the optional category is still there

  @unit
  Scenario: An install told to reach LangWatch for nothing sends no report either
    Given a deployment that sets LANGWATCH_CONNECT_DISABLED
    When the install boots
    Then no scheduler for the daily report is started
    And nothing is posted to LangWatch for any reason

  # ============================================================================
  # Identity
  # ============================================================================

  @unit
  Scenario: Company identity travels as aggregated domains, never an address
    Given two people on acme.test and one on other.test
    When the report is taken
    Then it carries acme.test with a count of two and other.test with a count of one
    And it carries no email address

  @unit
  Scenario: The report names the install and not its organizations
    When the report is taken
    Then it carries the identity minted into this install's own database
    And no organization id appears anywhere in it

  # ============================================================================
  # The license key the install trusts
  # ============================================================================

  @unit
  Scenario: The report says whether licenses verify against the embedded key or an override
    Given a development build that sets LANGWATCH_LICENSE_PUBLIC_KEY
    When the report is taken
    Then it carries license_key_source "override"
    But an install that sets no public key reports license_key_source "embedded"

  @unit
  Scenario: The report fingerprints the verifying key and never carries it
    When the report is taken
    Then it carries the first 16 hex characters of the SHA-256 of the verifying public key
    And the key itself appears nowhere in it

  @unit
  Scenario: The report names the active license and whether it verified
    Given an install whose license was signed by a key other than the verifying one
    When the report is taken
    Then it carries that license's id
    And it reports the license as not verified
    But an install holding no license reports neither

  # ============================================================================
  # Windows
  # ============================================================================

  @unit
  Scenario: Counts are reported lifetime and over two windows
    When the report is taken
    Then each windowed figure appears three times: lifetime, over seven days and over twenty-eight days
    And an install that ingested heavily two years ago and nothing since reads differently from one ingesting today

  @unit
  Scenario: The ClickHouse figures are asked one owner and one window at a time
    Given every ClickHouse owner already asks once per project
    When the report is taken
    Then only one owner is asked at a time, for one window at a time
    And an install with many projects never overflows the ClickHouse query queue

  # ============================================================================
  # A count that fails
  # ============================================================================

  @unit
  Scenario: A failed count leaves only its own figures out of the report
    Given one owner whose count fails or takes too long
    When the report is taken
    Then it is still taken with every other figure
    And that owner's figures are absent rather than zero or null
    And the log names the count and the kind of error, never its text

  @unit
  Scenario: A failed member list leaves only the member figures out of an organization's report
    Given an organization whose members cannot be listed
    When that organization's own figures are taken
    Then its active users and its email domains are absent
    And every other figure of the organization is there

  @unit
  Scenario: A failed lifetime count keeps the windows that were counted
    Given an owner whose lifetime count takes too long and whose windows answer
    When the report is taken
    Then it carries that owner's seven day and twenty-eight day figures
    And its lifetime figure and its first day are absent

  @unit
  Scenario: The report names each count it went without, once
    Given two owners whose counts fail for every stretch of time
    When the report is taken
    Then both counts are named once beside the report
    And a report that lacks nothing names none

  @unit
  Scenario: A report sent without some counts is kept with their names
    Given a report whose trace and gateway counts failed
    When it is sent
    Then the install keeps the day it was sent
    And it keeps the names of both counts for the checkup

  @unit
  Scenario: A ClickHouse that does not answer is not asked again for the same report
    Given a ClickHouse that stops answering at the second owner
    When the report is taken
    Then the ClickHouse counts still to come are not asked
    And they are named as counts the report went without
    And the figures counted before, and those held elsewhere, are there

  @unit
  Scenario: A count over its time limit does not stop the ClickHouse counts after it
    Given a ClickHouse that answers, and one count that runs over its time limit
    When the report is taken
    Then every other ClickHouse count is still asked

  @unit
  Scenario: A slow lifetime trace count leaves the rest of the report whole
    Given a ClickHouse that answers, and a lifetime trace count over its time limit
    When the report is taken
    Then the seven day and twenty-eight day trace figures are there
    And every other ClickHouse count is still asked
    And traces are the only count the report names as missing

  @unit
  Scenario: Every ClickHouse count of the report ends on its own time limit
    Given the counts of traces, scenarios, instant evals, coding agents, the gateway and online evaluations
    When each is asked of ClickHouse
    Then every statement has a time limit shorter than the client waits for an answer
    And a count over that limit is not tried again

  @integration
  Scenario: A slow count fails on its time limit, not as a ClickHouse that does not answer
    Given a statement whose time limit is shorter than the client's wait
    When ClickHouse is still working on it at that limit
    Then it fails once with ClickHouse's own time limit error
    And the same statement without a limit is refused as a ClickHouse that does not answer

  # ============================================================================
  # What they do, by family
  # ============================================================================

  @integration
  Scenario: Spans are counted from what the install stores, lifetime and over two windows
    Given spans stored three, twenty and forty days ago, and another install's spans
    When spans are counted
    Then the lifetime figure counts every span of this install
    And the seven day figure counts only the span from three days ago
    And the twenty-eight day figure leaves out the span from forty days ago
    And no span of the other install is counted

  @integration
  Scenario: Gateway requests and spend come from the spend ledger
    Given a gateway request admitted at one price and settled at another
    And a request from forty days ago
    When gateway requests and spend are read
    Then the settled request counts once, at its settled cost in USD
    And the lifetime figures cover both requests while the windows cover the recent one
    And the first gateway request is dated from the oldest row

  @integration
  Scenario: Instant Eval runs and judgments are counted
    Given an Instant Eval run three days ago with two judgments, one twenty days ago, and one forty days ago
    When runs and judgments are counted
    Then each is counted lifetime and over both windows
    And the first run is dated from the oldest row

  @unit
  Scenario: Instant Evals judged results are counted only where results are kept
    Given judged results in an organization that keeps its Instant Evals results and in one that does not
    When the report is taken
    Then judged results are counted lifetime and over both windows for the first organization only
    And an install where no organization keeps them leaves the figures out

  @integration
  Scenario: Langy turns and the people sending them are counted
    Given one person with a conversation active this week and one long idle
    And another person whose conversation opened twenty days ago
    When the stored counts are taken
    Then turns are counted by the day the fold stamped them
    And people are counted once each, by the last activity of their conversations
    And the first Langy turn is dated from the oldest turn

  @integration
  Scenario: Coding agent sessions are counted once each
    Given a coding agent session folded twice and a session from forty days ago
    When sessions are counted
    Then the re-folded session counts once
    And the windows leave out the old session

  @integration
  Scenario: Pull requests are counted by the day they were opened
    Given pull requests opened three, twenty and forty days ago, all noticed by the install today
    When the stored counts are taken
    Then the windows are cut on the day each pull request was opened
    And another organization's pull requests are not counted

  @integration
  Scenario: The ladder gains the first gateway request, Instant Eval run and coding agent session
    When the ladder is read for an install that reached a rung
    Then the rung carries the day of the oldest row
    And a rung the install never reached is null rather than the start of time

  @unimplemented @unit
  Scenario: The onboarding ladder records the day each rung was first reached
    When the report is taken
    Then each rung carries the day it was first reached
    And a rung this install never reached is reported as null rather than left out
