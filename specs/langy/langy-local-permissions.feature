Feature: The CLI decides what Langy may run on the developer's machine
  As a developer who shared my folder with Langy
  I want read-only work and ordinary git to run on their own and anything else to ask me first
  So that Langy is fast where it is safe and never surprises me where it is not

  # The CLI is the trust boundary. It holds the folder root, the read-only
  # allowlist, the grants I gave this session and the skip state. The chat
  # card and the terminal are both ways to get my answer, and the first
  # answer wins; the server only relays it. The one thing the server gates
  # is the skip toggle, on the model that runs the conversation
  # (specs/settings/model-provider-skip-permissions.feature).
  #
  # The read-only set is fixed and decided by parsing the command, never by
  # the model. Every precedent that used a blocklist, or trusted the model's
  # own opinion of a command, was bypassed. See dev/docs/adr/129-langy-local-control.md.
  #
  # Git is the one family that writes and still runs with no card: the folder
  # is my own checkout, the commits carry my own git identity, and Langy works
  # on a langy/* branch of it. The destructive forms are parsed out of that and
  # still ask.

  Background:
    Given my local folder is connected to a Langy conversation

  Rule: Read-only work, edits and ordinary git in the folder run without asking

    @unit
    Scenario: Reading, listing and searching never ask
      When Langy reads a file, lists a directory, finds files or searches text inside the folder
      Then the call runs at once
      And no permission card is rendered

    @unit
    Scenario: A read-only shell command runs at once
      When Langy runs a command from the read-only set, such as a git status or a version check
      Then the command runs at once
      And no permission card is rendered

    @unit
    Scenario: Listing the git worktrees runs at once
      When Langy runs "git worktree list"
      Then the command runs at once
      And no permission card is rendered
      And removing a worktree with force still asks

    @unit
    Scenario: Git work in the folder runs without asking
      When Langy stages, commits, branches, fetches, pulls, pushes, merges, rebases, stashes, tags, cherry-picks or reverts in the folder
      Then the command runs at once
      And no permission card is rendered
      And a chain of those commands runs the same way
      And a path outside the folder, a redirect or a substitution is still judged on its own
      And an option that is not named for the subcommand still asks

    @unit
    Scenario: Destructive git forms still ask
      When Langy runs a git command that discards work, rewrites history the remote already has, or changes git outside the folder
      Then the command asks for permission
      And the reason says which of those it does
      And a session grant for that form covers the form and not the whole subcommand
      And a git subcommand the policy does not know asks as well

    # The first thing the code-changes skill runs is a status, the remote list
    # and a lookup of where origin's HEAD points, ending in true so a missing
    # remote does not fail the chain. It was announced as a change to the
    # repository and spent a card.
    @unit
    Scenario: A git chain that only reads runs at once
      When Langy runs git status, the remote listing and a symbolic-ref lookup chained with true
      Then the chain runs at once
      And no permission card is rendered
      And a git command that moves a reference or sets a config value still asks, as a change to the repository

    @unit
    Scenario: Editing a file inside the folder runs at once
      When Langy writes or edits a file inside the folder
      Then the change is applied at once
      And no permission card is rendered

    @unit
    Scenario: A compound command is judged by its strictest part
      When Langy runs a read-only command chained with one that is not
      Then the whole command asks for permission

    @unit
    Scenario: The GitHub CLI sign-in check runs at once
      When Langy asks the GitHub CLI whether it is signed in, or for its version
      Then the command runs at once
      And every other GitHub CLI command still asks

    @unit
    Scenario: A read-only command with a write flag or a redirect asks
      When Langy runs a find with an exec flag, or a listing redirected into a file
      Then the command asks for permission

    @unit
    Scenario: Only a bare command name can be read-only
      When Langy runs a read-only command by its path instead of its name
      Then the command asks for permission

    # What runs without a card is read from the words the command line
    # carries. A word the shell fills in when it runs is not one of them.
    @unit
    Scenario: A word the shell fills in when it runs asks
      When Langy runs a command with a variable, a brace list, a $'...' quote, a tilde with a user name, or an unquoted here-document that fills in a value
      Then the command asks for permission
      And the reason says what it does is not known before it runs
      And the same text in single quotes, or in a here-document with a plain quoted delimiter, is read as it is written
      And a word that starts with a wildcard asks for git and for a read-only command that has options which write or run a program, while ./*.ts runs
      And wc -l *.ts, du -sh *.log and ls *.py still run

    # Only a command whose whole text fits a small plain grammar runs without a
    # card, read in one pass. See dev/docs/adr/129-langy-local-control.md.
    @unit
    Scenario: A line is read where bash ends it
      When Langy runs a command outside the plain forms, such as an unquoted or unusual here-document delimiter, a here-string, a comment, a lone ampersand, a subshell, or a quoted string holding a dollar, a backquote or a nested quote
      Then the command asks for permission, under a session grant too
      And the reason says it uses shell syntax outside the plain forms that run without asking
      And a here-document with a plain quoted delimiter, a line continued with a backslash after a space, an output copy such as 2>&1, brackets or letters outside ASCII inside a path, and printf with a leading dash still run
      And 2>&1 is read as one redirect, so a session grant never covers a word after it
      And after the refusals, a line over 4,000 characters, 50 parts, 50 wildcards or 5,000 matches of its wildcards asks at once under any grant, and skip mode runs it
      And a card frame cuts text longer than the platform takes and says how many characters are not shown, while the terminal prints the whole line

    # Git runs without a card by subcommand and by option: each subcommand names
    # the options it runs with, so an option git adds later asks until it is named.
    @unit
    Scenario: A git option that is not named for its subcommand asks
      When Langy runs an ordinary git subcommand or a read-only command with an option that is not named for it, a shortened long option, a --no- form that is not itself on the list, a bundle of short options with a letter that is not a listed flag, a git option before the subcommand that is not named, or a value starting with a dash where git takes a value
      Then the command asks for permission
      And the session grant names the destructive form, the exact set of options that are not named and a repository in a folder together, and the card says each of them, so a grant missing one of them asks
      And git config reads its options only up to the first operand
      And git commit -F with a file in the folder, git stash list --format and git shortlog -sn still run at once
      And a value joined to an option runs at once, except for tree, which asks when the value holds a letter

    @unit
    Scenario: Setting a git config value asks and reading one runs
      When Langy sets, adds, unsets or edits a git config value in the folder
      Then the command asks for permission, as a change to the repository
      And reading a value, listing the values or showing where a value comes from runs at once

    @unit
    Scenario: A read-only command with an option that runs a program or writes asks
      When Langy runs printf with -v, sort with a compress program or a temporary directory, tree writing its HTML pages, or file compiling a magic file
      Then the command asks for permission
      And an option that reads a list of file names from a file asks as well

    # A command that runs without a card uses this machine's programs and reads
    # the folder's files as they are when it is decided.
    @unit
    Scenario: A command without a card uses the machine's own programs
      Given the PATH names a directory of the folder, such as node_modules/.bin
      When Langy runs a command that needs no card
      Then the command finds its programs outside the folder
      And a command I answered on the card finds them the way my own shell does
      And asking the version or the place of a program the folder provides asks for permission
      And pnpm, yarn and cargo ask for their version too, because the folder chooses which one answers
      And a command whose program, as the PATH finds it, is a link to a file in the folder asks for permission, env itself included

    @unit
    Scenario: A wildcard that can lead outside the folder asks
      When Langy reads files with a wildcard the rules cannot follow to its end
      Then the command asks for permission
      And a wildcard with a match that leads outside the folder is refused in every mode, as that path is
      And a wildcard whose matches are all inside the folder runs at once
      And a segment that starts with a dot is also tried against the current and the parent folder, for git operands too
      And a ? matches one character or one byte, a name that cannot be read as text asks, and a segment with more than three stars asks

    @unit
    Scenario: A file a git command on the same line may replace asks
      When Langy reads a file on the same line as a git command that is not one that never changes a file, before it, after it or piped with it
      Then the command asks for permission
      And a read beside git status, log, show, diff, rev-parse, ls-files, ls-remote, branch --list, tag --list, stash list, stash show or remote -v still runs at once

    @unit
    Scenario: Reading whole folders or ignored files through git or diff asks
      When Langy runs diff on anything but two written paths that are plain files, runs git diff where git finds no work tree or after a step that changes the folder, gives git diff two existing paths of which one is a folder or a wildcard the shell expands in any word, adds or stashes ignored files, or shows a secret file kept in git
      Then the command asks for permission
      And diff of two files, stashing untracked files and showing any other file in git run at once

    @unit
    Scenario: Printing text and reading the date run at once
      When Langy runs a printf without a written format that only prints, or a date that sets the clock
      Then the command asks for permission
      And printf with a written format, and date with a format, run at once

    @unit
    Scenario: A commit message file is judged like any file Langy reads
      When Langy commits with a message file that may hold secrets, or a wildcard that could match one
      Then the command asks for permission
      And a message file that resolves outside the folder is refused
      And any other message file in the folder runs at once

    @unit
    Scenario: Writing under the git directory asks
      When Langy writes or edits a file under .git, by that path in any letter case or through a link that resolves there
      Then the write asks for permission
      And a write inside a bare repository kept in the folder asks as well
      And reading a file there runs as before, except the config, which may hold secrets
      And a git command that names a path under .git asks as well
      And git mv, git worktree add and a git command that changes files with a wildcard always ask
      And the session grant names the git directory when a wildcard matches a path in it
      And a fetch from a bare repository kept in the folder names the folder, not a write in its git directory
      And writing .gitattributes, .gitignore or a file under .husky runs at once

    # A hook is a program the folder holds, and an edit runs without a card.
    # Turning hooks off at the invocation keeps ordinary git cardless in a
    # repository that has them. See dev/docs/adr/129-langy-local-control.md.
    @unit
    Scenario: Git that runs without a card leaves the repository's hooks and layout alone
      When a git command runs without a card
      Then it runs with the repository's hooks turned off
      And a folder laid out as a bare repository is not read as one unless git is pointed at it
      And an ext:: remote is refused
      And a repository kept in a folder of this machine is not reached, whatever name the remote has, and a remote url written as a wildcard asks as such a folder
      And a command I answered on the card runs the way my own git runs it
      And so does every run a session grant covers, and every command while permission checks are off, a plain commit included
      And a command started in the background keeps the hooks turned off

    @unit
    Scenario: A command that runs without a card says which repository hooks it left out
      Given the repository has a pre-commit hook installed
      When a commit runs without a card
      Then the terminal and the result Langy reads say, in one sentence, that git ran without the pre-commit hook
      And the sentence names the hooks of the continue, amend, staged restore and worktree add forms, and leaves out what --no-verify and --ff-only never run
      And when a checkout earlier in the command may have brought in hooks it says so, also when the command stops early
      And a command that reads git settings is told they are the ones Langy set
      And a commit I answered on the card runs the hook and carries no such sentence

  Rule: Anything else asks in the chat, and the answer resumes the same turn

    @integration
    Scenario: A command outside the read-only set renders a permission card
      When Langy runs the project's type check
      Then the tool waits
      And a permission card reads the machine, the folder and the exact command
      And the card offers allow once, allow this pattern for the session and deny
      And the terminal reads that Langy asked for permission in the panel

    @integration
    Scenario: The card shows the whole command, wrapped
      Given a permission card for a command chain longer than the card is wide
      Then the card shows every character of the command, wrapped onto more lines
      And no part of it is left off the side of the card

    @integration
    Scenario: The session grant button names every pattern the click covers
      Given a permission card for a chain that installs and then runs the project's checks
      Then the session grant button names the pattern of every part the answer covers
      And it never names only the first part of the chain

    @integration
    Scenario: A pattern grant names the pattern it covers on the settled card
      Given I allowed a pattern for the session
      Then the settled card names the pattern the grant covers
      And a card allowed once reads that I allowed the command once
      And a denied card reads that I denied the command
      And no settled card reads only that I answered it

    @integration
    Scenario: The card names the time limit the command runs under
      Given a permission card for a command that runs with a time limit
      Then the card says after how long the command is stopped

    @integration
    Scenario: Allowing once runs the command and returns its output
      Given a permission card for the type check
      When I allow it once
      Then the command runs
      And Langy receives the output in the same turn
      And the card reads allowed

    @unit
    Scenario: A progress display is read as its last line, not every redraw
      Given a command that redraws one line while it works
      When Langy receives its output
      Then only the last state of that line is kept
      And the result of the command is not cut to make room for the redraws

    @integration
    Scenario: A session grant silences the next matching command
      Given I allowed the package manager pattern for this session
      When Langy runs another command with the same package manager
      Then the command runs without a card

    @unit
    Scenario: A command chain is split into its segments
      When Langy runs a chain that stages, commits, pushes, checks and opens a pull request
      Then one permission card asks about the whole chain
      And the card lists every segment of the chain with the pattern that segment would grant
      And a segment that runs on its own is marked as such

    # A script fed to python through a here-document was split at every line
    # break, so the card listed each line of the script as a segment and the
    # session grant offered one pattern per line.
    @unit
    Scenario: A here-document is one command
      When Langy runs a program that reads its script from a here-document
      Then one permission card asks about one segment, the program and its first argument
      And the session grant names that one pattern, not a line of the script
      And the reason says it runs a program that is not read-only

    @unit
    Scenario: A pattern grant covers exactly the segments the card named
      Given I allowed the patterns of a chain that checks, force pushes and opens a pull request
      When Langy runs another chain whose segments are all covered
      Then the chain runs without a card
      And a chain with one segment outside those patterns asks again

    @unit
    Scenario: The reason says what the command changes
      When a command asks for permission
      Then the reason is one sentence naming what it changes, such as writing files, discarding work in the repository, rewriting history on the remote, reaching the network, installing packages or running the project's own checks
      And the reason does not quote the command back

    @unit
    Scenario: A grant follows the command name and its first argument
      Given I allowed a package manager command for this session
      When Langy runs it with the same first argument
      Then the command runs without a card
      And the same command with a different first argument still asks
      And a shell or interpreter that gets code on its line or from its input is allowed only as that exact command, its input included, and a wider grant never covers it
      And when any part of a line is allowed only as that exact command, the session grant holds that exact line alone, with no pattern for its other parts
      And a shell or interpreter counts anywhere with a code option or lone dash before its own first operand, and with fed input only as the command or behind a program that runs a command, so a search that names a program keeps its session grant

    @unit
    Scenario: Interpreter aliases share one grant
      Given I allowed a python command for this session
      When Langy runs the same command written as python3
      Then the command runs without a card
      And both spellings of the interpreter spend the same grant
      And the pattern names the program and its first argument

    @integration
    Scenario: Denying returns a pushback Langy acts on
      Given a permission card for a command that removes files
      When I deny it
      Then the tool result reads that I denied the command
      And Langy does not run the command again in that turn

    @integration
    Scenario: A card left unanswered expires and Langy ends its turn in words
      Given a permission card no one answers
      When the wait passes its budget
      Then the tool result reads that no answer arrived
      And Langy ends the turn saying what it needs from me
      And the card reads expired

    @integration
    Scenario: A late answer to an expired card does nothing
      Given an expired permission card
      When I allow it after the turn ended
      Then no command runs
      And the card explains that the next message will ask again

    @integration
    Scenario: The answered card is recorded, so a reload shows the same outcome
      Given I answered a permission card
      When the conversation is reloaded
      Then the card renders locked with my answer marked

    @unit
    Scenario: My answer settles the card before the record catches up
      Given a permission card rendered from the durable record alone
      When I answer it
      Then the card reads answered at once
      And a replay of the live stream does not put it back to waiting

    @unit
    Scenario: A card that was already answered says which answer closed it
      When I answer a card that someone already answered
      Then the refusal says it was already answered, and with which answer
      And it does not say Langy stopped waiting

    @unit
    Scenario: Every card of the conversation is on screen again after a reload
      Given a finished conversation where I allowed, denied and let one expire
      When I reopen it
      Then each card is on screen with the answer it ended on
      And a pattern grant names the pattern it covered

    @unit
    Scenario: A card raised before this tab was watching still appears
      Given Langy raised a permission card on a turn this browser did not start
      When the panel opens on that conversation
      Then the card is on screen, waiting for my answer
      And answering it there releases the command the same way

    @integration
    Scenario: A grant lives with the session, not with the conversation
      Given I allowed a pattern for this session
      When the CLI exits and a new share starts for the same conversation
      Then the pattern asks again

  Rule: The card and the terminal both answer, and the first answer wins

    # The developer is already looking at the terminal when the ask arrives, so
    # asking them to reach for the browser costs them the flow they came for.
    # Both places answer the same ask, and the ask settles once.

    @integration
    Scenario: An answer given in the terminal settles the card
      Given a permission card for a command I answer in my terminal
      When the command line reports the answer
      Then the card stops asking and reads answered
      And the record says the answer came from the terminal

    @integration
    Scenario: The ask keeps the first answer it was given
      Given a permission card I answered in the panel
      When the terminal reports an answer for the same command afterwards
      Then the card keeps the answer I gave in the panel
      And the later answer changes nothing

    @integration
    Scenario: The settled card says the answer came from the terminal
      Given a card answered in the terminal with a session grant
      Then the card reads that it was answered in the terminal
      And it names the pattern the grant covers

    @unit
    Scenario: The answer place travels with the card to every tab
      Given a card answered in the terminal
      When another tab reads the conversation record
      Then that card also reads answered in the terminal
      And a card answered in the panel names no terminal

    @unit
    Scenario: The panel names the terminal while the ask is open there too
      Given a conversation with a connected local folder
      And a card waiting for an answer
      Then the waiting line reads that I can answer on the card above or in the terminal
      And the composer reads the same
      And a conversation with no shared folder reads only about the card

    @integration
    Scenario: The panel learns about a terminal answer at once
      Given a card waiting for an answer
      When the command line reports the answer the developer gave in the terminal
      Then the settled card reaches the live stream before the durable record is written

    # A tab that did not start the turn has no live stream to read, so the only
    # thing that moves its cards is the freshness signal. That signal is
    # published only once the conversation projection has reached the event, and
    # the projection skipped the two card events, so it never reached them: the
    # signal for a raised or an answered card was retried until it was dropped.
    # The card then waited for the next event the projection did read, which is
    # the command finishing, so a card answered in the terminal kept its buttons
    # for as long as the command ran.
    @integration
    Scenario: A card that was answered while a long command runs still settles
      Given a card raised on a turn this browser did not start
      When the developer answers it in the terminal and the command runs on
      Then the conversation projection reaches the answer straight away
      And the freshness signal for the answer is published

    @unit
    Scenario: Every event of the conversation moves its projection forward
      Given the events the conversation pipeline processes
      Then the conversation state projection reads every one of them
      And the ones it does not fold still move its cursor

    @integration
    Scenario: A click on a card the terminal already answered answers nothing
      Given a card that the terminal answered while it was still on screen
      When I click one of its buttons
      Then the answer is refused
      And the card reads that it was answered in the terminal
      And no failure is shown on the card

  Rule: A card sits where it happened, and never after the answer

    # Every card of the conversation was drawn below the whole transcript, so a
    # finished run ended on a settled permission card: the panel scrolled to
    # the bottom and the last thing on screen was a command, with the answer
    # that closed the turn sitting above it and off screen.
    @integration
    Scenario: A finished turn ends on its answer, not on a card
      Given a turn that raised a permission card and then answered
      When the turn has settled
      Then the card is shown above the message that closed the turn
      And that answer is the last thing in the turn

    @integration
    Scenario: A card waiting for me stays at the live edge
      Given a turn that is still running with a card on screen
      Then the card is shown below the transcript, beside the working line

  Rule: Some things are refused in every mode, with a pushback the model can act on

    @unit
    Scenario: A path outside the folder is refused
      When Langy reads, edits or lists a path outside the folder, by a relative parent path, an absolute path, a home path or a symlink that resolves outside
      Then the call is refused
      And the pushback names the folder that is allowed
      And a link that cannot be followed is refused the same way when its text leads outside and the step opens it
      And a step that keeps a link as it is, like ls, stat or git, keeps its answer for such a link
      And a link that cannot be followed is judged by the place it leads to, so it is never answered more loosely than that place written directly
      And a write through a link that loops or cannot be read is refused, and a read of it asks
      And the words of a simple brace list are judged like the words written out
      And a write goes to the place that was decided on, and is refused when that place changed since
      And a call allowed on a card is judged again before it runs: refused when it would now be refused, or when it would now ask another question or reach another place, so Langy asks again
      And a link's text is followed step by step, a link before a parent step included
      And a second reading of a word refuses only when it is, or goes through, a link in the folder that leads outside: a value stuck to an option, a key and value part, a piece of a range or brace list, every word of the command line inside a command or process substitution or backquotes (nested ones too, up to eight deep), an output operand, a file a sed or awk script writes and a file git opens
      And a word whose second readings hold no such link keeps the answer it had before
      And a command line inside a substitution that asks for administrator rights is refused, as on a plain line
      And every word a brace list or a range writes out, up to 1000, is judged before any refusal; a longer list is refused when its folder holds a link that leads outside
      And a command that keeps a link as it is keeps its answer for a wildcard, unless it is told to open a file or follows links
      And every command judges a match that goes through a link or a parent step before its last step, or ends in a slash
      And git keeps a link as it is, except in a file it opens itself and in its path variables
      And a wildcard with a parent step is followed like any other, from where the folder really is

    @unit
    Scenario: A command that changes directory outside the folder is refused
      When Langy runs a command that changes into a directory outside the folder, or names one with a directory flag
      Then the command is refused
      And the pushback names the folder that is allowed

    @unit
    Scenario: A git or GitHub CLI word is not judged a path
      When Langy runs "git remote -v && git symbolic-ref --short HEAD"
      Then the subcommand, the option flags and the reference are read as the command's own words
      And the command is not refused for leaving the folder
      And a git argument that carries a path separator is still checked
      And the argument of a directory flag is still checked
      And every word after the end-of-options marker is still checked

    @unit
    Scenario: A quoted string a command prints is not judged a path
      When Langy prints a quoted string with printf or echo
      Then the quoted string is read as text and not as a path
      And the command is not refused for leaving the folder
      And a quoted path given to a command that reads files is still checked
      And the target of a redirect is still checked

    @unit
    Scenario: A redirect into /dev/null is not a path outside the folder
      When Langy runs a command that sends output to /dev/null or reads input from it, as in "git status 2>/dev/null", ">/dev/null", "&>/dev/null" or "</dev/null"
      Then the command is not refused for leaving the folder
      And a redirect to any other path outside the folder is still refused
      And /dev/null given to a command as an argument, not as a redirect, is still checked as a path

    @unit
    Scenario: The script of sed or awk and the pattern of grep are not judged paths
      When Langy runs "sed -n '/HEAD branch/s/.*: //p'", an awk program or a grep pattern that starts with a slash
      Then the script or pattern is read as the command's own words
      And the command is not refused for leaving the folder
      And every file the command is given, including a sed or grep script file, is still checked
      And when an option gives the script or pattern (-e, -f, --regexp=), no operand is read as one
      And a redirect target is always checked as a path, except /dev/null

    @unit
    Scenario: A refusal names the argument it judged a path
      When a command is refused for naming a path outside the folder
      Then the refusal names the argument it read as a path
      And it says where that argument points
      And it names the folder that is allowed

    @unit
    Scenario: Privilege escalation is refused
      When Langy runs a command with sudo, su or doas
      Then the command is refused
      And the pushback says the folder is shared without administrator rights

    @unit
    Scenario: A secret file asks even for a read
      When Langy reads an environment file, a private key or a credentials file inside the folder
      Then a permission card is rendered
      And the card says the file may hold secrets
      And the name counts in any letter case, and through a wildcard that matches it
      And a link counts by the file behind it, a link that cannot be followed or read asks, a command that follows links while it walks a folder asks, a search leaves such files out, a word after -- counts as a path, and a read that prints a file after a folder change other than one plain cd asks

    @unit
    Scenario: The credentials write says it writes
      When Langy asks to write LangWatch credentials into the app's env file
      Then the terminal card's heading says Langy wants to write a file
      And the reason says the file is not written without an answer

    @unit
    Scenario: A committed example environment file is not a secret
      When Langy reads an environment file with an example, sample, template or dist suffix
      Then the read runs at once
      And no permission card is rendered

    @integration
    Scenario: Langy explains a refusal instead of retrying it
      When a local call is refused
      Then Langy tells me what it needed and why it could not
      And Langy does not retry the same path or command

  Rule: Skipping permission checks is one explicit choice, gated by the model

    @integration
    Scenario: The skip choice is offered on the permission card
      Given a permission card
      And the conversation runs on a model allowed to skip
      Then the card offers to skip all permission checks for this session
      And the offer says I accept the risk

    @integration
    Scenario: Skipping records my consent and stops the cards
      Given a permission card
      When I choose to skip all permission checks for this session
      Then the switch shows my choice from the first click and keeps it
      And a refused choice puts the switch back and says why
      And the choice is recorded in the conversation
      And the terminal reads that permission checks are off for this session
      And later commands run without a card

    @unit
    Scenario: Skipping never lifts the folder boundary or the privilege rule
      Given permission checks are off for this session
      When Langy runs a command outside the folder or with sudo
      Then the command is still refused

    @integration
    Scenario: A model outside the allowed list cannot skip
      Given a permission card
      And the conversation runs on a model that is not allowed to skip
      Then the skip choice is disabled
      And its tooltip says the model is not allowed and points at the provider settings
      And a request to skip from outside the card is refused with the same reason

    @integration
    Scenario: Changing the model ends the skip
      Given permission checks are off for this session
      When the conversation switches to a model that is not allowed to skip
      Then the next command asks again

  # ADR-232 removes shared chats (decision 12, Decided, built once a second product owner confirms
  # it) and proposes keeping folders out of team conversations (decision 14, Proposed); the folder
  # rule is "A team conversation connects no local folder" in specs/langy/team-conversation.feature.
  Rule: A shared folder answers only to the owner of its conversation

    # A conversation shared with the project is readable by a teammate. The
    # folder behind it sits on the owner's machine, so reading is all a
    # teammate gets.

    @integration
    Scenario: A teammate reading a shared conversation cannot act on its folder
      Given a teammate shared their conversation with the project
      And their folder is connected with a permission card waiting
      When I answer the card, switch the permission checks off, close the folder or ask for the folder again
      Then the platform answers that the conversation was not found
      And the card, the policy, the folder and the terminal's requests are untouched

    # The worker's routes take a Langy key. A worker only ever runs a turn for
    # the owner, so a key that names a teammate's conversation is not a worker
    # doing its job.
    @unit
    Scenario: A key never reaches the folder of a teammate's shared conversation
      Given a teammate shared their conversation with the project
      When a Langy key of mine names that conversation to open a request, run a call or read a card
      Then the platform answers that the conversation was not found
      And the answer is the one a conversation that does not exist gets

    @integration
    Scenario: A teammate reading a shared conversation still sees its folder state
      Given a teammate shared their conversation with the project
      And their folder is connected
      When I open the conversation
      Then the panel reads the folder as connected
