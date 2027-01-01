# The code editor (Monaco) is in the evaluator, agent, workflow, analytics, automation, access rule
# and prompt screens. Its files came from an outside server on each visit, so where that server
# refused or could not be reached, every one of them stayed on "Loading...".
#
# Implementation: apps/ui/vite/code-editor-files.ts, apps/ui/src/shell/code-editor-files.ts

Feature: The code editor's files come from the app itself

  @unit
  Scenario: The build carries every file of the code editor
    When the browser bundle is built
    Then each file of the installed editor version is in it, with its workers and languages
    And they sit under "/assets/", in a folder named after the version, so browsers keep them

  @unit
  Scenario: The dev server serves the same files at the same path
    When the dev server is asked for a file of the code editor
    Then it answers that file
    And a path that is not one of them is left to the next handler

  @unit
  Scenario: Every code editor reads its files from the app
    Given the screens load the editor through one shared loader
    When the app boots
    Then the loader points at the app's own path
    And nothing of the editor is downloaded before a screen opens one

  @unit
  Scenario: The page policy lets no style, image or font come from the old server
    When the app's own Content-Security-Policy is built
    Then only script-src lists cdn.jsdelivr.net, for the audio resampler of the voice test

  @e2e
  Scenario: A code editor opens where the outside server cannot be reached
    Given a browser that cannot reach cdn.jsdelivr.net
    When I open the code of an evaluator
    Then the editor opens and takes what I type
