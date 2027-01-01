Feature: Exact checks run on the code engine

  As a team that checks its agent's answers with fixed rules
  I want those checks to keep giving the same verdicts
  So that my evaluations and guardrails need no change when langevals goes away

  ADR-287. `langevals/exact_match`, `langevals/basic`, `langevals/competitor_blocklist`,
  `langevals/valid_format`, `ragas/context_precision`, `ragas/context_recall` and
  `ragas/context_f1` keep their type, settings and results. Each is a short Python program
  written from its settings. Our own process answers exact match, plain basic rules, the
  competitor blocklist and the context checks, with the program's own verdict. The code sandbox of
  the NLP service runs the others, guardrails included. No other service answers one (ADR-292).

  Rule: our own process answers the checks it can judge as their program does

    @unit
    Scenario: A check answered in our process starts no code
      Given an exact match, basic rules that only look for text, or a context check
      When it runs from an evaluation, a guardrail or a streamed chunk
      Then it has its verdict, and the code engine is not asked
      And a code evaluator that holds the same program is answered the same way

    @unit
    Scenario: Every path that judges answers these checks in our process
      Given an exact match, a rule that looks for text, or code that is the exact match program
      When it runs from the queue, the evaluate API, a guardrail, Test it or a backtest
      Then the verdict is the program's own, and neither the code runner nor langevals is called
      And an online evaluation of an earlier release, with no saved evaluator, is answered so too

    @unit
    Scenario: An exact match answered in our process has the program's own verdict
      Given texts that Python and JavaScript read differently, as numbers, JSON or letters
      When each pair is judged by our process and by the Python program, for every setting
      Then the verdict, the score and the details are the same

    @unit
    Scenario: Basic rules answered in our process have the program's own verdict
      Given rules that look for text, and patterns that are only words, or words with | between
      When each text is judged by our process and by the Python program
      Then the verdict, the score and the details are the same

    @unit
    Scenario: A competitor blocklist answered in our process has the program's own verdict
      Given names in Latin letters, with pattern characters and accents in some of them
      When each text is judged by our process and by the Python program
      Then the verdict, the score and the details are the same
      And so they are for every character Python reads as the other case of a letter, such as the Turkish dotless i

    @unit
    Scenario: A competitor blocklist our process cannot judge as Python does runs in the sandbox
      Given a name in another alphabet, an empty name or no names
      Or a search that could take over 20 ms, such as many names or one long name on a long text
      When our process is asked for the verdict
      Then it leaves the check to the sandbox

    @unit
    Scenario: A context check answered in our process has the recorded verdict
      Given the recorded cases of context precision, recall and F1, for every distance measure
      When our process compares the contexts
      Then the score and the details are the ones langevals gave
      And five contexts of 1,500 characters on each side are answered in our process
      And a very small precision is written as Python writes it, such as 9.999999999e-05

    @unit
    Scenario: Contexts that take long to compare run in the sandbox
      Given long contexts, very many of them, or one with half of a character
      When a context check runs
      Then the sandbox runs the program

    @unit
    Scenario: A context check too large for our process is left at once
      Given very many short or empty contexts, or long ones with many different characters
      When our process works out what comparing them takes
      Then it stops counting at its limit, before it compares or stores anything
      And a long text with many different characters is still compared with a short one

    @unit
    Scenario: A pattern a member wrote runs in the sandbox
      Given a basic rule with a regular expression
      When our process reaches that rule
      Then the sandbox runs the whole check
      And a plain rule that fails before it is reached is answered in our process

    @unit
    Scenario: A check with very many rules, or a slow search, runs in the sandbox
      Given basic rules that look for text
      When there are more than 200 rules, or looking for all of them could take over 20 ms
      Then the sandbox runs the whole check, so one check never holds our process for long
      And 200 short rules on a text of 5,000 characters are answered in our process

    @unit
    Scenario: A pair our process cannot judge as Python does runs in the sandbox
      Given a very long text, JSON nested very deep, a number too large, or half of a character
      When our process is asked for the verdict
      Then it leaves the check to the sandbox

    @unit
    Scenario: A check with changed code runs in the sandbox
      Given a code evaluator that holds the program of an exact match, basic rules or a context check
      When a member changes any of its code, or the name or type of an input it reads
      Then the sandbox runs their code
      And our process answers it again once the change is undone

    @unit
    Scenario: The other exact checks run in the sandbox
      When a format check runs, or a context check on long texts
      Then our process leaves it to the sandbox

  Rule: the code engine answers, with nothing for the customer to set up

    @unit
    Scenario: An exact check runs on the code engine under its stored type
      Given an evaluation that runs an exact check our process does not answer
      When it judges an answer
      Then the code engine runs the program for those settings, and langevals is not called
      And the verdict and the score are the evaluation's result

    @unit
    Scenario: An exact check carries no key and no project secret into the sandbox
      When an exact check runs on the code engine
      Then its run is not traced, holds no API key and no project secret
      And the code is stopped after 30 seconds

    @unit
    Scenario: An answer that is empty is skipped by the format check
      When "langevals/valid_format" runs on an empty answer
      Then the evaluation is skipped with "Output is empty"
      And no code runs

    @unit
    Scenario: Values that are not text reach the program as the text langevals reads
      Given the answer is the number 42 and the expected answer is true
      When "langevals/exact_match" runs
      Then the program reads "42" and "true"

    @unit
    Scenario: Contexts reach the program as the list of texts langevals reads
      Given retrieved contexts that are RAG chunks and expected contexts that are texts
      When "ragas/context_precision", "ragas/context_recall" or "ragas/context_f1" runs
      Then the program reads two lists of texts, with empty contexts left out
      And a missing list is refused with its field named, and no code runs

    @unit
    Scenario: An exact match with no text to compare is refused
      Given an answer or an expected answer that is missing or null
      When "langevals/exact_match" runs
      Then the evaluation stops with the missing field named, and no code runs
      And an empty text is compared, since it is a value

    @unit
    Scenario: The other checks read a missing text as empty
      Given a trace with no input and no output
      When "langevals/basic" or "langevals/competitor_blocklist" runs
      Then the program reads empty texts, as langevals did

  Rule: the verdicts are langevals' own

    @unit
    Scenario: Each recorded langevals verdict has the program that gave the same one
      Given the cases of langevals' own tests, and more at the edges, with langevals' answers
      When the program for each case is written from its settings
      Then a program that needs only Python gives that answer again
      And a program that needs a library is the one recorded beside that answer

    @unit
    Scenario: Long contexts are judged within a guardrail's time
      Given 20 retrieved and 10 expected contexts of 20,000 characters, none of them alike
      When a context check compares them
      Then it has its score within 8 seconds

    @unit
    Scenario: A setting with quotes, line breaks or code in it stays text
      Given a rule whose value is a quote, a line break and a line of Python
      When the program is written
      Then the value is one string in it, and the program runs only the check

  Rule: a guardrail runs as code too, and never passes unjudged

    @unit
    Scenario: A guardrail runs on the code engine within its own time
      Given a guardrail on a request, on a response, or on an API call
      When it runs an exact check
      Then the code engine runs the program, and langevals is not called
      And the code is stopped after 10 seconds

    @unit
    Scenario: A guardrail answers while its project's function is being updated
      Given a deployment that gives each project its own NLP function, beside one shared NLP service
      And a project whose function is being created or updated
      When a guardrail of that project runs an exact check
      Then the shared service runs the program and the guardrail has its verdict
      And the project's function is not asked

    @unit
    Scenario: A guardrail the shared service does not take runs on the project's function
      Given a shared NLP service that is down or has no room for the run
      When a guardrail runs an exact check
      Then the project's own function runs the program
      And the log names the project and why, and never the texts

    @unit
    Scenario: Customer code never runs on the shared service
      Given a program LangWatch wrote, the texts it reads and its time limit
      When it is sent to the shared service
      Then the run is built from them alone: one block of code, no key and no project secret

    @unit
    Scenario: A guardrail whose check got no answer follows its failure mode
      Given a gateway guardrail that runs an exact check
      When the check is stopped at its time limit, or the code engine has no room for it
      Then the check gives no verdict, and langevals is not called
      And a guardrail that fails closed answers a retryable 503, not a block
      And one that fails open lets the call through, listed as failed open
      And the log names the project, the guardrail and why, and never the texts

    @integration
    Scenario: A guardrail call does not start a timed-out check again
      Given a guardrail call that runs an exact check
      When the check is stopped at its time limit
      Then the call answers with passed false, and the check ran once

    @integration
    Scenario: A guardrail call whose check found no room in the sandbox does not pass
      Given a project whose guardrail calls fail closed (ADR-282)
      When a guardrail call runs an exact check, and the code engine has no room for it
      Then the call answers 200 with passed false and a code

    @integration
    Scenario: A guardrail call whose check cannot run on this server does not pass
      Given a project with release_online_evaluations_editor on, or off
      And no usable NLP service, code blocks switched off, no Python, no library, or a refused setting
      When a guardrail call over the evaluate API runs an exact check
      Then the call answers 200 with passed false
      And its hint says what is missing, and the evaluation is stored with that text

    @integration
    Scenario: A guardrail on a code evaluator or a workflow that cannot run blocks
      Given a project with release_online_evaluations_editor off
      When a guardrail call runs a code evaluator or a workflow this server cannot run
      Then the call answers passed false, and its hint says what is missing
      And one that ran and failed still answers passed true

  Rule: a check that cannot run says why

    @unit
    Scenario: The type and the settings of an exact check decide whether it judges chunks
      Given a gateway guardrail on the chunks of a streamed answer
      When it runs text rules, a pattern of only words, or a competitor blocklist in Latin letters
      Then it judges each chunk in our process, whatever the chunk says
      But any other pattern, a format, contexts, a name in another alphabet, more than 200 rules or a slow search need the sandbox
      And such a guardrail judges the whole answer, which the gateway holds (ADR-295)

    @unit
    Scenario: A streamed chunk is judged in our process, or gets no verdict
      Given a gateway that still sends chunks to a check whose settings now need the sandbox
      When the check runs on a chunk
      Then it is an error that says to run the guardrail after the model call, and no code starts
      And the gateway lets the chunk through and names the guardrail as failed open

    @unit
    Scenario: A server that cannot run the program says what it misses
      Given no NLP service, or one whose host name does not resolve
      Or code blocks switched off, no Python, or a sandbox without the library
      When an exact check runs
      Then the evaluation is an error that names what the server misses
      And the log names the project, the check and why, and never the texts

    @unit
    Scenario: A code evaluator or a workflow this server cannot run says what is missing
      Given no NLP service, one whose host name does not resolve, code switched off, or no Python
      When a code evaluator or a workflow evaluator runs
      Then the evaluation is an error that names what the server misses

    @unit
    Scenario: An NLP service that is only down fails the run
      Given an NLP service whose host name resolves and that refuses the connection
      When an exact check or a code evaluator runs
      Then the run failed, as before, and nothing says that the server has no NLP service
      And a queued exact check whose host name does not resolve is tried again first

    @unit
    Scenario: Settings the check does not accept are an error that says so
      Given an exact check saved with a setting its catalogue entry refuses
      When it runs
      Then the evaluation is an error that says to correct the settings, and no code runs

    @unit
    Scenario: A failure of the code engine fails the evaluation
      When the code engine times out, cannot be reached or answers with a failure
      Then the evaluation fails with an evaluator error
      And one that cannot be reached, or has no room for the run, is marked to be tried again

    @unit
    Scenario: An exact check that gets no turn in the sandbox is tried again
      Given the NLP service already runs as much code at once as it may
      When a queued exact check gets no turn in time, inside its retry window
      Then the evaluation fails with an error marked to be tried again after 5 seconds
      And langevals is not called

    @unit
    Scenario: A text too large for the code engine is skipped
      When the code engine refuses a run because its texts are too large
      Then the evaluation is skipped as too large, as langevals skips it

    @unit
    Scenario: Code that raises is an error with Python's message
      Given a rule whose regular expression does not compile
      When "langevals/basic" runs
      Then the evaluation is an error that carries Python's message

  Rule: SQL Query Equivalence is not an exact check

    @unit
    Scenario: A trace with no table schemas is skipped by SQL Query Equivalence
      Given an online evaluation that maps expected contexts for "ragas/sql_query_equivalence"
      And a trace that has none
      When the trace is evaluated
      Then it is skipped with "This trace has no expected contexts, so the evaluator skipped it"
