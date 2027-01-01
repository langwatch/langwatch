Feature: `langwatch langy --share-control` shares this folder with a Langy session
  As a developer at my own machine
  I want one command that gives the Langy conversation I am in control of this folder
  So that Langy makes the change here, with my toolchain, and I keep the last word

  # The CLI signs in with the device session, finds the control request the
  # conversation recorded, and asks me to approve in the terminal. From then
  # on it executes the calls Langy makes with its local tools and applies
  # the permission rules of specs/langy/langy-local-permissions.feature.
  # A bare `langwatch langy` does the same today. The tunnel of ADR-098 is
  # `langwatch agent tunnel`. See dev/docs/adr/129-langy-local-control.md.

  Rule: The request is approved in the terminal

    @unit
    Scenario: The command signs in when there is no session
      Given no device session on this machine
      And no personal key in LANGWATCH_API_KEY
      When I run "langwatch langy --share-control"
      Then the CLI prints "No login on this machine yet. Signing in first."
      And the CLI runs the device login right away
      And continues to the request list with the new login's key

    # The sign-in is a step of sharing the folder. The AI tools, the model
    # providers and the budgets belong to `langwatch login`.
    @unit
    Scenario: The sign-in inside the command prints only what signing in needs
      Given no device session on this machine
      When I run "langwatch langy --share-control" and approve the login in the browser
      Then the CLI prints the address to open and the code to enter
      And the CLI prints who I am logged in as
      And the CLI prints no login header, no AI tools, no model providers, no budgets and no dashboard line

    # The login on this machine is who I am, so it answers first, whatever
    # key the folder's .env carries.
    @unit
    Scenario: The login answers before a project key found in the folder
      Given a device session on this machine
      And the folder's .env carries the project's key
      When I run "langwatch langy --share-control"
      Then the request list is read with my login's key
      And no login flow runs

    # `langwatch login --project` writes a personal key into the folder's .env,
    # and a personal key belongs to me. With no usable login, that key answers,
    # so a request waiting for me just works without a second sign-in.
    @unit
    Scenario: A personal key in the environment answers when there is no login
      Given no device session on this machine, or one that cannot be used
      And LANGWATCH_API_KEY holds my personal key for "ACME Shop", in the shell or in the folder's .env
      When I run "langwatch langy --share-control"
      Then the CLI prints "Using the personal key in LANGWATCH_API_KEY on project ACME Shop, since this machine has no device login."
      And the request list is read with that key, naming its project
      And no login flow runs
      And no line prints the key's value

    # A project key acts as the project, not as a person, so it cannot find or
    # approve a request Langy made to me. The format tells an old project key;
    # for a new key only LangWatch knows, so its request list is the check.
    @unit
    Scenario: A project key in the environment never stands in for the login
      Given no device session on this machine
      And LANGWATCH_API_KEY holds a project key, in the shell or in the folder's .env
      When I run "langwatch langy --share-control"
      Then the CLI prints one line saying why LANGWATCH_API_KEY cannot answer Langy's request
      And the CLI runs the device login right away
      And continues to the request list with the new login's key
      And no line prints the key's value

    # A timeout, a dropped connection, a 408, a 429 or a 5xx says nothing about
    # the key, so it is not reported as LangWatch refusing it. The check gives up in time.
    @unit
    Scenario: A key LangWatch could not be asked about gives way to the login
      Given no device session on this machine
      And LANGWATCH_API_KEY holds a personal key, in the shell or in the folder's .env
      And LangWatch does not answer the check, or answers it with a timeout, a rate limit or a server error
      When I run "langwatch langy --share-control"
      Then the CLI prints one line saying LangWatch could not be reached to check LANGWATCH_API_KEY
      And the CLI runs the device login right away
      And no line prints the key's value

    # A login the server refuses, one that holds no login key, or one whose
    # key the platform answers with a 401 cannot act as me.
    @unit
    Scenario: A login that cannot be used signs in again
      Given a device session on this machine that cannot be used
      And the folder's .env carries the project's key
      When I run "langwatch langy --share-control"
      Then the CLI prints "The login on this machine can no longer be used. Signing in again."
      And the CLI runs the device login right away
      And continues to the request list with the new login's key

    # The key in the folder is what Langy set up for the app's own tracing,
    # and every other command still reads it exactly as before.
    @unit
    Scenario: The folder's .env is left as it is
      Given the folder's .env carries the project's key
      When I run "langwatch langy --share-control", with or without a sign-in
      Then the folder's .env holds the same bytes as before
      And LANGWATCH_API_KEY in the environment is the same as before

    @unit
    Scenario: A sign-in that leaves no usable login ends with what to run
      Given no device session on this machine
      And the device login fails or leaves no login key
      When I run "langwatch langy --share-control"
      Then the command ends with "Could not sign you in, so this folder is not shared. Run `langwatch login --device`, then run `langwatch langy --share-control` again."
      And no request list is read

    @unit
    Scenario: A sign-in refused for an untrusted certificate names the certificate fix
      Given no device session on this machine
      And the device login fails because the server's TLS certificate is not trusted
      When I run "langwatch langy --share-control"
      Then the command ends with the certificate error and NODE_EXTRA_CA_CERTS=~/.portless/ca.pem
      And it does not ask me to run a second command

    # LANGWATCH_ENDPOINT decides which LangWatch a command talks to, and a
    # folder's .env can set it. My login key opens everything I can reach, so
    # it goes to the address that issued it and to no other, whoever wrote
    # the folder's .env. Replacing the login on my machine is my call.
    @unit
    Scenario: The login's key is never sent to another address than its own
      Given a device session on this machine made against one LangWatch address
      And LANGWATCH_ENDPOINT, in the shell or in the folder's .env, names another address
      When I run "langwatch langy --share-control"
      Then no request carries the login's key to that other address
      And the command ends naming both addresses and what to run to sign in to the other one
      And the login on this machine is left as it is

    @unit
    Scenario: Two spellings of one address are the same address
      Given a device session on this machine made against "https://app.acme.test"
      And LANGWATCH_ENDPOINT is "https://APP.acme.test/"
      When I run "langwatch langy --share-control"
      Then the command uses the login as it is

    # A request is addressed to me and answered on its own project, so the
    # line says who I am, not which project the login reads by default.
    @unit
    Scenario: The command names the login it uses
      Given a device session on this machine as Riley at ACME
      When I run "langwatch langy --share-control"
      Then the CLI prints "Using your login as Riley at ACME."
      And no line mentions a project, an API key or a --project flag

    @unit
    Scenario: An open request is shown with the conversation and the folder
      Given a Langy conversation recorded a control request for me
      When I run "langwatch langy --share-control" in my project folder
      Then the terminal reads the conversation title, the project and the folder it would share
      And offers Approve and Cancel

    @unit
    Scenario: Approving connects and prints where to follow along
      Given an open request shown in the terminal
      When I approve it
      Then the CLI connects the folder to the conversation
      And prints the link to the conversation
      And prints that permission questions are answered here or on the card in LangWatch

    @unit
    Scenario: The request is asked in the same box as a permission question
      Given an open request shown in the terminal
      Then the box heading names the folder
      And the conversation title, the project and the folder read inside it
      And the first option shares the folder and is selected
      And the second option cancels the request
      When I confirm the first option
      Then the box is erased and one notice says the folder is shared

    @unit
    Scenario: A refusal with several tips prints as sentences
      Given the platform refuses a request with two tips
      When the command prints the refusal
      Then each tip ends with a full stop before the next one starts

    @unit
    Scenario: Cancelling tells the conversation
      Given an open request shown in the terminal
      When I cancel it
      Then the request is cancelled on the platform
      And the CLI exits with code zero

    @unit
    Scenario: Several open requests become a picker
      Given two conversations recorded a control request for me
      When I run "langwatch langy --share-control"
      Then the terminal lists both with their titles and projects
      And each row says how long ago the conversation asked
      And I pick the one to approve

    @unit
    Scenario: One conversation is listed once
      Given one conversation recorded two control requests for me
      When I run "langwatch langy --share-control"
      Then the terminal lists that conversation once, with the newest request

    @unit
    Scenario: No open request waits for one
      Given no conversation recorded a control request for me
      When I run "langwatch langy --share-control"
      Then the terminal reads that it is waiting for a Langy conversation to ask for this folder
      And a request recorded later appears without restarting the command

    # The terminal lists only its login's own requests, so a login that is not
    # the person who asked Langy waits for ever. The card's command names who
    # asked with --as, and the terminal compares that with its login.
    @unit
    Scenario: A login that is not the asker's offers to sign in as the asker
      Given a device session on this machine as riley@acme.test
      When I run "langwatch langy --share-control --as sam@acme.test"
      Then the CLI prints "Signed in as riley@acme.test, the request came from sam@acme.test."
      And asks "Sign in as sam@acme.test?"
      When I answer yes
      Then the CLI runs the device login right away
      And the request list is read with the new login's key

    @unit
    Scenario: A sign-in that lands on the same login says so and keeps waiting
      Given a device session on this machine as riley@acme.test
      When I run "langwatch langy --share-control --as sam@acme.test" and answer yes
      And the browser approves the login as riley@acme.test again
      Then the CLI says it is still signed in as riley@acme.test
      And keeps waiting with the key that sign-in saved

    @unit
    Scenario: A sign-in that lands on a third login names it and waits with it
      Given a device session on this machine as riley@acme.test
      When I run "langwatch langy --share-control --as sam@acme.test" and answer yes
      And the browser approves the login as jo@acme.test
      Then the CLI prints "Now signed in as jo@acme.test, not sam@acme.test."
      And keeps waiting with the login as jo@acme.test

    @unit
    Scenario: A sign-in that fails after saving a login names the saved login
      Given a device session on this machine as riley@acme.test
      When I run "langwatch langy --share-control --as sam@acme.test" and answer yes
      And the sign-in saves a login as sam@acme.test and then fails
      Then the CLI says it could not finish and is now signed in as sam@acme.test
      And keeps waiting with the login as sam@acme.test

    @unit
    Scenario: A login that recorded no email asks nothing
      Given a device session on this machine that recorded no email
      When I run "langwatch langy --share-control --as sam@acme.test"
      Then the CLI asks no question about the login
      And the thirty-second notice is what names the login

    @unit
    Scenario: Keeping the other login keeps waiting
      Given a device session on this machine as riley@acme.test
      When I run "langwatch langy --share-control --as sam@acme.test" and answer no
      Then the CLI says requests made by sam@acme.test do not reach this terminal
      And keeps waiting with the login as riley@acme.test

    @unit
    Scenario: The asker's own login asks nothing
      Given a device session on this machine as riley@acme.test
      When I run "langwatch langy --share-control --as Riley@ACME.test"
      Then the CLI asks no question about the login

    @unit
    Scenario: Output that is not a terminal says how to switch instead of asking
      Given a device session on this machine as riley@acme.test
      And the command's input is not a terminal
      When I run "langwatch langy --share-control --as sam@acme.test"
      Then the CLI prints the mismatch and what to run to sign in as sam@acme.test
      And asks nothing and keeps waiting

    # The fallback for a command run without --as, or a request that never comes.
    @unit
    Scenario: Nothing arriving for thirty seconds names the login and how to switch
      Given a device session on this machine as riley@acme.test at ACME
      And no conversation recorded a control request for me
      When I run "langwatch langy --share-control" and thirty seconds pass
      Then the CLI prints "No Langy request has reached riley@acme.test at ACME yet."
      And says how to sign in as the account that asked Langy
      And keeps waiting, and says this only once

    @unit
    Scenario: The folder is the current directory, reported as its real path
      Given I run the command from a directory reached through a symlink
      When the request is shown
      Then the folder reads the resolved path
      And that path is the boundary for every call

    @unit
    Scenario: The command refuses to share a home directory or a filesystem root
      When I run "langwatch langy --share-control" from my home directory
      Then the CLI refuses and says to run it from the project folder

    @unit
    Scenario: A folder that is not a git repository still works, with a note
      Given a directory with no git repository
      When I approve the request
      Then the CLI connects
      And the terminal notes that Langy cannot open a pull request from here

  Rule: The terminal reads like a coding transcript

    # One line per call with the tool name and its argument, and the result
    # under it behind a hook glyph. Command output is summarised rather than
    # echoed: the output belongs to Langy, and repeating all of it buries the
    # permission question and the disconnect.

    @unit
    Scenario: Each call prints as one line
      Given a connected folder
      When Langy reads a file and runs a command
      Then the terminal prints one line per call with the tool name and its argument
      And the result of each call is printed under it, indented
      And command output is not echoed in full, only its last lines

    @unit
    Scenario: A file call reports what it did, not what it read
      Given a connected folder
      When Langy reads a file and edits it
      Then the read prints the number of lines it read
      And the edit prints how many lines it added and removed
      And neither prints the content of the file

    @unit
    Scenario: A long command result keeps its last lines and counts the rest
      Given a connected folder
      When Langy runs a command that prints forty lines
      Then the terminal prints the last eight lines of the output
      And a dim line counting the lines it did not print

    @unit
    Scenario: A failed command prints its exit code
      Given a connected folder
      When a command Langy ran ends with a status
      Then the terminal prints the exit code in red under the call

    @unit
    Scenario: A background command prints its process and its log
      Given a connected folder
      When Langy starts a command in the background
      Then the terminal prints the process id and the log path under the call

    @unit
    Scenario: A refused call reads as a refusal
      Given a connected folder
      When the policy refuses a call
      Then the terminal prints the refusal in yellow under the call

    @unit
    Scenario: A running command says how long it has run
      Given a connected folder and a command that takes a while
      When the command is running
      Then the terminal draws a line under the call saying how long it has run
      And that line is replaced by the result when the command ends

    @unit
    Scenario: A question on the screen survives a command that finishes under it
      Given a permission question on the screen and a command still running
      When the command finishes under the question
      Then the question stays on the screen
      And the result of the command prints only after the question is answered

    @unit
    Scenario: A notice wraps on word boundaries at the terminal width
      Given a conversation title that is wider than the terminal
      When the terminal prints that the folder is connected
      Then every line breaks where the words end, with no word cut in half

    @unit
    Scenario: A result of a call that is not the last one repeats its call line
      Given two calls Langy made at the same time
      When the result of the first call arrives after the second call line
      Then the terminal prints the first call line again, dim
      And the result under that line

    @unit
    Scenario: A platform notice has no tool name
      Given a connected folder
      When LangWatch connects the folder or closes it
      Then the notice prints as a transcript line with no tool name

    @unit
    Scenario: The approval question wraps on word boundaries
      Given a request whose conversation title and folder are wider than the terminal
      When the terminal asks whether to share the folder
      Then the question is broken at the terminal width on spaces, with no word cut in half

    # An absolute path carries no spaces, so a word boundary is the whole line
    # and the row ran past the frame: the right border of that one row sat a
    # column further out than every other row.
    @unit
    Scenario: A path with no spaces breaks inside the box
      Given a request for a folder whose path is wider than the box
      When the terminal asks whether to share the folder
      Then the path breaks after a path separator
      And every row of the box is the same width

    @unit
    Scenario: Turning permission checks off is printed in red
      Given a connected folder
      When I turn permission checks off from the panel
      Then the terminal prints in red that permission checks are off for this session

    @unit
    Scenario: A disconnect from the panel ends the command
      Given a connected folder
      When the folder is disconnected from the panel
      Then the CLI prints that LangWatch disconnected the folder
      And exits with code zero

  Rule: A permission question is answered in the terminal or on the card

    # The card in the LangWatch panel and the selector in the terminal ask the
    # same question at the same time. The first answer wins. The CLI applies
    # its own answer at once and tells the platform with a permission_answered
    # frame; it never waits for the platform to relay its own answer back.

    @unit
    Scenario: The selector offers the session grant first
      Given a connected folder
      When Langy asks for permission to run a command
      Then the terminal draws a selector under the transcript
      And the first option allows the pattern for this session and is selected
      And the second option allows it this time only
      And the third option denies it and offers to tell Langy what to do instead

    @unit
    Scenario: A chain names every pattern the grant would cover
      Given a connected folder
      When Langy asks for permission to run a chain of commands
      Then the first option names every pattern the grant covers

    @unit
    Scenario: The session grant names the program and its first argument
      Given a connected folder
      When Langy asks to run a one-line program with the python interpreter
      Then the grant offered covers commands that start with the interpreter and the flag it ran
      And the same interpreter with another first argument asks again
      And a command written with no argument at all offers its own name

    @unit
    Scenario: The box says what the session grant covers
      Given a permission selector open in the terminal
      When the first option offers a session grant
      Then a dim line under the options reads what every command the grant covers starts with

    @unit
    Scenario: The selector says what the command is and what it changes
      Given a connected folder
      When Langy asks for permission to run a command with a time limit
      Then the box heading names the folder
      And the command is printed in full inside the box
      And the reason and the time limit are printed under it

    @unit
    Scenario: Allowing the pattern runs the call and settles the line
      Given a permission selector open in the terminal
      When I confirm the first option
      Then the call runs
      And the platform is told the terminal answered
      And the selector is replaced by one line naming the patterns it granted
      And the next matching command runs without asking

    @unit
    Scenario: Allowing once runs the call and grants nothing
      Given a permission selector open in the terminal
      When I choose the second option and confirm
      Then the call runs
      And the selector is replaced by one line reading that it was allowed once
      And the next matching command asks again

    @unit
    Scenario: A number answers at once
      Given a permission selector open in the terminal
      When I press 1, 2 or 3
      Then that option is answered at once, with no Enter after it
      And the arrow keys still move the highlight for Enter to confirm

    @unit
    Scenario: Denying reads one line of text and sends it back to Langy
      Given a permission selector open in the terminal
      When I choose the third option and type what Langy should do instead
      Then the call is refused with what I typed as the reason
      And the settled line reads the reason back

    @unit
    Scenario: Escape denies with no reason
      Given a permission selector open in the terminal
      When I press Escape
      Then the call is refused with no reason typed
      And Langy is told the developer denied it

    @unit
    Scenario: Transcript lines are held while the selector is open
      Given a permission selector open in the terminal
      When another call finishes while the question is on the screen
      Then its lines are printed only after the question is answered

    @unit
    Scenario: Two questions at once are asked one at a time
      Given two calls that both need an answer
      When the second one arrives while the first question is on the screen
      Then only one selector is drawn
      And the second question opens when the first one is answered

    @unit
    Scenario: The card can answer first and the settled line names it
      Given a permission selector open in the terminal
      When the card in the panel is answered first
      Then the selector is erased
      And the settled line says the answer came from the card in LangWatch
      And the card's decision is applied

    @unit
    Scenario: A card answer after the terminal answered is ignored
      Given a permission answered in the terminal
      When the platform sends the answer from the card for the same call
      Then the CLI does nothing with it
      And the call is not run twice

    @unit
    Scenario: Without a terminal there is no selector
      Given output that is piped rather than a terminal
      When Langy asks for permission to run a command
      Then no selector is drawn
      And the terminal prints the command and that the answer is given on the card in LangWatch

    @unit
    Scenario: A long command is printed once
      Given a connected folder
      When Langy asks for permission to run a long chain and I allow the pattern
      Then the ask prints the chain in full, wrapped at the width of the box
      And the answer prints as one short line naming the patterns that were granted

  Rule: A dropped connection costs no work

    # The platform replays the calls it has no answer for on the next
    # connection, and the socket carries nothing while it is down. Both are
    # answered here: the CLI runs a call once, and keeps its answer until a
    # connection carries it.

    @unit
    Scenario: A call that arrives again after a reconnect runs once
      Given a connected folder with a command still running
      When the connection drops and the platform sends the same call again
      Then the CLI does not start the command a second time
      And the register frame lists the call as still running
      And the platform receives one answer for it

    @unit
    Scenario: A call replayed after its answer was lost is answered again
      Given a command that already ran and was answered
      When the connection drops before the platform read the answer and the call is sent again
      Then the CLI sends the same answer again
      And the command is not run a second time

    @unit
    Scenario: A result that no connection carried is sent again
      Given a command that finished while the connection was down
      When the CLI registers again
      Then it sends the answer of that command on the new connection
      And the command is not run a second time

  Rule: The CLI decides what may run, and the command line is parsed

    # The permission rules themselves are in
    # specs/langy/langy-local-permissions.feature. These are the ways a
    # command can reach around them, and what the CLI does about each.

    @unit
    Scenario: An env that empties the environment or unsets a git variable asks
      Given a connected folder
      When Langy runs a command through env -i, env --ignore-environment or env -, or through an env that unsets a GIT_ variable as -u NAME, -uNAME, --unset NAME or --unset=NAME
      Then the command asks for permission
      And env -u with any other name still runs a read-only command

    @unit
    Scenario: An env option that can carry a program asks
      Given a connected folder
      When Langy runs a command through env
      Then only the forms that prepare the environment of a read-only command run
      And a variable set for it runs only when it is one that changes how output reads, such as the language or the time zone
      And an option that can carry a program, a directory or a signal asks
      And a bare env asks, because the environment may hold secrets

    @unit
    Scenario: An allowed command with an operand that writes asks
      Given a connected folder
      When Langy runs a read-only command with an operand that writes
      Then the operand is judged as well as the command name
      And the command asks

    @unit
    Scenario: A listing form of a git subcommand that also writes runs
      Given a connected folder
      When Langy lists the branches of a prefix or the tags of the repository
      Then the command runs at once
      And the pattern it lists is read as a reference, not as a file name
      And the same subcommand with a name to write still asks

    @unit
    Scenario: A shell command that reads a file which may hold secrets asks
      Given a connected folder
      When Langy reads a file that may hold secrets through a shell command
      Then it asks the same way a read of that file asks
      And a name with a wildcard that could stand for such a file asks too

    @unit
    Scenario: A command runs with the machine's own variables and no more
      Given a connected folder
      When Langy runs any command
      Then the command inherits the paths, the shell and the language of the machine
      And it does not inherit the keys the command line itself holds

  Rule: Exiting is clean

    @unit
    Scenario: Ctrl-C tells the platform and stops running commands
      Given a connected folder with a command in flight
      When I press Ctrl-C
      Then the CLI tells the platform it is leaving
      And kills the command and its child processes
      And exits within five seconds

    @unit
    Scenario: A disconnect from the panel stops the commands it started
      Given a connected folder with a command in flight and a question on the screen
      When the folder is disconnected from the panel
      Then the command and its child processes are killed
      And the question is closed with a line saying it was dropped
      And the CLI exits with code zero

    @unit
    Scenario: A second Ctrl-C exits at once
      Given the CLI is shutting down
      When I press Ctrl-C again
      Then the CLI exits at once

    @unit
    Scenario: A background process Langy started outlives the command
      Given Langy started the development server in the background
      When the CLI exits
      Then the server keeps running
      And the terminal prints the process id and the log path so I can stop it

    @unit
    Scenario: The log directory is kept out of git
      Given a connected folder that is a git repository
      When the CLI writes its first log file
      Then the log directory holds its own ignore file, so git leaves it out in a repository, a worktree and a submodule
      And the ignore file is written once, never through a link, and nothing under the git directory is touched
      And a command whose log place goes through a link, or whose call id is not a plain name, runs without a log and the session says so
      And a command runs without a log when the ignore file there is a link or not a plain file, and a plain one is left as it is
      And a background command that cannot start answers that it could not start, and the list printed when sharing ends names a log only when there is one
      And a folder removed before a command starts, also between its card and its start, is made again, the command runs and the session takes the next one
      And a command that cannot start because something else holds the folder's name answers that it could not start, and the session takes the next one

  Rule: The command is a live session, not a query

    @unit
    Scenario: JSON output is refused with the reason
      When I run "langwatch langy --share-control -o json"
      Then the CLI refuses and says the command is an interactive session

    @unit
    Scenario: The tunnel keeps its behaviour under its new name
      When I run "langwatch agent tunnel --port 8010"
      Then the tunnel session of the agent dev tunnel feature starts
      And "langwatch agent dev" does the same and is hidden from help
