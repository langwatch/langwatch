Feature: Platform labels on a trace

  Besides the labels an SDK sends, a trace can hold labels the platform writes, such as the label
  an automation adds. They live in the trace_labels table, one row per trace, label and source,
  with a removed flag and a version time, written through TraceApi.setTraceLabels. The explorer's
  label filter and Label facet read the SDK labels and the platform labels together, and the
  LangWatchQL trace_labels view lists the platform labels.

  Rule: setTraceLabels writes one row per label and source

    @unit
    Scenario: Adding and removing labels writes rows for the source
      Given a trace with no platform labels
      When setTraceLabels adds "needs-review" and "refund" for source trigger_1
      And later removes "refund" for source trigger_1
      Then the trace's platform labels are "needs-review" from trigger_1

    @unit
    Scenario: A label is kept while another source still holds it
      Given "needs-review" was added by trigger_1 and by trigger_2
      When trigger_1 removes it
      Then the trace still holds "needs-review" from trigger_2

    @unit
    Scenario: An empty or overlong label is refused
      When setTraceLabels is asked to add an empty label or one over 200 characters
      Then it is refused with code trace_label_invalid

    @integration
    Scenario: The ClickHouse and memory label stores answer alike
      Given the ClickHouse and memory trace label repositories
      When each writes labels for a trace and removes one
      Then both list the same current labels

  Rule: The explorer reads SDK and platform labels together

    @unit
    Scenario: The label filter matches a platform label as well as an SDK label
      When the explorer filters on label:needs-review
      Then the ClickHouse condition matches the SDK labels or a current platform label row

    @unit
    Scenario: A negated label filter excludes both kinds of label
      When the explorer filters on NOT label:needs-review
      Then the ClickHouse condition excludes traces with either kind of label

    @unit
    Scenario: The Label facet lists platform labels beside SDK labels
      When the Label facet is read
      Then its query counts labels from the SDK attribute and from current platform label rows

    @integration
    Scenario: The Label facet counts the same trace id in two projects twice
      Given two projects that each have a trace "shared" labelled "needs-review"
      When the Label facet is read across both projects
      Then "needs-review" counts two traces

    @unit
    Scenario: The LangWatchQL catalogue lists the trace_platform_labels view
      When the LangWatchQL catalogue is read
      Then it has a trace_platform_labels view over trace_labels, keyed by tenant and trace

  Rule: A platform label expires with its trace

    @unit
    Scenario: A label row carries the project's traces retention
      Given a project that keeps traces for 30 days
      When setTraceLabels adds "needs-review"
      Then the written rows carry a retention of 30 days

    @unit
    Scenario: A removal outlives the add it takes off after the retention is shortened
      Given a label added while the project kept traces for 90 days
      And the project now keeps traces for 30 days, with no Apply over stored rows
      When setTraceLabels removes that label
      Then the removal carries a retention of 90 days, so the older add never shows again alone

    @unit
    Scenario: trace_labels is under the traces retention category
      When the retention table map is read
      Then trace_labels is a "traces" table whose TTL ages each row on UpdatedAt

  Rule: Erasing a trace erases its platform labels

    @integration
    Scenario: The erasure job removes a trace's platform labels
      Given a trace with a platform label "needs-review"
      When the trace's rows are erased
      Then no platform label row of that trace is left
