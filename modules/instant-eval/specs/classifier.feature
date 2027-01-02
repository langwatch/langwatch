Feature: The Instant Evals classifier interface — one judged question, priced and rate limited

  As the platform
  I want one interface between a judged column and whichever model answers it
  So that the eval functions can be swapped onto a different judge without touching LangWatchQL

  Issue: Instant Evals, PR 2b. ADR-136 (amended).

  The shape:
  - `InstantEvalClassifier` takes a text and a list of questions and answers one verdict per
    question. It publishes its own `limits` (state tokens, total tokens, category options)
    and its own `pricing`, so the callers above it hold no provider constant.
  - The shipped implementation calls TypeSafe Jev with LangWatch's own key, never a
    customer key. A deployment with no key gets the null implementation, which answers
    every question as skipped rather than failing the query.
  - Requests are metered by a Redis token bucket shared by every pod, because the quota
    belongs to the platform's key and not to a process. The bucket holds input tokens,
    not requests: the classifier's ceiling is token-bound, and a classification takes
    the tokens it is about to send, text and questions together. A second bucket per
    tenant is one project's share of the deployment's rate, so one large run cannot
    hold every other project's query behind it.

  Background:
    Given a deployment configured with a classifier key

  # ---------------------------------------------------------------------------
  # Questions and answers
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Each question kind is sent in the shape the classifier names it
    Given a boolean, a score and a category question over one text
    When they are sent
    Then the boolean is sent as a noul question
    And the score is sent as a score question whose levels are the values of its range
    And the category is sent as a choice question whose options carry their descriptions
    And all three travel in one request, keyed by question id

  @unit
  Scenario: A boolean question with criteria carries what counts as yes and what does not
    Given a boolean question with two criteria
    When it is sent
    Then the request names the yes criterion and the no criterion

  @unit
  Scenario: A boolean verdict is a probability, and passing is the probability against the threshold
    Given a classifier answering a probability of 0.72
    When the verdict is read at a threshold of 0.7
    Then the verdict reports the probability 0.72 and passed

  @unit
  Scenario: A score verdict is the probability-weighted mean of its levels
    Given a classifier answering level probabilities of 0.06, 0.63, 0.3, 0.01 and 0 over the range one to five
    When the verdict is read
    Then the score is 2.26

  @unit
  Scenario: A category option without a description is sent with its name as the description
    Given a category question with an option that has no description
    When the question is put on the wire
    Then the option's name stands in for the description, so no host refuses the question

  @unit
  Scenario: A category verdict is the most likely option and its probability
    Given a classifier answering a distribution over three options
    When the verdict is read
    Then the label is the most likely option
    And the full distribution is kept

  @unit
  Scenario: Answers are matched to questions by id rather than by order
    Given a classifier that answers in a different order than it was asked
    When the verdicts are read
    Then each verdict belongs to the question that asked it

  # ---------------------------------------------------------------------------
  # The token budget
  # ---------------------------------------------------------------------------

  @unit
  Scenario: The text budget is what is left of the state cap after the questions
    Given three questions estimated at 400 tokens
    When the text budget is computed
    Then it is the state cap less the questions and less the reserve

  @unit
  Scenario: A text past its budget is cut rather than refused
    Given a text estimated at twice its budget
    When it is prepared for the classifier
    Then it is cut to the budget on a character boundary
    And the cut keeps the text's opening and its ending, with a marker naming what was left out
    And the verdict records that the text was cut

  # Judged text measured 2.0 to 3.3 bytes per input token against the live
  # API (JSON-heavy traces densest, markdown transcripts 2.4 to 2.7). Cut at
  # four, or at the 2.7 average used for pricing, a dense text is refused as
  # too large; cut at 2.0, a transcript loses a fifth of the window it fits.
  @unit
  Scenario: A text is cut at the densest ratio judged text has shown
    Given a JSON-heavy text longer than its budget
    When it is prepared for the classifier
    Then its length in bytes is at most the budget times the densest measured bytes per token

  @unit
  Scenario: A transcript is fitted at the ratio transcripts measure
    Given a markdown transcript that fits the window at the transcript ratio but not at the densest one
    When it is prepared for the classifier
    Then it is sent whole and not marked truncated
    And a transcript longer than that is cut at the transcript ratio

  @unit @regression
  Scenario: A long transcript that tokenises densely is judged on the first send
    Given a long support transcript with tool calls, at the densest measured bytes per token
    When it is judged
    Then one request is sent
    And the verdict comes back with the row marked truncated

  @unit
  Scenario: A question list that leaves no room for text is refused before it is sent
    Given questions that alone exceed the state cap
    When the text budget is computed
    Then it is refused rather than sent with an empty text

  # ---------------------------------------------------------------------------
  # Pricing
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Cost is the input tokens at the published rate, and output is free
    Given a response reporting one million input tokens and two hundred thousand output tokens
    When the cost is computed
    Then it is the published rate for one million tokens

  @unit
  Scenario: The customer price carries the platform markup
    Given a classifier cost
    When the price is computed
    Then it is the cost times the markup
    And a routed judgement's cost is the sum of what its calls cost, with or without input tokens

  # ---------------------------------------------------------------------------
  # Transport, retries and refusals
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A rate-limited request waits the interval the classifier asked for
    Given a classifier answering 429 with a Retry-After of two seconds, then answering
    When a question is asked
    Then the second attempt is made after two seconds
    And the verdict comes back

  @unit
  Scenario: A Retry-After longer than the cap waits the cap instead
    Given a classifier answering 429 with a Retry-After of five minutes
    When a question is asked
    Then the wait is capped

  @unit
  Scenario: A failing request backs off longer on each attempt
    Given a classifier answering 500 with no Retry-After to every attempt
    When a question is asked
    Then the waits between the five attempts are one, two, four and eight seconds
    And the row is skipped with the failed reason

  @unit @regression
  Scenario: An answer whose body cannot be read is retried like a failed send
    Given a classifier answering 200 with a body that is not JSON, or whose body is cut off
    When a question is asked
    Then the send is tried again after the usual backoff
    And if no attempt is readable the row is skipped with the failed reason, never a parser error

  @unit
  Scenario: A 200 whose usage was lost is told to the caller, once per send
    Given a caller that asks to be told when a usage is lost
    When a send is answered 200 and its body is cut off, unreadable, stopped mid-read or names no input tokens
    Then the caller is told once for that send, whether the call then answers, is skipped or throws
    And a readable answer, and a send that failed without one, tell it nothing

  @unit
  Scenario: A request gives up after the fifth attempt
    Given a classifier answering 429 to every attempt
    When a question is asked
    Then five attempts are made
    And the row is skipped with the rate-limited reason

  @unit @regression
  Scenario: A classifier failing on every send stops being sent to until a probe is answered
    Given a classifier answering 500 to every send
    When sixteen sends in a row have failed
    Then later attempts send nothing until a probe is due, ten seconds on
    And each attempt still waits the usual backoff
    And its text is skipped with the failed reason

  @unit
  Scenario: An answered probe lets every text be sent again
    Given a classifier that has stopped being sent to after sixteen failed sends
    When ten seconds have passed and the one probe sent is answered
    Then the next text is sent and its verdict comes back

  @unit
  Scenario: A probe refused as too large lets every text be sent again
    Given a classifier that has stopped being sent to after sixteen failed sends
    When ten seconds have passed and the one probe sent is refused as too large
    Then the cut text is sent and its verdict comes back
    And the next text is sent and its verdict comes back

  @unit
  Scenario: A cancelled probe does not stop the next one
    Given a classifier that has stopped being sent to after sixteen failed sends
    When the one probe sent is cancelled before it is answered
    Then another probe is sent once ten more seconds have passed
    And a send that began before the probe never frees it early

  @unit @regression
  Scenario: A text held behind a slow probe is sent once the probe is answered
    Given a classifier that has stopped being sent to after sixteen failed sends
    And a probe that takes longer to answer than a text's five attempts take
    When another text is held back while that probe is unanswered
    Then its held-back turns spend none of its attempts
    And it is sent and its verdict comes back once the probe is answered

  @unit @regression
  Scenario: A text held behind a probe that never settles still gives up
    Given a classifier that has stopped being sent to after sixteen failed sends
    And a probe still unanswered after four minutes
    When another text is held back
    Then each held-back turn spends one of its attempts again

  @unit
  Scenario: Sends that do not count toward the breaker never stop sends
    Given a classifier answering 500 to every send
    When a caller with its own short deadline, such as the sign-up screening, has seen more than sixteen sends in a row fail
    Then every later text from any caller is still sent
    And while the breaker is open for other reasons, that caller's texts are held back like any other

  @unit
  Scenario: Rate limits and permanent refusals never stop sends
    Given a classifier answering 429, 529 or 401 to every send
    When more than sixteen sends in a row have been refused
    Then every later text is still sent

  @unit
  Scenario: One text failing on every attempt does not stop the others
    Given a classifier answering 500 to all five attempts for one text
    When the next text is classified
    Then it is sent and its verdict comes back

  @unit
  Scenario: A text the classifier refuses as too large is cut once and retried
    Given a classifier refusing the text as past its token cap, then answering
    When a question is asked
    Then the text is sent again at no more than three quarters of its length, keeping its opening and its ending
    And the verdict comes back

  @unit @regression
  Scenario: The too-large retry cuts enough for a text denser than any measured
    Given a long transcript that tokenises denser than the densest measured ratio
    And a classifier that refuses any state past its token cap
    When it is judged
    Then the retry is cut to the budget at a ratio below any measured
    And the verdict comes back instead of a too-large skip

  @unit
  Scenario: A text refused twice as too large is skipped rather than cut again
    Given a classifier refusing the text as past its token cap twice
    When a question is asked
    Then the row is skipped with the input-too-large reason

  @unit
  Scenario: A refusal that is not retryable is not retried
    Given a classifier answering 401
    When a question is asked
    Then one attempt is made
    And the failure is reported as the classifier being unavailable

  @unit
  Scenario: The null classifier answers every question as skipped
    Given a deployment with no classifier key
    When a question is asked
    Then every verdict is skipped
    And nothing is sent over the network

  # ---------------------------------------------------------------------------
  # The global limiter
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A classification takes its estimated tokens from one bucket shared by every pod
    Given a global bucket refilling at three hundred thousand tokens a second
    And a classification estimated at four thousand two hundred tokens
    And the estimate measures the text with the classifier's own bytes-per-token ratio, the same one the price uses, plus the questions
    When it takes its tokens
    Then the global bucket is debited by four thousand two hundred
    And the tenant's own bucket is debited by the same amount
    And both are debited in one atomic call, or neither is

  @unit
  Scenario: An empty bucket refills at the configured token rate
    Given a global bucket drained by two tenants
    When a third asks for thirty thousand tokens
    Then it waits about a tenth of a second at three hundred thousand a second
    And the wait is what makes the tokens available

  @unit
  Scenario: A tenant that has spent its share waits while another tenant does not
    Given a tenant that has drained its own bucket
    When another tenant asks for tokens
    Then the other tenant is granted them immediately
    And the first tenant waits for its own bucket to refill

  @unit
  Scenario: The bucket never fills past its capacity
    Given an idle bucket
    When a long time passes
    Then at most its capacity is available

  @integration @regression
  Scenario: Pods whose clocks disagree still share one token rate
    Given two pods whose clocks are twenty milliseconds apart, taking from one bucket in turn
    When they take tokens for one second
    Then the bucket grants one second of its refill, as it does for pods whose clocks agree
    And a pod whose clock is behind never moves the bucket's last refill back in time

  @integration @regression
  Scenario: A pod whose clock is behind waits until the bucket can grant it
    Given a bucket drained by a pod whose clock is twenty milliseconds ahead
    When a pod whose clock is behind asks for ten tokens
    Then its wait covers both the gap between the two clocks and the refill it needs
    And asking again after that wait is granted

  @unit
  Scenario: Both buckets share one Redis Cluster hash tag
    Given a classification taking its tokens
    When the two bucket keys are handed to Redis
    Then both carry the same hash tag
    And one atomic call may take from both on a cluster

  @unit
  Scenario: A Redis that cannot be reached falls back to a local token rate
    Given Redis refusing every call
    When tokens are asked for
    Then they are granted at the local fallback rate
    And the query still runs

  # ---------------------------------------------------------------------------
  # Cutting a conversation that arrives without a budget of its own
  # ---------------------------------------------------------------------------

  @unit
  Scenario: An unbounded conversation past the judge's state cap is cut to the budget and marked truncated
    Given a conversation far longer than the classifier's state cap
    When it is judged
    Then it is cut to what the questions leave of the state
    And the verdict comes back with the row marked truncated
    And the row is judged rather than skipped

  @unit
  Scenario: A conversation inside the judge's state cap is sent whole and not marked truncated
    Given a conversation smaller than the classifier's state cap
    When it is judged
    Then the whole conversation is sent
    And the row is not marked truncated

  @unit
  Scenario: A judgement read from a cut text carries the size before and after the cut
    Given a text cut to the budget, or cut again after the judge refused it as too large
    When the judge answers
    Then the judgement carries the size of the caller's text and of the last text sent, in estimated tokens
    And a text sent whole, or skipped, carries no such size

  # ---------------------------------------------------------------------------
  # The memory judge: a development stand-in chosen by configuration
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A deployment that names the memory classifier judges with the deterministic stand-in
    Given INSTANT_EVAL_CLASSIFIER is "memory" outside production
    When the judge is chosen
    Then the memory judge is chosen, whether or not the deployment holds a key

  @unit
  Scenario: The memory judge answers every question the same way for the same text
    Given a boolean, a score and a category question over one text
    When the memory judge answers them twice
    Then each question gets one verdict of its own kind, inside its range or options
    And both answers are identical
    And the input tokens are the request's estimate, so the run's spend is recorded

  @unit
  Scenario: A production process refuses to boot on the memory judge
    Given INSTANT_EVAL_CLASSIFIER is "memory" and NODE_ENV is "production"
    When the judge is chosen
    Then it is refused with instant_eval_memory_judge_in_production
