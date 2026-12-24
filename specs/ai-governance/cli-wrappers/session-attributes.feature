Feature: Custom session attributes from the coding agent hooks
  A tool that delivers messages into a coding agent session (Kanban Code
  conversations, the Laze plugin) tells LangWatch where each turn came from, so
  the session's cost can be split by it.

  Two ways in. Pull: the Claude Code plugin runs on every prompt and asks the
  executables in ~/.langwatch/attribute-providers/ (LANGWATCH_ATTRIBUTE_PROVIDERS_DIR
  moves it). The file name is the namespace; each reads the hook payload on stdin,
  has two seconds, and prints a JSON object. Push: `langwatch ingest attributes
  key=value ...` declares a set at once, for a hand-over that is not a prompt.
  Either way the set replaces the one before it, from that moment on. The CLI
  keeps no state: every declaration is posted, timed at its turn.

  Keys are <namespace>.<name> in lowercase, at most 64 chars and 16 keys, outside
  the langwatch, session, vcs, gen_ai, user and other reserved namespaces. Values
  are strings of at most 200 chars. Values shaped like credentials are dropped.

  @unit
  Scenario: A prompt's attributes come from every installed provider
    Given a kanban provider and a laze provider are installed
    When a prompt is submitted
    Then each provider reads the hook payload
    And one record carries their merged attributes, timed at the prompt

  @unit
  Scenario: A provider cannot declare outside its own namespace
    Given the kanban provider prints laze.channel, langwatch.session.name and a token
    When a prompt is submitted
    Then only its kanban keys without secrets are declared

  @unit
  Scenario: Every prompt declares its set
    Given two prompts in a row from the same conversation
    Then the set is posted for each, and the server keeps them by time

  @unit
  Scenario: A prompt no provider recognises clears the set
    Given the last prompt declared a conversation
    When a prompt typed in the terminal is submitted
    Then an empty set is declared

  @unit
  Scenario: No providers, no cost
    Given no provider is installed
    When a prompt is submitted
    Then the plugin starts no CLI and nothing is posted

  @unit
  Scenario: A tool declares attributes for a hand-over that is not a prompt
    Given the Laze plugin hands the session a channel message through a Stop hook
    When it runs langwatch ingest attributes laze.channel=general
    Then the set is posted for the session in CLAUDE_CODE_SESSION_ID
