Feature: A settled match is delivered by every follow-up action, once per trace

  A worker with the automation module installed takes an evaluation result in through its own
  peer subscriber, records the match, settles it and delivers it: dataset rows through DatasetApi
  and webhook calls through WebhookApi. Redelivered results land once. These scenarios run the
  whole path in one booted worker over memory stores, with the peers standing in.

  Rule: A failing judge result reaches every follow-up action of its evaluation

    @integration
    Scenario: Every failing trace of a judged evaluation lands in the dataset and calls the webhook once
      Given an online LLM judge with an add to dataset follow-up and a call a webhook follow-up
      When the judge fails three replies, and each result is delivered twice
      Then the dataset holds one row per failing trace with the columns the query selects
      And the webhook is called once per failing trace

  Rule: A label and a failed evaluation condition together select the trace

    @integration
    Scenario: A trace matching a label and a failed evaluation lands as one mapped dataset row
      Given an add to dataset automation on a label and a failed result of an evaluation, with a column mapping
      When a trace with the label and a trace without it arrive, and the evaluation fails on both
      Then the dataset holds one row, for the labelled trace, with the mapped columns
