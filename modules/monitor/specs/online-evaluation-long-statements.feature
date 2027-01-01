Feature: A long query or program never holds up the page or the server
  Queries, conditions, selections and judge code are read again on each edit, on opening a saved
  evaluation and on saving it. The time to read one grows with its length, whatever it holds, so a
  statement of 20,000 characters is read as fast as a member types.

  Rule: Whatever a statement holds, it is read in time that grows with its length

    @unit
    Scenario: A condition on a conversation's last trace with a long run of spaces is read at once
      Given a condition on the last trace of a conversation with 20,000 spaces or tabs inside it
      When the condition is read into words
      Then the answer comes at once, whether the condition can be put into words or not

    @unit
    Scenario: A statement full of comments and quotes that never close is read at once
      Given a statement that repeats an opening comment or an escaped quote and closes none
      When the editor or a run asks which view the statement reads
      Then the answer comes at once

    @unit
    Scenario: Code whose entry line never ends is read at once
      Given code that repeats its entry line, a closing bracket or an arrow, with no colon
      When the code is given the query's variables
      Then the code comes back as it was, at once

    @unit
    Scenario: A selection and a literal with long runs are read at once
      Given a selection with a long run of spaces, or a text with a quote that never closes
      When its alias, its literals or its brackets are read
      Then the answer comes at once

  Rule: What a statement means does not change

    @unit
    Scenario: Comments, literals and quoted names are read as ClickHouse reads them
      Then a quote in a comment opens nothing and a comment mark in a literal opens nothing
      And a doubled or escaped quote does not end a literal
      And a comment or a quote that never closes is plain text

    @unit
    Scenario: A condition on a conversation's last trace reads as words with any spacing on one line
      Then spaces around the condition are left out
      And a condition with a line break inside it is not read as words

    @unit
    Scenario: The entry line of the code keeps its return type
      Then a return type stays as written, a colon inside the parameters does not end the line
      And only the first entry line is rewritten, never one named in a comment
