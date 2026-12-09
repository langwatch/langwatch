Feature: Every evaluator Lambda image starts within the memory its function is given
  As the team that ships the LangEvals evaluators as AWS Lambda functions,
  I want a pull request to fail when an evaluator image no longer starts in its memory,
  so that a dependency bump never ships an image every call to which runs out of memory.

  A Lambda function that runs out of memory while it starts answers no call at all.
  litellm builds its bundled price table when it is imported, so a litellm upgrade
  alone took two evaluators' start-up from 257 MB to 307 MB, over their 256 MB.
  Nothing failed until the image was live. Each evaluator now has a memory budget in
  infra/docker/langevals-lambda-memory.json, the memory its Lambda function is given,
  and every image is started under the AWS Lambda runtime interface emulator with
  exactly that much memory before it can merge. Start-up must leave a sixth of the
  budget free, so the next dependency bump fails here rather than in production.

  # Bound by Go tests in tools/lambdaboot and tools/ciguard (lambdamemory_test.go);
  # langevals-ci.yml runs go run ./cmd/lambdaboot on every evaluator image it builds.

  Rule: An image starts in its budget with room to spare

    @unit
    Scenario: An image that starts well within its budget passes
      Given the openai evaluator has a budget of 512 MB
      And its image starts and answers the health check with a peak of 307 MB
      When the boot check runs
      Then it passes and reports 307 MB of 512 MB

    @unit
    Scenario: An image killed for memory while it starts fails
      Given the openai evaluator has a budget of 256 MB
      And its image is killed for running out of memory before it answers
      When the boot check runs
      Then it fails, naming the evaluator, the budget and the out-of-memory kill

    @unit
    Scenario: An image that starts too close to its budget fails before it runs out
      Given the lingua evaluator has a budget of 1896 MB
      And its image starts and answers the health check with a peak of 1789 MB
      When the boot check runs
      Then it fails, saying the start-up peak leaves less than a sixth of the budget free

    @unit
    Scenario: An image that does not answer the health check fails
      Given the azure evaluator has a budget of 512 MB
      And its image starts but the health check does not answer 200
      When the boot check runs
      Then it fails, quoting what the image answered

  Rule: Every evaluator has a budget

    @unit
    Scenario: Every evaluator image the publish workflow builds has a budget
      Given the evaluators publish-docker-ecr.yml builds a Lambda image for
      When the budgets are read
      Then each of them has a budget of at least 128 MB, and no budget names an evaluator that is not built
      And langevals-ci starts every evaluator that has a budget
