Feature: A monitor whose evaluations mostly fail pauses itself
  Evaluation records that a monitor's error rate was exceeded as its own fact
  (modules/evaluation/specs/monitor-error-rate.feature). Monitor reacts from its own side:
  it disables the monitor, records why and when on the monitor row, and emails the
  organization's admins once. In a closed personal project their email leaves the error out, and the
  owner is emailed as well, with it (personal-project-readers.feature, PP11). Evaluation holds no
  write on the monitor table (ARCHITECTURE.md §9).

  @unit
  Scenario: A monitor is paused when its error rate is exceeded
    Given an enabled on-message monitor at revision R
    When evaluation reports that its error rate was exceeded at revision R
    Then the monitor is disabled
    And the monitor records when it was paused and a reason naming the failure rate and the most common error

  @unit
  Scenario: A report about an older revision of the monitor is ignored
    Given a monitor that was edited after revision R
    When evaluation reports that its error rate was exceeded at revision R
    Then the monitor stays enabled and records no reason

  @unit
  Scenario: The organization's admins are emailed once
    Given an enabled on-message monitor at revision R in a shared project whose organization has two active admins
    When the same error rate fact is delivered twice
    Then each admin is sent one email naming the monitor, the failure rate, the most common error and a link to the monitor
    And the second delivery sends no email

  @unit
  Scenario: The email about an evaluation with a query opens a page the project has
    Given a monitor with a query that paused itself
    When the admins are emailed
    Then the link opens its own page where release_online_evaluations_editor is on
    And it opens the monitor's drawer where it is off

  @unit
  Scenario: A failed email leaves the monitor paused
    Given an enabled on-message monitor at revision R whose admins cannot be emailed
    When evaluation reports that its error rate was exceeded at revision R
    Then the monitor is paused and the failure is logged, not retried

  @unit
  Scenario: Re-enabling a paused monitor clears the reason
    Given a monitor that paused itself
    When the user enables it again
    Then the monitor no longer records a pause reason or time

  @unit
  Scenario: Saving the settings of a paused monitor turns it back on
    Given a monitor that paused itself
    When the user saves its settings in the editor without naming whether it is on
    Then the monitor is enabled again
    And it no longer records a pause reason or time

  @unit
  Scenario: Saving the settings of a monitor turned off by hand keeps it off
    Given a monitor the user turned off
    When the user saves its settings in the editor
    Then the monitor stays disabled

  @unit
  Scenario: Saving a changed query from the evaluator page turns a paused monitor back on
    Given a monitor that paused itself
    When a member changes its query on the evaluator page and saves
    Then the monitor is enabled again with the new query
    And it no longer records a pause reason or time
    But a change that names no query leaves it paused

  @unit
  Scenario: Saving a changed query from the evaluator page keeps a monitor turned off by hand off
    Given a monitor the user turned off
    When a member changes its query on the evaluator page and saves
    Then the query is saved and the monitor stays disabled

  @unit
  Scenario: A partial update of a paused monitor keeps it paused
    Given a monitor that paused itself
    When an API client changes only its name
    Then the monitor stays disabled with its pause reason

  @integration
  Scenario: The pause reason is stored on the monitor row
    Given a monitor row in Postgres at revision R
    When the monitor pauses itself at revision R
    Then the row reads back disabled with its pause time and reason
    And a second pause at the same revision changes nothing

  @integration
  Scenario: The cause of a pause is stored beside its reason
    Given evaluation reports the most common error with its cause
    When the monitor pauses itself
    Then the monitor row stores that cause
    And enabling the monitor again clears it with the reason
    And a report from a release that names no cause stores none

  @unit
  Scenario: The pause notice is chosen by the stored cause, not by its text
    Given a monitor paused with the cause evaluator_free_evals_used_up
    Then the notice says the free evals are used up, whatever the reason's text says
    And a code error whose text mentions a free budget reads as "Paused automatically"
    And a monitor paused before the cause was stored reads its notice from the reason's text

  @integration
  Scenario: The REST API shows why a monitor paused itself
    Given a monitor that paused itself because its evaluations mostly failed
    And another whose query the privacy settings refuse
    When each is read through the REST API
    Then the response carries autoPausedAt, autoPausedReason and an autoPausedCause that tells the two apart

  @integration
  Scenario: The monitor list shows that a monitor paused itself
    Given a monitor that paused itself
    When the online evaluations list renders
    Then its row shows a "Paused automatically" badge whose tooltip carries the reason

  @integration
  Scenario: The online evaluation page says why it paused and offers to turn it back on
    Given a monitor that paused itself
    When its results page renders
    Then it shows that the evaluation paused itself, with the reason
    And a button turns the evaluation back on

  @integration
  Scenario: The monitor list says a monitor paused because its free evals are used up
    Given a monitor that paused itself because the organization's free Instant Evals are used up
    When the online evaluations list renders
    Then its row shows "Paused: free evals used up" instead of "Paused automatically"

  @integration
  Scenario: The online evaluation page offers to upgrade when the free evals are used up
    Given a monitor that paused itself because the organization's free Instant Evals are used up
    When its results page renders
    Then the notice reads "Paused: your free Instant Evals budget is used up" and says why
    And an "Upgrade plan" button opens Plan & billing, next to "Turn back on"

  # A paying organization is never told to upgrade (ADR-174 decisions 12 and 19, issue 10942).
  @unit
  Scenario: A paying organization's pause at the Instant Evals limit never offers an upgrade
    Given a monitor that paused itself because its paying organization reached the Instant Evals limit
    When the online evaluations list and its results page render
    Then the row names "Paused: Instant Evals limit reached", on its badge or on its "Paused" badge's tooltip
    And the notice reads "Paused: your organization reached its Instant Evals limit"
    And it says to pick another model or contact LangWatch, with no "Upgrade plan" button

  @unit
  Scenario: A pause reads the generic words while the organization's plan is unread
    Given a monitor that paused itself with the free evals words in its reason
    And its organization's plan is still loading, or could not be read
    When its results page renders
    Then the notice reads "This online evaluation paused itself", with no limit words and no "Upgrade plan" button
    And the stored error reads "Your organization used up its Instant Evals budget. Pick another model for this evaluator to keep judging.", on the notice, the list and the run errors
    And the plan is read again, so the right words follow once it answers

  @unit
  Scenario: A pause stored with the free words reads right for an organization that now pays
    Given a monitor that paused itself before this change, with the free evals words in its reason
    And its organization is on a paid plan
    When the online evaluations list and its results page render
    Then they show the paying organization's words, and the reason no longer says to upgrade
    And its runs' stored errors on the page read the paying organization's words too

  @unit
  Scenario: A free organization's pause keeps its upgrade words
    Given a monitor that paused itself because its free organization's free Instant Evals are used up
    When its results page renders
    Then the notice still reads "Paused: your free Instant Evals budget is used up"
    And the "Upgrade plan" button still opens Plan & billing

  Rule: An online evaluation whose query the privacy settings refuse is paused, and says since when

    Evaluation reports the refusal on the second tick in a row
    (modules/evaluation/specs/online-evaluation-microbatch.feature). Lifting the privacy rule does
    not turn the evaluation back on: a person does, by saving it or switching it on.

    @unit
    Scenario: A monitor whose query is refused is paused from when it stopped judging
      Given an enabled monitor whose query reads trace output
      When evaluation reports that the privacy settings refused its query
      Then the monitor is disabled, dated from when it stopped judging
      And its reason names trace output, with the cause monitor_query_refused
      And saving its settings turns it back on

    @unit
    Scenario Outline: The reason names everything the privacy settings hide
      Given a monitor whose query reads <hidden>
      When it is paused because the privacy settings refuse its query
      Then its reason names <hidden>

      Examples:
        | hidden                 |
        | trace input            |
        | trace output           |
        | trace input and output |

    @unit
    Scenario: A refusal of an older revision of the monitor is ignored
      Given a monitor saved after the refused revision
      When evaluation reports the refusal
      Then the monitor stays enabled and no email is sent

    @unit
    Scenario: The admins are emailed once about a refused query
      Given a monitor whose query the privacy settings refuse
      When the same report is delivered twice
      Then each admin is sent one email that names what is hidden, since when, and how to switch it back on

    @integration
    Scenario: The online evaluation page says the privacy settings stopped it, and since when
      Given a monitor paused because the privacy settings hide what its query reads
      When its results page renders
      Then the notice names what is hidden and from when traces were not judged
      And it says to change what the evaluation reads or the privacy rule, with a button to turn it back on

    @unit
    Scenario: The monitor list names the privacy settings as why a monitor is paused
      Given a monitor paused because the privacy settings hide what its query reads
      Then its badge names the privacy settings, with the reason in its tooltip

    @integration
    Scenario: Staff tell a refused query from a high error rate
      Given a monitor paused because the privacy settings hide what its query reads
      When staff read the evaluator errors of its organization
      Then its disabled reason is query_refused
