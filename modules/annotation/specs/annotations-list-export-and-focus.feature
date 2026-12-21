Feature: Annotations list opens the note it lists and exports what it holds
  A row opens the trace drawer on the view that shows its note. Inbox and All items
  are the same list component with different reads: the Inbox lists pending queue
  items assigned to the reviewer or to a queue they are on, All items lists every
  annotation written in the project inside its date range, queued or not. One export
  menu offers the same actions on both.

  Rule: A row opens the trace drawer where its note is shown

    @unit
    Scenario: A note on a span opens the trace view on that span
      Given an all-items row whose newest annotation is anchored to a span
      When the reviewer opens the row
      Then the drawer address names the trace view and that span

    @unit
    Scenario: A note on the trace's own field opens the trace view
      Given a row whose newest annotation is anchored to the trace's output field
      When the reviewer opens the row
      Then the drawer address names the trace view and no span

    @unit
    Scenario: A note on a conversation turn opens the conversation
      Given a row whose trace belongs to a conversation and whose note is on the whole turn
      When the reviewer opens the row
      Then the drawer address names the conversation view, where notes sit beside the turn

    @unit
    Scenario: A note on a trace outside any conversation opens the trace view
      Given a row whose trace belongs to no conversation and whose note is on the whole trace
      When the reviewer opens the row
      Then the drawer address names the trace view

    @integration
    Scenario: Opening an all-items row writes the focused drawer address
      Given an all-items row with a note anchored to a span
      When the reviewer clicks the row
      Then the address names the trace drawer, the trace view and that span

  Rule: Inbox and All items read different things through the same list

    @unit
    Scenario: The inbox empty state says what it lists and points to All items
      Given the inbox holds no pending item
      Then its empty state says it lists pending items queued to the reviewer and their queues
      And it says notes written straight on a trace are in All items
      And the heading of All items matches its sidebar entry

    @integration
    Scenario: An empty queue list links to All items
      Given the inbox holds no pending item
      When the empty state shows
      Then it offers "See all items", which opens the all-items address

  Rule: One export menu acts on everything the list holds

    @integration
    Scenario: Download CSV keeps the list's own export
      When the reviewer picks Download CSV from the export menu
      Then a queue page downloads its rows on screen and All items downloads every annotation it loaded

    @integration
    Scenario: Add to dataset hands every listed trace to the dataset drawer
      When the reviewer picks Add to dataset from the export menu
      Then the dataset hand-off opens with each listed trace once

    @integration
    Scenario: Create dataset makes a dataset first and then adds the traces to it
      When the reviewer picks Create dataset from the export menu
      Then the dataset editor opens
      And once it saves, the dataset hand-off opens on the new dataset with the listed traces
      But closing it without saving only closes it

    @unit
    Scenario: The dataset hand-off takes a bounded number of traces and says what it left out
      Given the list holds more traces than one dataset hand-off takes
      When the reviewer picks Add to dataset or Create dataset
      Then only the first traces up to the limit go to the dataset drawer
      And a notice says how many of the listed traces were added

    @integration
    Scenario: A declined dataset gate or a cancelled dataset says nothing was added
      Given the list holds more traces than one dataset hand-off takes
      When the reviewer declines the dataset gate, or closes Create dataset without saving
      Then no notice says traces were added
      And the notice shows once the hand-off opens, or once the new dataset is saved

    @integration
    Scenario: Create scenario asks Langy with the annotated traces attached
      Given Langy can be asked
      When the reviewer picks Create scenario from these annotations
      Then Langy opens on a question about these annotations with each trace attached, up to 20
      And past 20 traces the question attaches the first 20 and says to read the rest from the list

    @integration
    Scenario: Create scenario is not offered where Langy cannot be asked
      Given Langy is not available to the reviewer
      When the reviewer opens the export menu
      Then Create scenario from these annotations is not offered
