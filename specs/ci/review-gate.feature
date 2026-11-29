Feature: The required review check reflects a real review
  As a repository maintainer
  I want the "review" check main's ruleset requires to pass only on an approval of the head commit
  So that no pull request merges without the review it was meant to get

  # main's ruleset requires a check named "review" from GitHub Actions. The Laze
  # review bot (laze-agents[bot]) reviews a pull request once every other check on
  # its head passed and posts APPROVE or REQUEST_CHANGES. .github/workflows/review-gate.yml
  # turns that verdict into the required check; ciguard's review-gate guard
  # (tools/ciguard/reviewgate.go) holds it to this spec.

  @unit
  Scenario: Only the review gate posts the required review check, on a review
    Given review-gate.yml has a job named "review"
    When a review is submitted or dismissed on a pull request
    Then that job runs and posts the "review" check on the pull request's head commit
    And no workflow a push starts posts a "review" check, so a new head waits for its review instead of passing or failing

  @unit
  Scenario: A review check that a push starts is reported
    When pr.yml or any other workflow has a job checked as "review", or review-gate.yml starts on anything but a submitted or dismissed review
    Then the review-gate guard fails, because a push would pass the check without a review or turn it red and stop the bot's wake

  @unit
  Scenario: A missing review gate or review job is reported
    When review-gate.yml is missing, has no job named "review", or does not compare against the pull request's head commit and the Laze bot
    Then the review-gate guard fails, because nothing would post the required check from a real review

  @unit
  Scenario: A review gate that checks out code, reads a secret or can write is reported
    Given the review gate runs for pull requests from forks
    When it checks out code, reads a secret, puts an expression in a run script or asks for more than read access to pull requests
    Then the review-gate guard fails

  @unit
  Scenario: The review check passes only on the Laze bot's approval of the head commit
    Given a pull request someone other than the Laze bot opened
    When the Laze bot's latest review, comments aside, approves the head commit
    Then the review check passes
    And it fails when there is no such review, when the approval is for an older commit, when the latest verdict asks for changes or was dismissed, and when only a person approved

  @unit
  Scenario: On a pull request the Laze bot opened, the review check passes only on a maintainer's approval of the head commit
    Given a pull request the Laze bot opened, which GitHub does not let it approve
    When the latest review, comments aside, from a person who is an owner, member or collaborator approves the head commit
    Then the review check passes
    And it fails on the bot's own approval, on an approval from another bot or a person without write access, on an approval of an older commit, and when a later review asks for changes
