Feature: Reading only the text around chosen patterns with the PII redaction model

  Long documents cost the PII redaction model a call per few thousand characters,
  while the people in them stand in a few places: under a sign-off, in a mail
  header, after "Contact person:". A Strict rule can name patterns, `pii.readAround`,
  so the model reads only the text around their matches, in texts of any size.
  The rest keeps the native Essential floor: emails, phones, cards, IBANs and the
  other pattern-based identifiers.

  A pattern is one of the ready-made ones (sign_off, mail_header, greeting,
  contact_person, initials, full_name) or a regular expression with the characters
  or lines to read before and after it. An organization with such a rule costs at
  most 0.90 USD of model time a UTC day. ADR-278.

  # The setting

  @unit
  Scenario: A rule takes named patterns and regular expressions together
    When a rule reads around "sign_off" and around a regular expression with 2 lines after it
    Then the setting is accepted as given

  @unit
  Scenario: A pattern the linear engine cannot run is refused
    When a rule holds an expression that does not compile, looks around, refers back, can match nothing or is too large
    Then it is refused with a message for the person who wrote it

  @unit
  Scenario: The linear engine finds what JavaScript finds
    Given hundreds of random expressions and texts
    When both engines search them
    Then every match starts and ends at the same place

  @unit
  Scenario: A pattern that backtracks elsewhere takes linear time
    Given an expression such as "(a|a)*b", with no limit on its repeats
    When it searches a long text without a match
    Then it ends after one pass over the text

  @unit
  Scenario: Pattern count, length and reach are limited
    When a rule holds more than 20 patterns, one longer than 1,000 characters, or a reach past 1,000 characters or 20 lines
    Then it is refused

  # What the model reads

  @unit
  Scenario: Only the text around a match is read
    Given a long text with one sign-off
    When its patterns are searched
    Then the stretch read starts at the sign-off and ends at a word a little after it
    And a text without a match has no stretch

  @unit
  Scenario: A reach in lines reads whole lines
    Given a regular expression that reads 1 line before and 2 lines after
    When it matches inside a line
    Then the stretch holds that line, the one above and the two below

  @unit
  Scenario: Overlapping stretches are read once
    Given two matches whose stretches overlap
    When the text is searched
    Then they are one stretch

  @unit
  Scenario: Patterns read escaped JSON as the text it holds
    Given a mail inside a JSON string, its line breaks and quotes escaped
    When its patterns are searched
    Then the header, the label and the sign-off match as in the plain mail
    And so does an expression with quotes on a record escaped more than once

  @unit
  Scenario: Each named pattern finds its place in invented letters
    Given an invented letter, mail or record for each named pattern
    When the pattern alone is searched
    Then the person's name stands in a stretch

  @unit
  Scenario: A stretch never cuts a word, with or without spaces
    Given JSON written without a space
    When a reach ends inside a surname, one with a hyphen or an apostrophe included
    Then the stretch holds the whole surname and stops between two words

  @unit
  Scenario: Spaces and line breaks count as one character
    Given a label with hundreds of spaces between it and a name
    When a pattern reads 12 characters after the label
    Then the name stands in the stretch

  @unit
  Scenario: Only what the model reads is sent and billed
    Given a stretch with runs of spaces, escaped line breaks and an escaped letter
    When it is sent to the model
    Then each run is one character and the letter is itself
    And what the model finds is masked at its place in the stored text
    And only the characters sent are counted and billed

  @unit
  Scenario: Named patterns take linear time on a hostile text
    Given one million characters written to make a pattern retry
    When every named pattern is searched
    Then the search ends within its time budget

  @unit
  Scenario: A stopped search finds nothing
    Given a search that runs out of time while it looks for where a match starts
    When it ends
    Then it gives no match, never an empty one

  @unit
  Scenario: Text the search did not reach is masked locally
    Given a search that runs out of time, between two matches or inside one
    When personal data is looked for
    Then likely names in the whole text are masked without the model

  # Masking

  @unit
  Scenario: A name found in one stretch is masked everywhere in its text
    Given a text whose sign-off names a person who is also named far from any pattern
    When the model finds the name in the sign-off
    Then both places are masked

  @unit
  Scenario: The same stretch in two texts is asked once
    Given two texts with the same sign-off
    When personal data is looked for
    Then the model is asked for one stretch and both texts are masked

  # Names across a batch

  @unit
  Scenario: A name found in one text of a batch is masked in the others
    Given two texts of one trace, one with a sign-off and one that names the same person far from any pattern
    When the model finds the name in the sign-off
    Then it is masked in both texts, first name and surname alone too

  @unit
  Scenario: A lone name that is also an ordinary word stays in its own text
    Given a person whose surname is also an ordinary Dutch or English word, or a word the batch writes in small letters
    When the model finds the name in one text
    Then the other texts keep that word where it stands alone
    And the whole name, or the word beside its initials, is masked in them

  @unit
  Scenario: A name is found in the other texts however JSON escaped it
    Given a name with an accented letter
    When another text of the batch writes that letter as an escape
    Then the name is masked there too

  @unit
  Scenario: A name found in one stretch is masked in its text however JSON escaped it
    Given a text that writes one letter of a name as an escape in one place and not in another
    When the model finds the name in a stretch around one of them
    Then the name is masked in both places

  @unit
  Scenario: A whole name is found in the other texts however its words are spaced
    Given a name whose words are both ordinary words
    When another text of the batch writes it over several spaces, a line break or a no-break space
    Then the whole name is masked there too

  @unit
  Scenario: A name is found in the other texts however its accents are written
    Given a name the model found with its accents as separate characters
    When another text of the batch writes them as one character, or the other way around
    Then the name is masked in both texts

  @unit
  Scenario: A model, provider or tool name names nobody in the other texts
    Given a tool whose name holds a word the model reads as a person
    When another text of the batch holds the same word
    Then that word stays there

  @unit
  Scenario: Markers of earlier redaction are never masked again
    Given a text that holds a marker
    When a name of the batch is a word of that marker
    Then the marker stays as it is

  @unit
  Scenario: Thousands of markers and names are checked in one sorted pass
    Given a text with thousands of markers and thousands of places a name stands
    When each place is checked against the markers
    Then the markers are not read again for every place

  @unit
  Scenario: Names masked without the model stay in their own text
    Given a batch the model may not be asked for
    When likely names of one text are masked
    Then the other texts are not searched for them

  @unit
  Scenario: Names do not pass from one batch to the next
    Given a name the model found in a batch
    When a later batch of the same trace names the person far from any pattern
    Then the name stays there, since no name is ever stored

  # Billing

  @unit
  Scenario: A batch's records are billed at the same time
    Given a batch of two records the model answered
    When the first record's charge is slow to be stored
    Then the second record's charge does not wait for it
    And the batch waits for both

  # Kept answers

  @unit
  Scenario: A stretch answered in the last day is not sent again
    Given a stretch the model answered in an earlier trace of the project
    When it comes again within 24 hours of that answer
    Then the model is not called, nothing is reserved and the text is masked as before
    And its characters are still billed

  @unit
  Scenario: Only the stretches without a kept answer are sent
    Given a batch with one stretch answered before and one new
    When personal data is looked for
    Then the model is sent the new one

  @unit
  Scenario: Kept stretch answers belong to one project, one set of entities and one day
    Given a stretch the model answered for a project
    When another project or another set of entities sends it, or a day has passed
    Then the model is asked

  @unit
  Scenario: A line's answer never stands for a stretch
    Given a line answered inside a longer text
    When a stretch with the same words is looked up, or the other way round
    Then no answer is found

  @unit
  Scenario: Kept stretch answers hold no text
    Given a stretch with a name
    When its answer is kept
    Then what is stored is a keyed hash, the entities, their places and their scores

  @unit
  Scenario: Kept answers still mask when the model may not be asked
    Given an organization over its daily limit and a batch with one stretch answered before
    When personal data is looked for
    Then that stretch is masked from the kept answer and billed
    And likely names are masked in the others

  # The daily limit

  @unit
  Scenario: Over the day's limit likely names are masked and the model is not asked
    Given an organization that has reached its daily limit
    When personal data is looked for
    Then the model is not called
    And the likely names around the patterns are masked, never left as they were

  @unit
  Scenario: The stretches masked without the model are counted
    Given a batch the day's limit keeps from the model, some of its stretches with a kept answer
    When it is redacted
    Then only the stretches without an answer count as fallen back
    And a batch refused before the search counts its stretches, never its whole texts

  @unit
  Scenario: The model is not asked while the day's spend cannot be read
    Given the spend store is down
    When personal data is looked for
    Then the model is not called and likely names are masked

  @unit
  Scenario: A failed model call masks likely names
    Given a model call that fails, throws or answers for too few texts
    When personal data is looked for
    Then likely names around the patterns are masked
    And a call that reported no cost keeps what it reserved

  @unit
  Scenario: A call that was never made gives its reservation back
    Given a reserved call that its slot, the open breaker or the deadline kept from being made
    When likely names are masked instead
    Then the day holds nothing for it

  @unit
  Scenario: A call settles at what it cost
    Given a call reserved more than it cost
    When the model answers
    Then the day holds the cost of the call

  @unit
  Scenario: The limit starts again each UTC day
    Given an organization that reached its limit
    When the next UTC day starts
    Then a call is reserved again

  @unit
  Scenario: Likely names leave ordinary words alone
    Given a text that writes a capitalised word in small letters elsewhere
    When its likely names are masked
    Then that word, labels and markers of earlier redaction are left
    And a first name beside a greeting or a closing line is masked, though it is an ordinary word too

  @unit
  Scenario: A likely name in brackets is masked, a marker is not
    Given a Markdown link on a person's name and markers of earlier redaction
    When likely names are masked
    Then the name between the brackets is masked and every marker stays

  @integration
  Scenario: Two processes never reserve past the daily limit
    Given two processes that share one Redis
    When they reserve at the same time for one organization
    Then only as many calls are reserved as the limit holds
    And the count expires after the day

  # Counting before switching

  @unit
  Scenario: Count mode says what a config would read and cost per day
    Given a rule in count mode
    When traces come in
    Then each UTC day holds the windows, their characters, our expected cost and the customer's price
    And the model is not called, the stored traces do not change and no text is kept

  @unit
  Scenario: Count mode never stops a trace
    Given the counts cannot be kept
    When a trace comes in
    Then it is redacted as before and the failure is logged without its text

  @integration
  Scenario: Counts of every process add up and expire
    Given processes that share one Redis
    When they count for one project and day
    Then the day holds their sum, for about 40 days

  # Leaving the analyzer

  @unit
  Scenario: Identifiers only the analyzer found have a pattern of their own
    Given an Australian company or Medicare number, or an Indian vehicle, voter or passport number
    When it stands near a word that names it
    Then a native pattern finds it, and a wrong check digit is left

  @unit
  Scenario: Identifiers only the analyzer found are masked with a word that names them
    Given a project that redacts around patterns
    When a text holds an Australian company number after "ACN"
    Then it is masked without a model call
    And the same number without such a word near it is left

  @unit
  Scenario: A project that redacts around patterns never reaches the rule-based analysis
    Given a project that redacts around patterns
    When the daily limit or the monthly cap is reached, the day's spend cannot be read, no admin accepted the price or the model fails
    Then likely names around the patterns are masked and nothing is stored as it was
    And neither Presidio nor Google DLP is called

  @unit
  Scenario: An organization the model may not be asked for has likely names masked
    Given an organization whose calls are refused before any is made
    When personal data is looked for
    Then nothing is reserved or sent, and kept answers still mask

  @unit
  Scenario: An answer that cannot be placed masks likely names and is not kept
    Given the model answers a stretch with places that do not index it
    When personal data is looked for
    Then likely names of that stretch are masked, it is not billed, and it is asked again next time

  # The setting in force

  @unit
  Scenario: A rule without patterns redacts as before
    Given a Strict rule without patterns
    When a trace comes in
    Then its whole texts go to the model, or are checked in the process when the model is refused

  @unit
  Scenario: Count mode leaves the redaction as it was
    Given two projects with the same Strict rule, one with patterns in count mode
    When the same trace comes in to both
    Then both store the same text, send the same texts to the model and are billed the same
    And the counted project answers the day's numbers to staff

  @unit
  Scenario: Only the stretches of a project's spans reach the model
    Given a project that redacts around patterns
    When spans come in together
    Then the model is sent their stretches once and each span is billed for its own

  @unit
  Scenario: A name found in one span is masked in the others of the batch
    Given two spans redacted together, one with a contact line and one that names the same person elsewhere
    When the model finds the name in the contact line
    Then it is masked in both

  @unit
  Scenario: Logs and metrics are read around the patterns too
    Given a project that redacts around patterns
    When a log record or a metric attribute holds a contact line
    Then the person is masked in all of it, and Presidio is not called

  @unit
  Scenario: A value right after an escape is masked and the JSON still parses
    Given a name or an identifier right after an escaped line break, tab, carriage return or unicode escape
    And the JSON it stands in is itself a string in other JSON
    When it is redacted, by the model's answer or by the local rule
    Then the value is masked and the JSON parses at every depth

  @unit
  Scenario: A rule's patterns are compiled once
    Given a rule whose patterns were compiled for an earlier batch
    When another batch comes in
    Then the compiled patterns are used again, for the last 1,000 patterns

  # Setting it

  @unit
  Scenario: Staff set the patterns without the paid-model question
    Given an organization LangWatch pays the model for
    When staff set patterns on its Strict rule, leave them out of a later write, and take them away
    Then they are set, kept and removed, and the organization stays free

  @unit
  Scenario: Only staff add or change the patterns on Cloud
    Given an organization on Cloud
    When an admin or an API key saves a rule with patterns its stored rule does not hold
    Then the save is refused with "data_privacy_read_around_staff_only" and nothing changes
    And a save that keeps the stored patterns, or takes them off, is taken

  @unit
  Scenario: Patterns staff take off during a save stay off
    Given an admin's save that keeps the patterns its rule held when it began
    When staff take them off before the save is written
    Then the save is refused with "data_privacy_read_around_staff_only" and they stay off

  @unit
  Scenario: A self-hosted admin sets the patterns through the API
    Given a self-hosted deployment, which has no LangWatch staff
    When an admin saves a Strict rule with patterns
    Then they are saved

  @unit
  Scenario: An admin's save that changes the patterns asks for the price first
    Given an organization LangWatch pays the model for, with patterns on its rule
    When an admin saves the rule without them
    Then the save is refused until the price is accepted
    And a save that keeps them is taken

  @unit @integration
  Scenario: Saving another setting in the drawer keeps the patterns
    Given a rule with patterns staff set
    When an admin edits another setting in the rule drawer and saves
    Then the drawer shows the patterns read-only and the saved rule holds them unchanged

  @integration
  Scenario: A rule without patterns shows none in the drawer
    Given a Strict rule without patterns
    When an admin opens it in the drawer
    Then no patterns are named
