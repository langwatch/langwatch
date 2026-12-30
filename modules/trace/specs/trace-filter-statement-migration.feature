Feature: A trace filter becomes a statement's conditions, and two filters are compared as the matcher reads them
  Automation moves old trigger conditions onto LangWatchQL statements without customer action. Trace
  owns the filter language, so it compiles a filter into a trace statement's WHERE conditions, turns
  a legacy filters document into the filter language where the two read a trace the same way, and
  says whether two filters parse to the same canonical tree. ADR-258
  (dev/docs/adr/258-silent-migration-of-trigger-conditions.md).

  @unit
  Scenario: Each top-level conjunct of a filter becomes one statement condition
    Given the filter "cost:>0.5 AND traceName:checkout"
    When it is compiled into statement conditions
    Then the conditions are "TotalCost > 0.5" and "TraceName = 'checkout'"

  @unit
  Scenario: An evaluator group becomes one evaluations subquery
    Given the filter "evaluator:judge AND evaluatorVerdict:fail AND cost:>1"
    When it is compiled into statement conditions
    Then one condition reads the evaluations view for EvaluatorId 'judge' with Passed = 0
    And the other condition is "TotalCost > 1"

  @unit
  Scenario: A lone evaluator becomes a membership in its results
    Given the filter "evaluator:judge"
    When it is compiled into statement conditions
    Then the one condition is a membership in the evaluations of EvaluatorId 'judge'

  @unit
  Scenario: An excluded evaluator result is refused
    Given the filter "evaluator:judge AND NOT evaluatorVerdict:pass"
    When it is compiled into statement conditions
    Then it is refused on the field "evaluator"

  @unit
  Scenario: A field the trace view cannot answer is named as unsupported
    Given the filter "spanName:plan"
    When it is compiled into statement conditions
    Then it is unsupported on the field "spanName"

  @unit
  Scenario: A value with a quote is written as an escaped literal
    Given the filter "traceName:\"it's\""
    When it is compiled into statement conditions
    Then the condition is "TraceName = 'it\'s'"

  @unit
  Scenario: Filters that differ only in quoting, outer parentheses or order are the same tree
    Given the filters "traceName:checkout AND cost:>1" and "(cost:>1 AND traceName:\"checkout\")"
    When their trees are compared
    Then they are the same tree

  @unit
  Scenario: An evaluator group in parentheses beside other conditions is the same tree as the flat chain
    Given the filters "evaluator:judge AND evaluatorVerdict:fail AND cost:>1" and "(evaluator:\"judge\" AND evaluatorVerdict:fail) AND cost:>1"
    When their trees are compared
    Then they are the same tree

  @unit
  Scenario: Filters that differ in a value, an operator, a negation or AND against OR are different trees
    Given a filter and a copy changed in one of those ways
    When their trees are compared
    Then they are different trees

  @unit
  Scenario: A filter that does not parse is never the same tree
    Given the filters "traceName:(" and "traceName:("
    When their trees are compared
    Then they are different trees

  @unit
  Scenario: A legacy document of translated fields becomes one filter
    Given the legacy filters with two user ids and one topic
    When they are translated into the filter language
    Then the fields are ANDed and each field's values are ORed

  @unit
  Scenario: A legacy field with no equal filter-language reading is named as unsupported
    Given the legacy filters naming "metadata.labels"
    When they are translated into the filter language
    Then the translation is unsupported on the field "metadata.labels"

  @unit
  Scenario: A translated legacy document matches the same traces as the legacy matcher
    Given legacy filters over each translated field and several fold states
    When both the legacy matcher and the filter-language matcher read each fold state
    Then they answer the same for every fold state
