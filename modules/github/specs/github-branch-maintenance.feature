Feature: GitHub branch linkage maintenance

  Pull-request linkage has two halves that were one service. Demand arrives
  with a project — a session is looking at a branch now — and the fleet-wide
  sweep arrives with nothing but a database, re-asking GitHub about branches
  that mapped to nothing and dropping bookkeeping nobody reads any more. While
  they were one service the sweep dragged an organization service and a project
  service behind it, so only a process that had composed the whole application
  could run it.

  @unit
  Scenario: The branch sweep runs without an organization or a project service
    Given a process holding only a database and GitHub App credentials
    When the sweep re-checks a branch that is due
    Then it resolves the installation covering the repository
    And it stores the pull requests GitHub answers with

  @unit
  Scenario: The branch sweep records what it found against the branch
    Given a branch that previously mapped to nothing
    When the sweep finds a pull request for it
    Then the branch is no longer marked as not found
    And no further re-check is scheduled for it

  @unit
  Scenario: The sweep asks GitHub nothing for a suspended organization
    Given a due branch of an organization whose only member is suspended
    When the sweep re-checks the branches that are due
    Then no request is made to GitHub
    And the branch's next re-check is pushed out, so it does not hold up other organizations' branches

  @unit
  Scenario: The sweep waits when an organization's standing cannot be read
    Given a due branch of an organization whose standing cannot be read
    When the sweep re-checks the branches that are due
    Then the pass fails so the outbox retries it, and no request is made to GitHub
    And the branch stays due

  @unit
  Scenario: The sweep reads a bounded page of branches demanded recently
    Given branch bookkeeping spanning every organization
    When the sweep asks which branches are due
    Then it asks only for branches that mapped to nothing, are due now, and were demanded inside the activity window
    And it takes a bounded page of them, oldest due first

  @unit
  Scenario: Branch bookkeeping is dropped past the activity horizon
    Given branch bookkeeping older than the activity horizon
    When the retention prune runs
    Then the bookkeeping is deleted
    And the pull requests themselves are kept

  @unit
  Scenario: A sweep without App credentials asks GitHub nothing
    Given a process with no GitHub App credentials
    When the sweep re-checks a branch that is due
    Then no request is made to GitHub
    And no branch bookkeeping is written

  @unit
  Scenario: The retention prune runs without App credentials
    Given a process with no GitHub App credentials
    When the retention prune runs
    Then the bookkeeping past the horizon is still deleted

  @unit
  Scenario: A demanded mapping that finds a pull request records project activity
    Given a project asks about a branch on a mappable host
    When the mapping finds a pull request
    Then the project is recorded as having seen coding-agent activity

  @unit
  Scenario: A demanded mapping that finds nothing leaves project activity alone
    Given a project asks about a branch on a mappable host
    When the mapping finds no pull request
    Then the project's activity is untouched

  @unit
  Scenario: A demanded branch is pulled into the active sweep window
    Given a project asks about a branch the sweep had backed off from
    When the request is handled
    Then the branch's next re-check is brought forward before it is mapped

  @unit
  Scenario: A failed project-activity write does not fail the mapping
    Given the project activity write fails
    When a demanded mapping finds a pull request
    Then the request completes and the failure is logged

  @unit
  Scenario: An unmappable repository host is never resolved to an organization
    Given a project asks about a branch on a host this instance cannot map
    When the request is handled
    Then no project lookup and no mapping happen

  @unit
  Scenario: The worker composes the branch sweep from the feature package
    Given the maintenance pipeline built from the sweep and the process store
    When its prune intent runs
    Then it prunes stale branch bookkeeping
    And it reaps the outbox rows of the branch recheck process from that process store

  # Gap: nothing in modules/github/process/src reports absent GitHub App credentials by name yet.
  @unit @unimplemented
  Scenario: A worker without GitHub App credentials names the missing capability
    Given a worker graph composed without GitHub App credentials
    When the graph is composed
    Then the absence is reported by name
    And the sweep is still mounted, because its retention half needs no credentials

  @unit
  Scenario: Demand declines a repository host this instance cannot answer for
    Given branch demand composed for this instance's own GitHub host
    When a caller asks about a repository on another host
    Then it is refused before any organization is resolved
