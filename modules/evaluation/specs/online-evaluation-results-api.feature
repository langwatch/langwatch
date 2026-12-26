Feature: Online evaluation results over the API
  As a developer working from a terminal or a coding agent
  I want to read what my online evaluations answered with an API key
  So that I can see how they do and find what failed without opening the page

  Background:
    Given a project with the online evaluations editor on

  Rule: The API reads what the Results tab reads

    The routes call the same reads as the page, under the same editor flag, window
    and row limits. A window is the last days, seven unless named, or a start and
    an end in epoch milliseconds. Every route asks for evaluations:view.

    @integration
    Scenario: The API answers the last seven days of every online evaluation
      Given two online evaluations, one of them with results this week
      When a key reads GET /api/v1/monitors/results/summary
      Then each evaluation is answered with its runs, result and cost
      And the evaluation without results reads zero runs

    @integration
    Scenario: The API answers one evaluation's results over the days asked for
      Given an evaluation with a result two days ago and one twenty days ago
      When a key reads its results for 7 days, then for 30 days
      Then the first answer counts one result and the second counts two

    @integration
    Scenario: The API lists an evaluation's latest results
      Given an evaluation with a passed result, a failed one and one that ended with an error
      When a key reads its latest results
      Then the three are listed newest first, each with its trace and verdict

    @integration
    Scenario: The API lists only the results that failed
      Given an evaluation with a passed result, a failed one and one that ended with an error
      When a key reads its latest results with failed set
      Then only the failed one and the one with the error are listed

    @integration
    Scenario: The API answers a batch evaluation's windows
      Given a batch evaluation with one recorded window
      When a key reads GET /api/v1/monitors/:id/batches
      Then the window is answered with its status and counts

    @integration
    Scenario: The API answers a topic evaluation's topics
      Given a topic evaluation that put two items in one topic and one in another
      When a key reads GET /api/v1/monitors/:id/topics
      Then the topics are answered largest first with their share

    @integration
    Scenario: The results routes need permission to view evaluations
      Given a key without evaluations:view
      When it reads any of the results routes
      Then the request is refused with 403

    @integration
    Scenario: A window that cannot be read is refused with what to change
      When a key asks for 500 days, for days together with a start, for an end before the start or for a time after 2299
      Then the request is refused with 422 and the reason names what to change

    @integration
    Scenario: The results of an evaluation the project does not have are not found
      When a key reads the results of an id the project does not have
      Then the request is refused with 404

    @integration
    Scenario: The API refuses results while the editor is off
      Given a project with the online evaluations editor off
      When a key reads the results
      Then the request is refused with 403 and says results are not enabled

    @unit
    Scenario: Times keep their size in a generated client
      When the results routes are published in the OpenAPI document
      Then every time in epoch milliseconds is a 64-bit integer

  Rule: A key reads what it may see, and is told what is hidden

    Details, error text, failure reasons and skip reasons quote what was judged, so
    they follow the rule the page uses for them. A failed batch's error follows it too. A project key reads captured
    content as the project's privacy rules let that key, an access token as its
    person. Counts, verdicts, scores, labels and topic names stay, as on the page.

    @integration
    Scenario: A key that may not read captured content is told the text is hidden
      Given an evaluation with a result that failed with an error
      And a key the project's captured content is hidden from
      When it reads the results and the latest results
      Then the failed result is counted and its verdict is listed
      And no failure reason or error text is answered
      And both answers say the content is hidden

    @integration
    Scenario: A key that may not read captured content reads a failed batch without its error
      Given a batch evaluation whose last window failed with an error
      And a key the project's captured content is hidden from
      When it reads GET /api/v1/monitors/:id/batches
      Then the window is answered with its status and counts, without the error text
      And the answer says the content is hidden

    @integration
    Scenario: The summary of every evaluation says what the key may not see
      Given an evaluation that skipped everything it ran
      And a key without cost:view that the project's captured content is hidden from
      When it reads GET /api/v1/monitors/results/summary
      Then the skipped run is counted, without its cost and without the skip reason
      And the answer says that the cost and the content are hidden

    @integration
    Scenario: A key without cost:view reads no cost and is told so
      Given an evaluation whose runs recorded a cost
      And a key without cost:view
      When it reads the results
      Then every cost is null and the answer says the cost is hidden

    @unit
    Scenario: A key reads results as itself, an access token as its person
      Given a project API key, a legacy project key and a person's access token
      When each reads results
      Then the API key is asked for by its own id
      And the legacy key is asked for as the project's key
      And the access token is asked for as its person
