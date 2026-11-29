Feature: The required review check reflects a real review
  As a repository maintainer
  I want the "review" check main's ruleset requires to pass only on an approval of the head commit
  So that no pull request merges without the review it was meant to get

  # main's ruleset requires a check named "review" from GitHub Actions (integration
  # 15368). The Laze review bot (laze-agents[bot]) reviews a pull request once every
  # other check on its head passed and posts APPROVE or REQUEST_CHANGES.
  #
  # Two workflows turn that verdict into the check:
  # - review-gate.yml ("review gate") starts on each submitted review and only
  #   succeeds. Its job is not named "review", so a comment review from CodeRabbit
  #   or a person never turns the required check red, and it holds no token.
  #   Its name stays "review gate", the name GitHub registered the file under,
  #   so review-check.yml's workflow_run filter matches it.
  # - review-check.yml starts on workflow_run when "review gate" completes.
  #   workflow_run always runs the file from main, so a pull request cannot change
  #   the verdict by editing it. It posts the "review" check run on the head itself
  #   with GITHUB_TOKEN, which makes it a GitHub Actions check.
  #
  # Nothing runs on a push: a new head has no "review" check, so it waits as
  # expected. A red check on push would stop the bot, which wakes only once every
  # check on the head passed. A dismissal starts nothing either: a stale approval
  # dismissed on push belongs to the old head.
  #
  # main has no merge queue rule, so no workflow posts "review" for merge_group.
  # A "review" job skipped on pull_request would count as passing, so none exists.
  #
  # Open decision: if the bot never reviews a head (an infrastructure error), the
  # check stays pending until someone asks the bot to review that commit.

  @unit
  Scenario: Only review-check.yml posts the required review check, from main
    Given review-gate.yml starts on a submitted review and only succeeds
    And review-check.yml runs from main on each completed review-gate.yml run
    When a review is submitted on a pull request
    Then review-check.yml posts the "review" check on the pull request's head commit, or posts nothing
    And no workflow has a job checked as "review", so a new head waits for its review instead of passing or failing

  @unit
  Scenario: A review check that a push or a pull request's own workflow could post is reported
    When pr.yml, review-gate.yml or any other workflow has a job checked as "review"
    And review-gate.yml starts on anything but a submitted review, or holds a token
    And review-check.yml starts on anything but workflow_run
    Then the review-gate guard fails

  @unit
  Scenario: A missing or unchained review workflow is reported
    When review-gate.yml or review-check.yml is missing, review-check.yml does not chain on "review gate"
    And review-check.yml's script does not read the run's head commit and the Laze bot
    Then the review-gate guard fails, because nothing would post the required check from a real review

  @unit
  Scenario: A review workflow that checks out code, uses an action, reads a secret or holds more access is reported
    Given both workflows run for reviews on pull requests from forks
    When one checks out code, uses any action, reads a secret or puts an expression in a run script
    And review-check.yml holds more than checks: write, contents: read and pull-requests: read
    Then the review-gate guard fails

  @unit
  Scenario: The review check passes only on the Laze bot's approval of the head commit
    Given a pull request someone other than the Laze bot opened
    When the Laze bot's latest verdict approves the head commit
    Then review-check.yml posts "review" as passed on the head, also for a pull request from a fork
    And when that verdict requests changes on the head, it posts "review" as failed
    And a person's approval does not stand in for the bot's

  @unit
  Scenario: A comment or a verdict on an older commit never turns the review check red
    When the head has no review, only comments, a dismissed approval, or a request for changes on an older commit
    Then review-check.yml posts nothing and the check stays pending on the head

  @unit
  Scenario: A review of a commit that is no longer the head posts nothing
    Given a review on a commit the pull request has since moved on from
    When review-check.yml runs for it
    Then it posts nothing and succeeds

  @unit
  Scenario: On a pull request the Laze bot opened, the review check passes only on a writer's approval of the head commit
    Given a pull request the Laze bot opened, which GitHub does not let it approve
    When the latest verdict from a person with admin, maintain or write permission on the repository approves the head
    Then review-check.yml posts "review" as passed, and as failed when that verdict requests changes
    And the bot's own approval, an approval from someone with read or triage access, or one of an older commit posts nothing

  @unit
  Scenario: Dependabot and release-please pull requests get the bot's review like any other
    Given the bot's checks_green watch fires for every pull request, the dependency and release ones included
    When the Laze bot approves the head of a Dependabot or release-please pull request
    Then review-check.yml posts "review" as passed, with no path of their own
