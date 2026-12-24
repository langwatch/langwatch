Feature: An LLM judge reads the images and audio it is asked about
  As a LangWatch user
  I want an LLM judge to look at the image and listen to the audio in a trace
  So that its verdict is about what my agent received and answered

  While a project has release_online_evaluations_editor on, an LLM judge gets the images and audio
  of the content it reads as parts of its request, next to the text (ADR-238 decision 9). They come
  from a stored file, a data URI or a public address. The text names each one by a label. A judge
  that cannot read one says so by name, and is never asked as if it were not there. Decision
  models read text only, except Gemini Decision.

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

  # --- Refusals ---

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
  Scenario: Gemini Decision reads the media
    Given a judge on the project's own Gemini Decision model
    When the content holds text and an image
    Then the call carries the text and the image as input parts
    And the run was judged on the image
