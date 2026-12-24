Feature: Bedrock model id cost matching
  As a LangWatch user tracing LLM calls made through AWS Bedrock
  I want spans reporting any spelling of a Bedrock model id
  To resolve the platform's registry pricing for the underlying model
  So that Bedrock traffic is costed without needing a custom cost row per project

  # Background
  #
  # Bedrock identifies models as [<region>.]<vendor>.<model>[-v<N>][:<version>],
  # e.g. eu.anthropic.claude-sonnet-4-6 or anthropic.claude-haiku-4-5-20251001-v1:0.
  # The pricing registry keys models as <vendor>/<model>. Matching strips the
  # Bedrock envelope (region prefix, revision/version suffixes, vendor-dot
  # notation) to land on the registry key.
  #
  # litellm-style clients report the model id WITH a "bedrock/" provider
  # prefix (bedrock/eu.anthropic.claude-sonnet-4-6). That prefix is part of
  # the same envelope and is stripped before normalization, so both spellings
  # of the same model id resolve the same registry entry.

  @unit
  Scenario: A bedrock/-prefixed regional model id resolves registry pricing
    Given the pricing registry has an entry for "anthropic/claude-sonnet-4-6"
    When the cost for model "bedrock/eu.anthropic.claude-sonnet-4-6" is matched
    Then the "anthropic/claude-sonnet-4-6" registry entry is returned

  @unit
  Scenario: A bedrock/-prefixed versioned model id resolves registry pricing
    Given the pricing registry has an entry for "anthropic/claude-haiku-4.5"
    When the cost for model "bedrock/us.anthropic.claude-haiku-4-5-20251001-v1:0" is matched
    Then the "anthropic/claude-haiku-4.5" registry entry is returned

  @unit
  Scenario: A bare regional Bedrock model id keeps resolving registry pricing
    Given the pricing registry has an entry for "anthropic/claude-sonnet-4-6"
    When the cost for model "eu.anthropic.claude-sonnet-4-6" is matched
    Then the "anthropic/claude-sonnet-4-6" registry entry is returned

  @unit
  Scenario: A custom cost regex written against the bedrock/-prefixed spelling still wins
    Given a custom cost whose regex matches "bedrock/eu.anthropic.claude-sonnet-4-6" exactly
    When the cost for model "bedrock/eu.anthropic.claude-sonnet-4-6" is matched
    Then the custom cost entry is returned, not the registry entry

  # An ARN (arn:<partition>:bedrock:<region>:<account>:<type>/<id>) names a
  # model only when its type is foundation-model or inference-profile: the id
  # after the slash is a Bedrock model id like any other. An application
  # inference profile or a provisioned or custom model ARN names no model, so
  # it gets no price rather than a guess. One rule reads ARNs for the price
  # lookup, the model picker and the model's catalogue entry.

  @unit
  Scenario Outline: A Bedrock ARN that names a model costs the same as its plain id
    Given the pricing registry has an entry for "<entry>"
    When the cost for model "<arn>" is matched
    Then the "<entry>" registry entry is returned

    Examples:
      | arn                                                                                                      | entry                       |
      | arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-opus-5-6-v1:0               | anthropic/claude-opus-5-6   |
      | bedrock/arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-opus-5-6-v1:0       | anthropic/claude-opus-5-6   |
      | arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-sonnet-4-5-20250929-v1:0                    | anthropic/claude-sonnet-4-5 |
      | arn:aws-us-gov:bedrock:us-gov-west-1::foundation-model/anthropic.claude-sonnet-4-5-20250929-v1:0         | anthropic/claude-sonnet-4-5 |
      | arn:aws-cn:bedrock:cn-north-1:123456789012:inference-profile/apac.anthropic.claude-sonnet-4-5-20250929-v1:0 | anthropic/claude-sonnet-4-5 |

  @unit
  Scenario: A Bedrock ARN that names no model has no price
    Given the pricing registry
    When the cost for an application inference profile or provisioned model ARN is matched
    Then no registry entry is returned
    And a span with usage on that model is counted as having no price

  @unit
  Scenario: A custom cost rule written on the full ARN still wins
    Given a custom cost whose regex matches an inference profile ARN exactly
    When the cost for that ARN is matched
    Then the custom cost entry is returned, not the registry entry

  @unit
  Scenario: A Bedrock ARN that names a model reads that model's catalogue entry
    Given a served model id that is a Bedrock inference profile ARN
    When its catalogue entry is looked up
    Then it is the entry of the model the ARN names

  @unit
  Scenario: A project's own cost rule on the last part of an ARN still matches
    Given a project cost rule whose regex matches only the id after an ARN's last "/"
    When a span names that application inference profile ARN
    Then the project's rule prices it
    And the pricing registry is still never matched on that part
