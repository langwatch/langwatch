Feature: An LLM judge reads the images and audio it is asked about
  As a LangWatch user
  I want an LLM judge to look at the image and listen to the audio in a trace
  So that its verdict is about what my agent received and answered

  While a project has release_online_evaluations_editor on, an LLM judge gets the images and audio
  of the content it reads as parts of its request, next to the text (ADR-238 decision 9). They come
  from a stored file, a data URI or a public address. The text names each one by a label. A judge
  that cannot read one says so by name, and is never asked as if it were not there. Decision
  models read text only, except Gemini Decision. A decision model that judges a guardrail over REST
  or an SDK looks for files while release_guardrails_block_unjudged is on, whatever the editor's flag. One
  that judges a guardrail on a virtual key reads text only, as with the editor off.

  # --- What the judge is sent ---

  @unit
  Scenario: An input, output or context that is one image is sent as an image
    Given a project with release_online_evaluations_editor on
    When a judge is called with an input, output or context that is one image and nothing else
    Then the judge in the app reads that image as an image part, with a label the text names
    And langevals is never called
    And an image address that ends in parameters after a ";" is still an image
    And a text that only mentions an image address stays text

  @unit
  Scenario: Two images in different variables both reach the judge
    Given a judge whose prompt names {{output}} and {{reference}}, each a stored image
    When it judges the trace
    Then the request carries both images, in the order the judge reads them
    And the prompt names the first and the second by their labels

  @unit
  Scenario: Media inside a message is taken out of the text
    Given an input that is a chat message holding text, an image as base64 and an audio clip
    When a judge reads it
    Then the text keeps the words and a label where each file was
    And no base64 is sent as text
    And one file repeated in the content is sent once

  @unit
  Scenario: A file reference inside a readable trace is sent
    Given a readable trace whose lines hold references to a stored image
    When a judge reads it
    Then the image is sent and each reference reads as its label

  @unit
  Scenario: Media the captured input and output leave out is added from the trace
    Given a trace whose user message holds text and an image, and whose reply holds audio
    And its captured input and output are the text alone
    When an online evaluation judges the captured input and output
    Then the image is sent with the input and the audio with the output
    And a variable that is not the captured text gets no file added
    And an input and an output with the same text each get their own files only

  @unit
  Scenario: A file that both sides of a trace hold is labelled in both
    Given a trace whose user message and whose reply hold the same picture
    When an online evaluation judges the captured input and output
    Then the picture is sent once and its label is in both texts

  @unit
  Scenario: JSON text nested too deep to write again is read as plain text
    Given JSON text that names a file and is nested thousands of levels deep
    When a judge reads it, with the editor flag on or off
    Then the run is judged

  @unit
  Scenario: JSON text with no file in it is sent as it was written
    Given an output that is JSON text and holds no file
    When a judge reads it
    Then a long number, a trailing zero and the spacing reach the judge unchanged

  @unit
  Scenario: The search for files stays fast on any text
    Given a judged text of 200 KB, such as an address of semicolons
    When its files are looked for
    Then the search reads the text in one pass

  # --- Where media is read from ---

  @unit
  Scenario: A run reads only its own project's files
    Given an output that references a stored file of another project
    When a judge reads it
    Then that file is never opened
    And the run is skipped, naming the output and that the file is not available

  @unit
  Scenario: A public address is fetched behind the deployment's address fence
    Given an output that is the address of an image
    When the address is private, answers with an error, or answers with something else
    Then the run is skipped, naming the output and the reason
    And a public image is read up to the size limit

  @unit
  Scenario: The type an address answers is printed only when it is a plain type name
    Given an output that is a public address
    When the address answers with a type that is not a plain type name
    Then the run is skipped as a type a judge cannot read, and the answer is not repeated

  @unit
  Scenario: A file that was cut short in the trace is never sent
    Given base64 that the trace holds only the start of
    When a judge reads it
    Then no file is sent, and an output that is that file is skipped, naming the reason
    And beside text the result details count it

  @unit
  Scenario: A field that also holds something readable is judged without its unread file
    Given contexts that hold a file that is not available, and a text or an image that is
    When a judge reads them
    Then the run is judged and the result details count the file it did not get

  @unit
  Scenario: A file two fields hold counts as read for both
    Given an input that is one image, and an output that is the same image and a file that is not available
    When a judge reads them
    Then the run is judged and the result details count the file it did not get

  @unit
  Scenario: The skip names the field that is the unread file
    Given an input that mentions a file in a sentence and an output that is that file
    When the file is not available
    Then the run is skipped, naming the output

  # --- Refusals ---

  @unit
  Scenario: Audio of a type no judge reads is skipped by name
    Given an output that is a voice clip that is neither WAV nor MP3
    When a judge reads it
    Then the run is skipped, naming the type, and no model is called

  @unit
  Scenario: A model that cannot read an image refuses by name
    Given a judge model that reads no images
    When the content holds an image
    Then the judge refuses with model_input_unsupported naming the model
    And langevals is never called

  @unit
  Scenario: A model that cannot hear reads the text that stands for the audio
    Given a judge model that reads no audio
    When the content holds an audio clip and its text
    Then the judge reads the text and is told the audio was not sent
    And the result details name the model that cannot read audio
    And the run was judged on text

  @unit
  Scenario: Audio with no text refuses by name
    Given a judge model that reads no audio
    When the content is an audio clip and nothing else
    Then the judge refuses with model_input_unsupported naming the model

  # --- Limits ---

  @unit
  Scenario: A field that is one file over the size limit is skipped by name
    Given an output that is an image larger than the judge's image limit
    When a judge reads it
    Then the run is skipped as too large, naming the output and the limit
    And no model is called

  @unit
  Scenario: Files over the limits beside other content are left out and said so
    Given a readable trace with more files than one judge call takes
    When a judge reads it
    Then the files over the limit are not sent and the text says so where each one was
    And the result details count the files the judge did not get
    And the files sent are never more than 20 MB together

  @unit
  Scenario: Files take room from the text a judge reads
    Given a text that fits the judge's model on its own
    When the call also carries a voice clip that takes most of the model's window
    Then the text is cut to what is left and the clip is sent

  @unit
  Scenario: A call opens a small number of files, read or not
    Given a readable trace that names more than 16 stored files, none of them available
    When a judge reads it
    Then 16 files are asked for and no more
    And the result details count the rest as not opened

  @unit
  Scenario: The files of a call are read within one time limit
    Given a file whose bytes never arrive, or an address whose check never ends
    When a judge reads it
    Then the reading stops at the time limit and the files left are not opened
    And the judge is asked about the rest of the content

  @unit
  Scenario: A caller who stops ends the reading of files
    Given a judge call that is reading a file
    When the caller stops
    Then the file is closed and no other is opened

  # --- What is recorded ---

  @unit
  Scenario: A run records what it was judged on
    Given online evaluations judged on text, on an image, and on audio with an image
    When each run is recorded
    Then its judged on column reads text, image and audio
    And an evaluate API answer carries no such field

  # --- Decision models ---

  @unit
  Scenario: A decision model that reads text only refuses a file by name
    Given a judge on LangWatch Instant or on a decision model that reads text only
    When a field it reads is an image or an audio clip and nothing else
    Then the run is skipped, naming the model and the field
    And no decision model is called

  @unit
  Scenario: A text-only decision model says which files it did not read
    Given a judge on a decision model that reads text only
    When the content holds text and an image
    Then the text is judged as before
    And the result details say the model did not read one image

  @unit
  Scenario: A conversation the prompt does not name is read for files too
    Given a decision judge whose prompt names no variable, and content that is a conversation only
    When the conversation holds an image
    Then the image is handled like one in any other field

  @unit
  Scenario: With the flag off a decision judge reads the text as before
    Given a project with release_online_evaluations_editor off
    When a decision judge reads an output that is an image
    Then the text is judged as it is and the result details say nothing of files

  @unit
  Scenario: A guardrail on a decision model reads an image by the blocking flag
    Given a guardrail call over REST whose output is one image, and a decision model that reads text only
    When release_guardrails_block_unjudged is off, with release_online_evaluations_editor on or off
    Then the text is judged as it is
    And with release_guardrails_block_unjudged on the run is skipped, naming the image

  @unit
  Scenario: A guardrail on a virtual key reads an image as with the editor off
    Given a guardrail on a virtual key whose text is one image
    When it is checked with release_online_evaluations_editor on
    Then it answers as with the flag off, whatever release_guardrails_block_unjudged says
    And a decision model that reads text only judges the text as it is, so the run is not skipped

  @unit
  Scenario: A kept verdict is never reused for a call with files
    Given a monitor whose decision verdicts are kept
    When it judges a text with an image twice
    Then the model is asked both times
    And a text with no file is asked about once

  @unit
  Scenario: Gemini Decision reads the media
    Given a judge on the project's own Gemini Decision model
    When the content holds text and an image
    Then the call carries the text and the image as input parts
    And the run was judged on the image
