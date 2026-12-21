Feature: People rate a stored output with a thumb and a comment
  A person gives thumbs up or down, with an optional comment, on one target's output for one row.
  Colleagues see it with the author and the time. People change or remove only their own. It
  shows only while the run still holds the output that was judged. Pass rates and scores do not
  change. A verdict on a traced output is also the person's annotation of that trace. The CSV
  export, the REST feedback read and both SDKs carry the verdicts, so agents can read them.

  # Identity: "v1:" + sha256 of row, target, output and trace (or the dataset entry when the
  # cell has no trace), computed on the server from the stored cell. A one-cell rerun gives every
  # board cell a new run id, so the run id is information only and never part of the key.

  @unit
  Scenario: The same output reads as the same key whatever order its fields were stored in
    Given a stored cell whose output and entry fields were saved in another order
    When the key of the cell is computed
    Then it equals the key of the same cell in the first order

  @unit
  Scenario: A traced cell is named by its trace and a traceless one by its dataset entry
    Given a traced cell and a traceless cell with the same output
    When their keys are computed
    Then changing the entry changes only the traceless key

  @unit
  Scenario: The same text on another row, another target or another input is another output
    Given a cell with an output
    When the row, the target or the dataset entry differs
    Then the key differs

  @unit
  Scenario: A cell with no output has no key
    Given a cell that stored no prediction
    When its key is computed
    Then there is none

  @unit
  Scenario: A changed output under one trace is another output
    Given two cells with the same trace and different outputs
    When their keys are computed
    Then the keys differ

  @unit
  Scenario: An empty trace id counts as no trace
    Given a cell whose trace id is the empty string
    When its key is computed
    Then it equals the key of the same cell with no trace

  @unit
  Scenario: A person gives a thumb and a comment on a stored output
    Given a stored output in a run of an experiment
    When a person sets a thumb down with a comment
    Then the verdict is stored with its author and the run lists it

  @unit
  Scenario: Setting again changes the same verdict and keeps one per person
    Given a person who rated an output
    When they rate it again
    Then there is still one verdict of theirs and it holds the new thumb

  @unit
  Scenario: A person puts a category on a stored output
    Given a stored output in a run of an experiment
    When a person sets a thumb with a category padded with spaces
    Then the verdict is stored with the trimmed category and the run lists it

  @unit
  Scenario: A rating sent without a category keeps the saved category
    Given a person who gave a category
    When they rate again with no category, and then with an empty one
    Then the first keeps the category and the second clears it

  @unit
  Scenario: A category longer than the limit is refused
    Given a rating whose category is over 60 characters
    When it is checked at the boundary
    Then it is refused

  @unit
  Scenario: A category is cleaned at the boundary before its length is counted
    Given a category padded with spaces and with runs of spaces inside
    When it is checked at the boundary
    Then it holds one space between words and no padding, and 60 characters of it are accepted

  @unit
  Scenario: A category with invisible, control or line-break characters is refused
    Given categories holding a zero-width space, a tab, a line break or a line or paragraph separator
    When they are checked at the boundary
    Then each is refused at the boundary of the tRPC call that writes the verdict

  @unit
  Scenario: A joined emoji is a valid category
    Given a category holding emoji joined by a zero-width joiner or followed by a variation selector
    When it is checked at the boundary
    Then it is accepted, while a joiner that joins nothing is refused

  @unit
  Scenario: A category with no visible character is refused
    Given categories made only of filler characters, a blank braille cell or a combining mark
    When they are checked at the boundary
    Then each is refused with the reason shown beside the field, while empty text still clears

  @unit
  Scenario: Two people give different categories on one output
    Given two people who rated the same output with different categories
    When the run's feedback is listed
    Then each verdict holds its own category

  @unit
  Scenario: The categories already used in the experiment are offered as suggestions
    Given categories given on outputs of two runs by two people, one spelled in another case
    When the run's feedback is listed
    Then the list offers each category once, newest first, whichever run it was given in

  @unit
  Scenario: Two people rate the same output and both verdicts show
    Given two people who rated the same output
    When the run's feedback is listed
    Then both verdicts are listed with their authors

  @unit
  Scenario: A person removes only their own verdict
    Given a verdict written by someone else
    When another person asks to remove it
    Then it reads as not found and stays

  @unit
  Scenario: An output the run has not stored yet is refused as retryable
    Given a run that stored no cell for the output yet
    When a person rates it
    Then the answer is a retryable not-stored refusal

  @unit
  Scenario: An output stored by another run of the experiment is rated in that run
    Given a board that names a later run which never stored the cell
    When a person rates the output by its trace
    Then the verdict is saved against the run that stored it

  @unit
  Scenario: A shared trace on several rows is never guessed across runs
    Given a trace shared by several rows of another run, none the one asked for
    When a person rates it
    Then the answer is a changed refusal and nothing is saved

  @unit
  Scenario: A trace of another experiment is still refused
    Given a trace stored only by another experiment
    When a person rates it
    Then the answer is a retryable not-stored refusal

  @unit
  Scenario: A traceless rating of a cell that now has a trace is refused as changed
    Given a stored cell with a trace
    When a person rates it as traceless
    Then the answer says the output changed

  @unit
  Scenario: The server stores the row and trace it read, not the ones it was told
    Given a traced output stored at another row than the request names
    When a person rates it
    Then the verdict holds the stored row

  @unit
  Scenario: A rerun of the cell hides its old verdict
    Given a verdict on an output
    When the cell is run again and stores a new output
    Then the verdict is not listed for the new run

  @unit
  Scenario: Rerunning another cell or only an evaluator keeps the verdict
    Given a verdict on an output
    When a later run carries the same output over
    Then the verdict is listed for that run

  @unit
  Scenario: A repeated run keeps one verdict per repetition
    Given two repetitions with the same output text
    When one is rated
    Then the other has no verdict

  @unit
  Scenario: A traced verdict stays listed while its cell is still being stored
    Given a traced verdict and a run that has not stored the cell yet
    When the run's feedback is listed
    Then the verdict is listed as not yet stored in the run

  @unit
  Scenario: An untraced verdict whose cell is not stored is not listed
    Given a traceless verdict and a run that has not stored the cell
    When the run's feedback is listed
    Then nothing is listed

  @unit
  Scenario: With no feedback the run is not read at all
    Given an experiment nobody has rated
    When a run's feedback is listed
    Then the run's cells are not read

  @unit
  Scenario: Feedback on another project's experiment is refused
    Given an experiment that belongs to another project
    When a person rates an output, removes a verdict or lists the verdicts of it
    Then each is refused as an experiment that does not exist

  # Experiment deletes and rewrites its own rows when user records an account erased (§9.1).
  @unit
  Scenario: An erased person's verdicts stay without their name
    Given verdicts by two people in two projects
    When user records one of them erased, and the fact is delivered twice
    Then that person's verdicts keep their comment and lose the author
    And the other person's verdicts are untouched

  @unit
  Scenario: Verdicts in a project erased with its owner are deleted
    Given verdicts by two people in a project that is erased and in one that is not
    When user records the owner erased and names the project deleted with the account
    Then no verdict is left in the erased project, whoever gave it
    And the other project keeps its verdicts

  @unit
  Scenario: An erasure of many verdicts works in batches until none is left
    Given more verdicts than one statement changes
    When the person or the project is erased
    Then batches repeat until a batch changes nothing

  @integration
  Scenario: An erasure in Postgres reaches every row and no other person's or project's
    Given more verdicts than one batch by one person, and another person's beside them
    When the person is erased, and then one project, through the tenancy guard
    Then only their author is cleared, and only that project's verdicts are deleted

  @unit
  Scenario: An erased author's verdict lists without a name
    Given a verdict whose author was erased
    When the run's feedback is listed
    Then the author is absent

  @integration
  Scenario: Stored verdicts keep one row per person and stay inside their project
    Given verdicts written by two people in two projects
    When they are rated, changed and removed
    Then each person has one row per output and no project sees another's

  @unit
  Scenario: A carried copy of a cell gets the key it was saved under
    Given a cell stored by a run and the same event folded into the board and carried
    When both copies' keys are computed
    Then the keys are equal, and another output gives another key

  @integration
  Scenario: The key survives a real carry-over through the saved board
    Given a run's stored cells and the same cells carried through the board's saved JSON
    When their keys are computed
    Then the keys are equal

  @integration
  Scenario: A run's stored cells are read by row and by trace
    Given a stored run in ClickHouse
    When its cells are read by row numbers and trace ids
    Then only the target results asked for come back

  @integration
  Scenario: A rerun that replaces a cell reads back only the newest version
    Given a stored cell that a rerun wrote again under a new trace
    When the run's cells are read
    Then one cell comes back, the newest

  @integration
  Scenario: A cell is found by its trace across the experiment's runs
    Given a trace stored by one run of an experiment
    When the cell is read by trace and target
    Then the cell comes back with its run and another experiment's trace finds nothing

  @integration
  Scenario: A trace's run is found among the latest runs by their events after a refold
    Given an experiment with more runs than one trace lookup reads
    And every run row was refolded by a replay, the run the trace belongs to first
    When the cell is read by trace and target
    Then the lookup reads the runs whose events are newest, so the trace's run is among them

  @integration
  Scenario: Erasing a trace deletes the verdicts given on it
    Given verdicts on a trace
    When the trace is erased
    Then those verdicts are deleted

  @integration
  Scenario: Rating needs the annotation permission and reading needs the view permission
    Given the declared permissions of the feedback procedures
    When they are read
    Then set and remove need annotations create and list needs experiments view

  @integration
  Scenario: The REST read returns the run's verified verdicts
    Given a run with a verdict
    When the project's key asks for the run's feedback
    Then the verdict is returned with its author

  @integration
  Scenario: A thumb saves at once and opens the comment box
    Given a workbench cell with an output
    When the person presses a thumb
    Then the verdict is saved without a comment and the comment box opens

  @integration
  Scenario: The thumbs are in sight without pointing at the cell
    Given a cell with an output and a reader who may rate
    When the cell is shown
    Then both thumbs show beside the evaluator chips

  @integration
  Scenario: The reader's own thumb is said once
    Given a cell only the reader has rated
    When the cell is shown
    Then their thumb is lit, and the marker shows only when they left a comment

  @integration
  Scenario: A colleague's verdict is counted on the thumbs
    Given a cell the reader and a colleague rated differently
    When the cell is shown
    Then each thumb shows its count and the marker opens the list of people

  @integration
  Scenario: Pressing the active thumb opens the comment box and keeps the verdict
    Given a workbench cell the person already rated
    When the person presses the active thumb
    Then the comment box opens and nothing is saved or deleted

  @integration
  Scenario: Removing a verdict is a button in the comment box
    Given an open comment box on the person's verdict
    When the person presses Remove
    Then only their verdict is removed

  @integration
  Scenario: A cell with no output, an error or a run in progress offers no thumbs
    Given cells with no output, with an error and still running
    When they are shown
    Then none has a thumb

  @integration
  Scenario: A reader without the annotation permission reads the verdicts but cannot rate
    Given a cell with colleagues' verdicts and a reader who may not rate
    When the cell is shown
    Then the marker opens a read-only list and there are no thumbs

  @integration
  Scenario: Escape closes the comment box and leaves the expanded cell open
    Given an expanded cell with an open comment box
    When the person presses Escape
    Then only the comment box closes

  @integration
  Scenario: A refused save puts the screen back
    Given a person's earlier verdict and a save the server refuses
    When the person changes the verdict
    Then the earlier verdict shows again and the person is told

  @integration
  Scenario: A refused removal puts the verdict back
    Given a person's verdict and a removal the server refuses while another write is open
    When the person removes the verdict
    Then the verdict shows again at once and the person is told

  @integration
  Scenario: A write the run has not stored yet is asked again
    Given a save the server first refuses as not stored yet
    When the person presses a thumb
    Then the save is asked again and then shows

  @integration
  Scenario: A carried verdict stays after a rerun and a superseded one drops
    Given verdicts listed for one run
    When the board's run id changes and the list is read again
    Then the carried verdict is still shown and the superseded one is not

  @integration
  Scenario: The results page offers thumbs only on a cell the run stored for that target
    Given a results row whose target stored no entry of its own
    When the row is shown
    Then the cell has no thumbs and no marker

  @unit
  Scenario: A rating sent without a comment keeps the saved comment
    Given a person's verdict with a saved comment
    When the same person rates again and sends no comment
    Then the comment is still saved and an empty comment clears it

  @integration
  Scenario: Writes to one cell run in order and leave one entry
    Given two writes to one cell while the first is still waiting for the server
    When the first answers
    Then the second is sent after it and the list holds one entry for the cell

  @integration
  Scenario: Rating while the next run's list loads keeps the other verdicts on screen
    Given verdicts shown from the previous run and the new run's list still loading
    When the person rates one cell
    Then the other verdicts are still shown

  @integration
  Scenario: The next experiment's list offers no category from the previous experiment while it loads
    Given categories offered from one experiment and the next experiment's list still loading
    When the hook is read in that window
    Then no category is offered until the new list arrives

  @integration
  Scenario: A cleared category stays in its editor until the save is kept
    Given the only category cleared in the marker's box and the save still pending
    When the save is refused
    Then the box is still open and the category is back in it

  @integration
  Scenario: Enter that confirms an input method candidate does not save the category
    Given text being composed in the category box
    When Enter confirms the candidate
    Then nothing is saved and the box stays open

  @integration
  Scenario: Suggested categories cannot be picked while a save is pending
    Given a category save that has not settled
    Then the suggested categories are disabled until it settles

  @integration
  Scenario: A comment being typed survives the server answering the first save
    Given a thumb pressed on an unrated cell and a comment typed in the open box
    When the server answers and the verdict changes from pending to saved
    Then the typed comment and the focus are still in the box

  @integration
  Scenario: A refused comment save keeps the box open with the typed text
    Given a comment typed in the open box
    When the save is refused
    Then the box stays open with the text and closes once a save is kept

  @integration
  Scenario: A control that goes away with its box open frees the cell's Escape
    Given an open comment box
    When the control is removed from the cell
    Then the cell is told the box is closed

  @integration
  Scenario: A saved comment that lists late is shown and kept by Save
    Given a thumb pressed before the list loaded and the comment box open
    When the person's saved comment arrives and they press Save without typing
    Then the box shows the saved comment and the save sends no comment

  @integration
  Scenario: A verdict matched by row stays with its run while another run loads
    Given an untraced verdict shown from the previous run and the new run's list still loading
    When the cell of the new run is read
    Then the previous run's untraced verdict is not shown on it and a traced one is

  @integration
  Scenario: A removal waits for the write queued on the same cell
    Given a save on a cell that is still waiting for the server
    When the person removes the verdict on that cell
    Then the removal is sent after the save

  @integration
  Scenario: A removal on one run is seen on another run of the experiment
    Given the lists of two runs read within the last five minutes
    When the person removes a verdict while on the second run and goes back to the first
    Then the first run's list is read again and the verdict is gone

  @integration
  Scenario: A verdict given on one run is seen on another run of the experiment
    Given the lists of two runs read within the last five minutes
    When the person rates a cell on the second run and goes back to the first
    Then the first run's list is read again and shows the verdict

  @integration
  Scenario: Tab leaves the thumbs after Save or Remove while a table cell is selected
    Given a selected table cell whose thumbs popover is open
    When the person saves with the keyboard and presses Tab
    Then focus moves to the next control instead of staying on the thumb

  @integration
  Scenario: Escape closes only the popover of an expanded cell
    Given an expanded cell with its thumbs popover open
    When the person presses Escape once
    Then the popover closes and the expanded cell stays open

  @integration
  Scenario: A typed comment is saved when the popover is dismissed by a click away
    Given the thumbs popover is open with a typed comment
    When the person clicks elsewhere
    Then the comment is saved with the verdict

  @integration
  Scenario: A marker forgets the comment it saved
    Given the marker's box was saved with a typed comment
    When the comment is later changed and the box is reopened and dismissed untouched
    Then the old text is not sent again

  @unit
  @integration
  Scenario: Rows sharing one trace keep their own verdicts on the results page
    Given two rows of one run whose cells share a trace
    When one row is rated
    Then the other row shows no verdict and keeps its own

  @integration
  Scenario: A verdict still being saved stays when the list is read again by an event
    Given a slow save and a run event that makes the list read again without it
    When the list answers
    Then the pending verdict is still shown

  @integration
  Scenario: A typed comment is saved when the control goes away with its popover open
    Given the thumbs popover is open with a typed comment
    When the row is unmounted
    Then the comment is saved with the verdict

  @integration
  Scenario: A verdict still being saved stays while another write settles
    Given a slow save on one cell
    When a write to another cell settles
    Then the pending verdict is still shown

  @integration
  Scenario: A verdict still being saved on an untraced cell is not shown on another run
    Given a slow save on a cell with no trace
    When the person opens another run of the experiment
    Then the pending verdict is not shown on that run's cell

  @integration
  Scenario: Clicking inside the feedback popover never selects the table cell
    Given a cell with the feedback popover open and no table cell selected
    When the person presses Save or Remove with the mouse
    Then no table cell is selected and Tab moves on past the thumbs

  @integration
  Scenario: Thumbs are not offered without a run to rate in
    Given a board with outputs but no run id
    Then rating is not offered

  @integration
  Scenario: A quick change of mind saves the last thumb pressed
    Given a thumb whose save has not finished
    When the person presses the other thumb and then the first again
    Then the last press is sent too

  @integration
  Scenario: A comment typed after a quick change of mind keeps the last thumb
    Given a thumb whose save has not finished
    When the person presses the other thumb, types a comment and saves or dismisses it
    Then the comment is sent with the thumb pressed last

  @integration
  Scenario: A thumb pressed over a typed comment saves both
    Given the comment box holds a comment that is not saved
    When the person clicks a thumb of the same cell
    Then the comment is sent with that thumb

  @integration
  Scenario: The same thumb is sent again once its verdict is gone
    Given a thumb whose save has not finished
    When the verdict is removed, or the cell shows another run's output
    Then pressing the same thumb sends it again

  @integration
  Scenario: A comment typed on one output is never saved on the output that replaces it
    Given the thumbs popover is open with a typed comment on an output
    When a reload gives the same cell another output
    Then the comment is saved on the first output and never on the new one

  @unit
  Scenario: A failed author lookup never turns a saved verdict into a refusal
    Given the people lookup fails
    When a person rates a stored output
    Then the rating is refused and nothing is saved

  @unit
  Scenario: A verdict written while its trace is erased does not survive the erasure
    Given a rating that read its cell before the trace was erased
    When the erasure finishes, before or while the rating writes its annotation
    Then no verdict on the trace is left
    And no annotation the rating wrote is left on the trace

  @integration
  Scenario: Text typed while a save is pending is not lost
    Given a comment whose save has not finished
    When the person types more
    Then the box keeps the text that was sent

  @integration
  Scenario: Tabbing out of the comment box leaves focus where the person went
    Given the comment box is open
    When focus moves to another control
    Then the box closes and focus stays on that control

  @integration
  Scenario: The comment box is a named dialog
    Given the comment box is open
    Then a screen reader finds a dialog named for the feedback

  @integration
  Scenario: A failed read of the verdicts says so and can be tried again
    Given the list of verdicts cannot be read
    Then the table says so and offers Retry, and Retry reads it again

  @integration
  Scenario: The category box suggests the categories already used in the experiment
    Given a workbench cell the person rated, and categories used elsewhere in the experiment
    When the comment box is open
    Then the category box offers those categories

  @integration
  Scenario: A category is saved with the verdict
    Given a workbench cell the person rated
    When they type a category and press Save
    Then the verdict is saved again with that category and the box closes

  @integration
  Scenario: A typed category is saved when the box is dismissed
    Given a workbench cell the person rated and a category typed but not saved
    When the box is dismissed
    Then the category is saved

  @integration
  Scenario: A category that is refused says why beside the field and is not sent
    Given a workbench cell the person rated
    When they type a category made only of hidden characters
    Then the field shows the reason, Save does not send it and dismissing does not save it

  @integration
  Scenario: Dismissing an emptied category box clears the category
    Given a workbench cell whose verdict holds a category
    When the person empties the category box and presses Escape
    Then the verdict is saved with an empty category, as dismissing saves an emptied comment

  @integration
  Scenario: The category box is named by a tag icon and a label once it holds text
    Given a workbench cell the person rated
    When the comment box is open
    Then the category field shows a tag icon and its label, which stay when it is filled

  @integration
  Scenario: Colleagues' categories are read in the list of people
    Given a cell a colleague rated with a category
    When the marker is opened
    Then the colleague's category shows beside their verdict

  @unit
  Scenario: A rating on a traced output is also an annotation on its trace
    Given a stored output with a trace
    When a person rates it with a comment
    Then the trace holds an annotation by that person with the same thumb and comment

  @unit
  Scenario: Changing a rating changes the same annotation
    Given a person's rating that is also an annotation on the trace
    When they flip the thumb
    Then the same annotation holds the new thumb and keeps its comment and scores

  @unit
  Scenario: Flipping the thumb keeps a comment edited in the annotation drawer
    Given a person's rating whose annotation comment they later changed in the annotation drawer
    When they flip the thumb without sending a comment
    Then the annotation keeps the drawer comment
    And a comment sent with a later rating replaces it

  @unit
  Scenario: Two people rating one traced output leave one annotation each
    Given two people who rate the same traced output
    Then the trace holds one annotation per person

  @unit
  Scenario: Clearing a rating removes its annotation from the trace
    Given a person's rating that is also an annotation on the trace
    When they remove the rating
    Then the annotation is gone, and an annotation already deleted does not stop the removal
    And clearing someone else's rating is refused and leaves their annotation

  @unit
  Scenario: Clearing a rating names the experiment it was given in
    Given a person's rating in one experiment that is also an annotation on the trace
    When they ask to remove it while naming another experiment of the project
    Then the removal is refused and both the rating and its annotation stay

  @unit
  Scenario: Clearing a rating keeps the scores its annotation gained
    Given a person's rating whose annotation they later gave scores in the annotation drawer
    When they remove the rating
    Then the annotation stays with its scores and comment, without the thumb

  @unit
  Scenario: Clearing a rating whose annotation could not be removed can be asked again
    Given a person's rating whose annotation cannot be removed right now
    When they remove the rating
    Then the removal is refused and the rating stays
    And asking again once the annotation module answers removes both

  @unit
  Scenario: A rating on an output without a trace adds no annotation
    Given a stored output with no trace
    When a person rates it
    Then the verdict is stored and no annotation is written

  @unit
  Scenario: A failed annotation write never refuses the rating
    Given the annotation module fails
    When a person rates a traced output
    Then the verdict is saved

  @integration
  Scenario: The verdicts are read only where experiments:view is asked
    Given a run with a verdict on one output
    When the project's key reads the run's results, which asks evaluations:view
    Then the response carries no verdicts, which only the feedback read returns

  @unit
  Scenario: The CSV export has a rating block per target after the other columns
    Given a run with verdicts on two outputs of one target
    When the run is exported as CSV
    Then each target has thumbs up, thumbs down and feedback columns at the end
    And each row holds the counts and the comments of its own output

  @unit
  Scenario: A CSV export without the verdicts keeps the old columns
    Given the verdicts could not be read
    When the run is exported as CSV
    Then the export has no rating columns

  @unit
  Scenario: The TypeScript SDK puts each verdict on its result row
    Given a results read with verdicts on a traced and an untraced output
    When the SDK maps it to rows
    Then each row holds only the verdicts of its own target and output

  @unit
  Scenario: The TypeScript SDK reads the verdicts from the feedback route
    Given a finished run whose verdicts the server capped to the newest
    When the SDK reads the run's results
    Then the rows carry the verdicts read from the feedback route and the run says they are truncated
    And a key the feedback read refuses still gets its results, with the verdicts marked unavailable
    And a feedback read that does not answer in time is given up, with the verdicts marked unavailable

  @unit
  Scenario: The Python SDK's DataFrame carries the thumbs people gave on each output
    Given a results read with verdicts on a traced and an untraced output
    When the DataFrame is built
    Then each row has thumbs_up and thumbs_down counts and a feedback list of its own verdicts
    And a dataset column with one of those names keeps its values, the thumbs taking a "_" name

  @unit
  Scenario: The Python SDK says when the verdicts are partial or could not be read
    Given a run whose feedback read is capped or refused
    When the SDK reads the run's results
    Then the DataFrame's attrs say "truncated" or "unavailable" and the results still come back
    And a run with no rows yet still carries that status and the thumbs column names

  @unit
  Scenario: The Python SDK matches verdicts by the run's own row, whatever the dataset holds
    Given an untraced output whose dataset entry has its own "index" field
    When the DataFrame is built with a verdict on that output
    Then the verdict lands on the output's row, not on the row the dataset field names
