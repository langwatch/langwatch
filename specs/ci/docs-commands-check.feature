Feature: Documented commands and MCP tools match the published packages
  As someone who copies a command or a tool name from a docs page or a skill
  I want it to work with the package on npm today, or to read which version it needs
  So that a page never tells me, or my coding agent, to run something my install does not have

  # Issue #11198. The docs deploy with main, the CLI and the MCP server reach npm
  # later through release-please, so a page can name a command that is on main
  # and not released yet. docscheck holds every `langwatch …` command and every
  # MCP tool name on docs/ pages and skills/ sources against four lists:
  #   sdks/typescript/cli-commands.json            the CLI's own tree, kept by a unit test
  #   sdks/typescript/cli-commands.published.json  the tree of the release on npm
  #   mcp/typescript/tools.json                    the server's own tools, kept by a unit test
  #   mcp/typescript/tools.published.json          the tools of the release on npm
  # After a release, the published list is the release tag's copy of the source list:
  #   git show typescript-sdk@v<version>:sdks/typescript/cli-commands.json, with its version.
  # A list left behind a release could let a page name a command a newer version
  # still lacks, so the nightly reports a list whose version is not the one on npm.
  Background:
    Given docscheck reads the docs pages, the skills sources and the four lists

  @unit
  Scenario: The command list stays the CLI's own
    Given the CLI's command tree as buildProgram registers it
    When the SDK's unit tests run
    Then sdks/typescript/cli-commands.json holds every command, its aliases, flags and arguments
    And a changed command fails the test until the list is written again with -u

  @unit
  Scenario: The tool list stays the MCP server's own
    Given the tools a local MCP server offers
    When the MCP server's unit tests run
    Then mcp/typescript/tools.json holds every tool name
    And an added tool fails the test until the list is written again with -u

  @unit
  Scenario: Commands are read in every form a page writes them
    Given a page writes commands in code spans and fenced blocks, with `$ `, `npx`, `npx -y langwatch@latest`, `run:`, a trailing backslash, a pipe or a shell substitution
    When docscheck reads the page
    Then it reads each command as the CLI would receive it
    And prose outside code is not read as a command

  @unit
  Scenario: A command the CLI does not have is reported
    Given a page writes `langwatch me`
    When docscheck runs
    Then it reports the command with the page and line

  @unit
  Scenario: A flag the command does not have is reported
    Given a page writes `langwatch trace search --period 7d`
    When docscheck runs
    Then it reports `--period` as a flag `trace search` does not have

  @unit
  Scenario: A command on main but not on npm needs a line naming its version
    Given `langwatch monitor results` is in the CLI's tree but not in the published one
    And `platform_get_monitor_results` is in the server's tools but not in the published ones
    When a page writes them with no version line over them
    Then docscheck reports each as not in the version on npm
    And the remedy is a line such as "needs `langwatch` 3.6.0 or later"

  @unit
  Scenario: A line naming a later version covers the commands under it
    Given a section says "needs `langwatch` 3.6.0 or later" and "`@langwatch/mcp-server` 3.6.0 or later"
    When the section writes the unreleased command and tool
    Then docscheck raises no finding

  @unit
  Scenario: A line naming the published version or older does not cover it
    Given a line says "needs `langwatch` 3.5.0 or later" and 3.5.0 is the published version
    When the section writes a command 3.5.0 does not have
    Then docscheck reports it and names the line's version

  @unit
  Scenario: A version line ends at the next heading
    Given a version line inside a section
    When the next section writes an unreleased command
    Then docscheck reports it

  @unit
  Scenario: A version line above the first heading covers the whole page
    Given a version line under the page title, before its first section
    When any section writes an unreleased command
    Then docscheck raises no finding

  @unit
  Scenario: Aliases, default subcommands, placeholders and wrappers read as the CLI reads them
    Given a page writes `langwatch vk ls`, `langwatch query "SELECT 1"`, `langwatch <command> --help` and `langwatch claude --project acme`
    When docscheck runs
    Then it raises no finding, because the CLI runs each of them
    And a wrapper's own flags are not checked, because it passes them to the tool

  @unit
  Scenario: An MCP tool the server does not have is reported
    Given a page names `platform_check_everything` in code
    When docscheck runs
    Then it reports the tool name

  @unit
  Scenario: The check reads the pages, the skills and the lists
    Given a docs tree, a skill source, a compiled skill copy and the four lists
    When docscheck runs on it
    Then it reports an unreleased command on a page, passes it under a version line, and does not read the compiled copy

  @integration
  Scenario: A published list left behind a release is reported
    Given npm has a newer `langwatch` or `@langwatch/mcp-server` than a published list says
    When the nightly runs
    Then its published-lists job fails and names the list and both versions
