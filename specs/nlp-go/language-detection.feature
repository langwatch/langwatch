Feature: The NLP engine answers the language detection evaluator

  `lingua/language_detection` runs inside nlpgo with a copy of lingua-go that carries the small
  language models (ADR-281). It answers what langevals answers for the same evaluator: the same
  settings, results and messages, one result for each entry sent.

  Rule: The answer is the one langevals gives

    @unit
    Scenario: The input and the output are in the same language
      Given an English question with an English answer
      When the engine checks that the input matches the output
      Then the result passes with a score of 1 and the label "EN"
      And its details name the languages detected in the input and in the output
      And its raw response lists each language with its confidence, likeliest first

    @unit
    Scenario: The output is in another language than the input
      Given a short Hindi question with a German answer
      When the engine checks that the input matches the output
      Then the result fails with the label of the input's language
      And its score is the number of languages detected in both texts together

    @unit
    Scenario: The output is in the expected language
      Given a French answer
      When the engine checks that the output is in French
      Then the result passes, whatever the input says
      And it fails when the expected language is German

    @unit
    Scenario: Both the shared language and the expected language are checked
      Given an English question with an English answer
      When the engine checks that the input matches the output, with French expected
      Then the result fails and its details name the expected language

  Rule: A text the engine cannot be sure about is skipped

    @unit
    Scenario: A text under the minimum number of words is skipped
      When the engine checks a text whose estimated length is under the words the settings ask for
      Then the result is skipped and says which text was too short
      And a short input is only looked at when it is compared with the output

    @unit
    Scenario: A text in no language is skipped
      Given an answer of numbers only
      When the engine checks it
      Then the result is skipped and names the confidence it had to pass

    @unit
    Scenario: A text the first look knows nothing about gets a second look
      Given a short text whose three-letter groups match no language
      When the engine checks it
      Then it is read once more by its shorter letter groups
      And a long text that matches nothing there either is skipped, not read forever

  Rule: A long text cannot hold the engine

    @unit
    Scenario: Only the start of a long text is read
      Given a French text of over 100 KB with a longer German text after it
      When the engine checks it
      Then the language detected is French
      And the minimum number of words is still counted over the whole text

    @unit
    Scenario: A check stops when its caller leaves
      When the caller leaves before a text is read, or between the output and the input
      Then the texts that are left are not read

    @unit
    Scenario: Long texts checked at the same time get the answer each gets alone
      Given a text long enough that its score in every language is too small for a plain number
      When the engine checks it several times at the same time
      Then each result has the verdict, the languages and the confidence the text gets on its own

  Rule: The verdicts stay the ones that were compared with langevals

    @unit
    Scenario: The compared texts keep their verdicts
      Given the 1,110 texts compared with langevals before the move
      When the engine checks each of them
      Then each verdict is the recorded one
      And every verdict on the held-out texts is the one langevals gives

  Rule: The route is internal and refuses what it cannot read

    @unit
    Scenario: The language detection route needs the internal secret
      Given the engine is configured with an internal secret
      When a caller posts to the language detection route without it
      Then the response status is 401

    @unit
    Scenario: Settings the evaluator does not know are refused
      When a caller posts an unknown check, language or number
      Then the response status is 400
      And the response names the setting and what it takes, never the value it held
      And the log says only that the request was refused
      And neither the response nor the log carries the texts
