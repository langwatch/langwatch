Feature: A trigger can add a label to the traces it matches

  An "Add a label" trigger (action ADD_LABEL) writes a platform label on each matched trace
  through TraceApi.setTraceLabels, with the trigger as the label's source. The write is
  idempotent, so it holds no TriggerSent claim and no daily ceiling. On an evaluations query the
  label comes off again when a later result of the same evaluation on that trace passes, unless
  the trigger turns that off. Design: the online evaluations makeover, phase 4, delivery 4.12.

  Rule: A match writes the label

    @unit
    Scenario: A matched trace gets the trigger's label with the trigger as its source
      Given an ADD_LABEL trigger with the label "needs-review"
      When settlement dispatches a matched trace
      Then setTraceLabels adds "needs-review" to the trace with the trigger id as source
      And no TriggerSent claim is read or written and no daily ceiling slot is used

    @unit
    Scenario: A label action with no label is skipped
      Given an ADD_LABEL trigger whose parameters hold no label
      When settlement dispatches a matched trace
      Then no label is written

  Rule: A later pass takes the label off

    @unit
    Scenario: A passing result of the same evaluation removes the label from a labelled trace
      Given an ADD_LABEL trigger on "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0"
      And the trace holds the trigger's label
      When a passing result of monitor_1 lands on the trace
      Then setTraceLabels removes the label for the trigger as source

    @unit
    Scenario: A score over the line takes off a label added under it
      Given an ADD_LABEL trigger on "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Score < 3"
      And the results of monitor_1 carry a score and no pass or fail
      When a result of monitor_1 with score 4 lands on a labelled trace
      Then the label comes off
      And a result with score 2, or with no score, leaves it

    @unit
    Scenario: Only a score that is not under the line counts as a pass
      Given an ADD_LABEL trigger on "Score > 8", and one on "Score <= 3 AND Label = 'unsafe'"
      And their evaluation answers with a score and no pass or fail
      When a later result scores 2, or 3 with another label
      Then neither label comes off, as a high score line says nothing of a pass and 3 is still under its line
      But a score of 4 takes the second label off

    @unit
    Scenario: A passing result on an unlabelled trace writes nothing
      Given an ADD_LABEL trigger on evaluations of monitor_1
      And the trace holds no label from the trigger
      When a passing result of monitor_1 lands on the trace
      Then no label is written

    @unit
    Scenario: A trigger with removal turned off keeps the label
      Given an ADD_LABEL trigger on evaluations of monitor_1 with removeOnPass false
      When a passing result of monitor_1 lands on a labelled trace
      Then the label stays

    @unit
    Scenario: A passing result of another evaluation leaves the label alone
      Given an ADD_LABEL trigger on evaluations of monitor_1
      When a passing result of monitor_2 lands on a labelled trace
      Then the label stays

    @unit
    Scenario: A late add from an earlier failure does not undo a later pass
      Given an ADD_LABEL trigger on evaluations of monitor_1 that matched a failing result
      And a later result of monitor_1 on the trace passed before the add was written
      When the delayed or retried add is dispatched
      Then no label is added
      And the trigger's label is taken off, in case an earlier try of the add wrote it

    @unit
    Scenario: A trigger on passing results keeps the label it adds
      Given an ADD_LABEL trigger on "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 1"
      When a passing result of monitor_1 lands on the trace
      Then the pass does not take the label off, since the trigger's own conditions match it
      And the settled add still writes the label

    @unit
    Scenario: A pass that lands while the label is written takes it off again
      Given an ADD_LABEL trigger on evaluations of monitor_1 that matched a failing result
      And a passing result of monitor_1 lands after the add checked the results but before it wrote
      When the add has written the label
      Then it reads the results again and takes the label off

    @unit
    Scenario: A pass of another evaluator of the same type leaves the label alone
      Given an ADD_LABEL trigger on "SELECT TraceId FROM evaluations WHERE EvaluatorType = 'langevals/llm_boolean' AND Passed = 0"
      When a passing result of another evaluator of that type lands on a labelled trace
      Then the label stays

    @unit
    Scenario: A label removed on a pass needs a query naming one evaluation
      Given an ADD_LABEL automation on evaluations with no EvaluatorId and no linked monitor
      When it is saved with removeOnPass left on
      Then it is refused with code automation_label_query_required and reason no_evaluator
      And the same automation with removeOnPass false is accepted

    @unit
    Scenario: A label removed on a pass needs every condition on the result itself
      Given an ADD_LABEL automation on "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND position(Reason, 'unsafe') > 0"
      When it is saved with removeOnPass left on
      Then it is refused with code automation_label_query_required and reason unchecked_condition
      And the same automation with removeOnPass false is accepted

  Rule: The write path knows the action

    @unit
    Scenario: The label parameters are read and refused like any other action's
      Given a label action with an empty label
      When its parameters are read
      Then they are refused

    @integration
    Scenario: The REST door creates an ADD_LABEL trigger on a rows query
      Given a project with the online evaluations editor on
      When an ADD_LABEL automation is created with a rows query and the label "needs-review"
      Then it is created and reads back with action ADD_LABEL and the label

    @integration
    Scenario: The REST door refuses a label on a value query
      Given a project with the online evaluations editor on
      When an ADD_LABEL automation is created with a value query
      Then it is refused with code trigger_value_alert_action_unsupported

  Rule: A label automation matches by a query

    Taking the label off on a pass reads the evaluation from the query's plan. An old filters
    condition carries no plan, so a label automation without a query is refused at save rather
    than adding labels it could never take off.

    @unit
    Scenario: A label automation without a query is refused at save
      Given the drawer saves an ADD_LABEL automation on old filters, or clears the query of one
      Then it is refused with code automation_label_query_required

    @integration
    Scenario: The REST door refuses a label automation without a query
      Given a project with the online evaluations editor on
      When an ADD_LABEL automation is created with filters only, or a PATCH clears its query
      Then it is refused with code automation_label_query_required

    @integration
    Scenario: The automation drawer does not offer Add a label
      Given the automation drawer's delivery picker
      Then Add a label is not among the actions, since the drawer cannot save one

    @integration
    Scenario: The REST door refuses a label removed on a pass whose query names no evaluation
      Given a project with the online evaluations editor on
      When an ADD_LABEL automation is created, or a PATCH sets its query, to evaluations with no EvaluatorId
      Then it is refused with code automation_label_query_required and reason no_evaluator
      And the same create with removeOnPass false is accepted
