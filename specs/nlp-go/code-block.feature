Feature: Code block — execute user Python with isolated subprocess and structured I/O
  The code block runs arbitrary Python written by the workflow author. nlpgo
  spawns a Python subprocess for each invocation — the runner it carries in its
  own binary, passed to the interpreter as source — hands the interpreter the
  declared inputs as JSON when it asks for them, and reads declared outputs
  from a result file. Sandboxing is process isolation with no syscall
  restrictions, so existing customer code keeps working byte-for-byte; what the
  four isolation rules below add is that one execution cannot reach another's
  code, directory, processes or payload.

  See _shared/contract.md §7.

  # The feature-parity checker (packages/architecture-enforcer/src/check-feature-parity.ts) has a
  # Go walker, so scenarios here bind to Go tests via a `@scenario` comment above
  # the test func. The execution-semantics scenarios are bound to
  # services/nlpgo/tests/integration (code_block_spec_test.go and
  # code_block_realistic_test.go).
  #
  # Read the Given lines literally. A scenario that names
  # NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS is covered through the environment;
  # one that names "the code executor's configured ceiling" is covered by
  # handing the executor that ceiling directly, which is the same value one
  # step later in the same wiring. The distinction matters because only the
  # first kind proves the variable is read at all.
  #
  # The scenarios still tagged @unimplemented describe behavior not yet built
  # (per-node stdout/stderr on the streamed execution event) or not yet
  # exercised end to end over HTTP, not a binding gap.

  Background:
    Given nlpgo is listening on :5562
    And a Python 3.12+ interpreter is available on PATH inside the container

  Rule: Inputs are passed by name and outputs are read by name

    @unit
    Scenario: a code block with two inputs and one output runs and returns the output
      Given a code node declaring inputs ["a", "b"] of type int and output "sum" of type int
      And the code body:
        """
        def execute(a: int, b: int) -> dict:
            return {"sum": a + b}
        """
      When the engine invokes the node with {"a": 2, "b": 3}
      Then the node's output equals {"sum": 5}
      And the node's status is "success"

    @unit
    Scenario: a missing declared output is reported as an error
      Given a code node declaring outputs ["sum", "diff"]
      And the code body returns only {"sum": 5}
      When the engine invokes the node
      Then the node's status is "error"
      And the error message contains "missing_output: diff"

    @unit
    Scenario: an extra undeclared output is dropped silently
      Given a code node declaring output "sum"
      And the code body returns {"sum": 5, "scratch": [1,2,3]}
      When the engine invokes the node
      Then the node's output equals {"sum": 5}

  Rule: stdout and stderr are captured for observability

    @integration @unimplemented
    Scenario: stdout from user code is attached to the node's execution event
      Given a code node whose body prints "hello-stdout" then returns {"ok": true}
      When I POST /go/studio/execute and read the SSE stream
      Then the node's "execution_state_change" event includes stdout containing "hello-stdout"

    @integration @unimplemented
    Scenario: stderr from user code is attached to the node's execution event
      Given a code node whose body writes "hello-stderr" to stderr then returns {"ok": true}
      When I POST /go/studio/execute and read the SSE stream
      Then the node's "execution_state_change" event includes stderr containing "hello-stderr"

  # The exception class belongs in the words, never in error.type. error.type is
  # a closed set the product writes customer copy against; a Python class name
  # is whatever the customer's code raised, so putting one there gave the client
  # a code it had never heard of and no copy to show for it.
  Rule: Exceptions are surfaced as structured errors with the traceback

    @integration
    Scenario: ZeroDivisionError aborts the node and the workflow with the traceback intact
      Given a code node whose body computes 1/0
      When I POST /go/studio/execute_sync
      Then the response.result.status is "error"
      And the error.node_id matches the code node id
      And the error.type is "code_runner_error"
      And the error.message names ZeroDivisionError and contains "division by zero"
      And the error.traceback contains "ZeroDivisionError: division by zero" and the offending user-code frame

    @integration
    Scenario: a SyntaxError in user code is surfaced before any input is sent
      Given a code node whose body is "def execute(:" (invalid syntax)
      When I POST /go/studio/execute_sync
      Then the response.result.status is "error"
      And the error.type is "code_runner_error"
      And the error.message names SyntaxError and contains "invalid syntax"

  Rule: Wall-clock timeout terminates the subprocess

    # The variable reaching the executor is covered below and by
    # services/nlpgo/cmd (root_test.go), and the orphan-process assertion by
    # the teardown scenario further down. What is still unbuilt is this path
    # over HTTP: the kill surfacing as a `/go/studio/execute_sync` error body.
    @integration @unimplemented
    Scenario: a code block exceeding NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS is killed and reports a timeout
      Given NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS is set to 2
      And a code node whose body sleeps 10 seconds
      When I POST /go/studio/execute_sync
      Then within 3 seconds the response.result.status is "error"
      And the error.message contains "timeout"
      And no orphan python3 process remains for that trace_id

    @unit
    Scenario: the operator's code-block timeout reaches the executor from the environment
      Given NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS is set to 7
      When the service loads its config and builds the code-block executor
      Then the executor's ceiling is 7 seconds

  # Every run starts an interpreter of its own, about 14 MB each, so the number
  # in progress is bounded for the process as a whole.
  Rule: Only so many code runs are in progress at once

    @unit
    Scenario: The operator's limit on code runs at once reaches the executor
      Given NLPGO_ENGINE_CODE_BLOCK_MAX_CONCURRENT_RUNS is set to 3
      When the service builds the code-block executor
      Then at most 3 code runs are in progress at once
      And a fourth run waits
      And with the setting absent, 0 or negative the limit is the default

    # A short run is nearly all CPU: more at once on the same CPU finish no
    # sooner, and a run somebody waits for shares the CPU with all of them.
    @unit
    Scenario: The default limit follows the CPU limit of the container
      Given no limit on code runs is configured
      When the container may use 0.25, 0.5, 1 or 2 CPUs
      Then 2, 2, 4 or 8 runs are in progress at most
      And where the container names no CPU limit, or on AWS Lambda, it is 8 for each CPU the process may use, counting at least 2

    @unit
    Scenario: A code run over the limit waits for one that ends
      Given an executor with a limit of 1 and a run in progress
      When a second run is asked for
      Then it starts once the first has ended

    @unit
    Scenario: A code run that gets no turn within half its time answers busy
      Given an executor with a limit of 1 and a run that does not end
      When a second run with a deadline of 2 seconds is asked for
      Then it ends after about 1 second with the error type "code_runner_busy"
      And the deadline is the sooner of the run's own limit and the caller's
      And a caller that names no deadline is taken to wait 5 minutes

    @unit
    Scenario: The caller's own deadline reaches the run
      Given a request that names in X-LangWatch-Timeout-Ms how long its caller waits
      When the service executes it
      Then the run has that deadline, so a busy answer comes before the caller gives up
      And a missing or malformed value sets no deadline

    @unit
    Scenario: The time a run waited does not come off its own limit
      Given a run that waits for its turn and then needs most of its own limit
      When it gets its turn
      Then its limit starts then, and it finishes
      And the wait and the run together stay inside the caller's deadline

    @unit
    Scenario: The turns go round in the order the runs came
      Given an executor with a limit of 1, a run in progress and two that wait
      When runs end
      Then the run that waited longest starts first

    # A guardrail holds a request open. A queued online evaluation can wait, and
    # is tried again when it gets no turn.
    @unit
    Scenario: A run somebody waits for goes before the background runs that wait
      Given every turn is taken and 20 background runs wait
      When a run somebody waits for arrives and a turn comes free
      Then that run starts next
      And the background runs then start in the order they came

    @unit
    Scenario: Background runs advance while live runs keep coming
      Given a limit of 1, 2 background runs that wait and 8 runs somebody waits for
      When runs end one by one
      Then a background run starts after every 3 runs somebody waits for

    @unit
    Scenario: A queued online evaluation says that nobody waits for it
      Given a queued online evaluation with a code evaluator, a workflow evaluator or an exact check
      When the platform asks the engine to run it
      Then the request names the priority "background" in X-LangWatch-Run-Priority
      And a guardrail, an evaluate call or any other run names none

    @unit
    Scenario: A caller that names no priority is somebody who waits
      Given a request without X-LangWatch-Run-Priority, as an older platform sends it
      When the service executes it
      Then the run is one somebody waits for, so such runs start in the order they came

    @unit
    Scenario: A waiting run whose caller goes away leaves the queue
      Given a run that waits, and another behind it
      When the caller of the first goes away
      Then the next turn goes to the other

    @unit
    Scenario: A run whose caller left while it waited is cancelled, not busy
      Given a run that waits for its turn
      When its caller goes away
      Then it ends as cancelled, with the error type "context_canceled"

    @unit
    Scenario: A run that fails or times out frees its turn
      Given an executor with a limit of 1
      When its run fails, or runs past its limit
      Then no turn is held afterwards

    @unit
    Scenario: Code that raises an exception named like the busy answer is an exception
      Given code that raises an exception class named RunnerBusy
      When it runs
      Then it is reported as the code's own exception, not as "code_runner_busy"

    @unit
    Scenario: A run refused for lack of room is logged as a capacity fault
      Given a run that ended with "code_runner_busy"
      When the service logs it
      Then it is a warning with the fault "capacity", not an error of the platform

    @unit
    Scenario: A workflow node whose workflow got no turn is busy too
      Given a node that runs another workflow, as a custom component or an agent
      When the run of that workflow ends with the error type "code_runner_busy"
      Then the node ends with "code_runner_busy", so the caller can try again
      And an error whose message only names that type stays the node's own

    # A run that calls LangWatch may start a workflow whose own code runs here.
    # The run gives its turn away while the call is open, or the two would wait
    # for each other.
    @integration
    Scenario: Code that calls LangWatch does not hold back the code LangWatch runs for it
      Given an executor with a limit of 1
      And code that calls LangWatch, which runs other code to answer
      When the first code runs
      Then the other code runs, and both finish
      And the limit is still 1 afterwards

    @unit
    Scenario: A run gives its turn away once, whatever it opens
      Given a run with two connections to LangWatch open
      When it closes them one after the other
      Then its turn was given away once, and is taken back with the last one

    # The limit decides which runs start. It never stops one that did.
    @unit
    Scenario: A turn taken back counts again, over the limit until runs end
      Given a run that gave its turn to another while it called LangWatch
      When its call ends before the other run does
      Then both runs go on, over the limit
      And no other run starts until the number in progress is under the limit

    @unit
    Scenario: A run that ends with a connection open does not give its turn back twice
      Given a run with a connection to LangWatch open
      When the run ends and the connection closes after it
      Then one turn came free, not two

  # A per-node budget is a way to ask for LESS of the operator's ceiling,
  # never more: the ceiling bounds how long untrusted customer code may hold
  # a worker, so a workflow author cannot raise it by writing a bigger number.
  Rule: A node may ask for less time than the operator's ceiling, never more

    @unit
    Scenario: A code node's timeout_ms shortens its budget
      Given the code executor's configured ceiling is 30 seconds
      And a code node declaring parameter "timeout_ms" = 500 whose body sleeps 10 seconds
      When the engine invokes the node
      Then the node is stopped within 3 seconds
      And the node's error type is "code_block_timeout"

    @unit
    Scenario: A code node cannot raise its own timeout above the operator ceiling
      Given the code executor's configured ceiling is 500 milliseconds
      And a code node declaring parameter "timeout_ms" = 30000 whose body sleeps 10 seconds
      When the engine invokes the node
      Then the node is stopped within 3 seconds
      And the node's error type is "code_block_timeout"

    @unit
    Scenario: A missing or negative code timeout_ms falls back to the default
      Given the code executor's configured ceiling is 30 seconds
      And a code node whose "timeout_ms" parameter is missing, 0, or negative
      When the engine invokes the node
      Then the node runs to completion under the executor default
      And no timeout is reported

    @unit
    Scenario: A per-node code timeout cannot exceed the operator's ceiling
      Given the code executor's default timeout is 0.5 seconds
      And a request asking for 30 seconds whose code sleeps 10 seconds
      When the executor runs the request
      Then the run is stopped within 3 seconds
      And the result is marked timed out with error type "code_block_timeout"

    @unit
    Scenario: A negative per-node code timeout falls back to the default
      Given the code executor's default timeout is 30 seconds
      And a request asking for -1 seconds whose code returns immediately
      When the executor runs the request
      Then the result is not marked timed out
      And the declared output is returned

  Rule: Process isolation prevents cross-invocation leaks

    @integration
    Scenario: state set in one invocation does not leak to the next
      Given a code node that increments a global counter "x" and returns it
      When I invoke the workflow 5 times in succession
      Then every invocation returns x=1

  Rule: No code the interpreter loads comes from a writable location

    # On the multi-tenant cloud many customers' code blocks run in one nlpgo
    # container, so an execution is isolated from the other executions and not
    # only from the engine. The runner script and its bundled `dspy` stand-in
    # are never written to the filesystem: they travel from the engine's own
    # embedded copy to the interpreter over argv and in the payload it asks
    # for, and the runner
    # drops the working directory from sys.path before any user code runs.
    # Everything the interpreter loads therefore comes either from the engine's
    # memory or from the image's read-only library path.

    @unit
    Scenario: the runner and the dspy stand-in are never written to disk
      Given a code node whose body reports what it can see of the runner
      When the engine invokes the node
      Then the dspy stand-in carries no file path
      And the execution's working directory holds no Python source
      And the working directory is not on sys.path

    @unit
    Scenario: an import is never answered by the execution's working directory
      Given a code node whose body writes a module into its working directory
      When the code imports that module
      Then the import fails
      And an import of the dspy stand-in still resolves to the shipped one

    @unit
    Scenario: user code cannot change what a later execution runs
      Given one executor serving several executions
      And a first code node whose body writes a runner script of its own
      When the executor runs that request and then a second ordinary request
      Then the second request returns its declared output
      And the second request is unaffected by what the first one wrote

    @unit
    Scenario: user code cannot change the dspy stand-in a later execution imports
      Given one executor serving several executions
      And a first code node whose body writes a dspy stand-in of its own
      When the executor runs that request and then a second request importing dspy
      Then the second request sees the shipped stand-in, not the written one

  Rule: An execution's working directory is reachable only from that execution

    # Each execution gets a directory with a random name, inside a per-process
    # root with no read permission: the root cannot be listed, so a directory
    # cannot be found by walking to it, and it is removed when the execution
    # ends. Everything in the container runs as one user, so this is a barrier
    # against discovery rather than one the kernel enforces — the only thing
    # that would enforce it is a UID per execution, which the container cannot
    # have (non-root, every capability dropped, no_new_privs).

    @unit
    Scenario: each execution gets its own working directory, removed afterwards
      Given a code node whose body writes a file in its working directory
      When the executor runs the request twice
      Then the second execution does not see the file the first one wrote
      And no execution directory is left behind once the executor is done

    @unit
    Scenario: an execution cannot reach another execution's working directory
      Given a code node whose body goes looking for other executions
      When the executor runs it beside another execution
      Then listing the root that holds the execution directories is refused
      And a directory belonging to a finished execution cannot be read or written

  Rule: One execution cannot read another execution's process

    # Everything in the container runs as one user, and /proc hands a process
    # running as that user another's open descriptors, initial variables and
    # working directory. A descriptor exec hands the interpreter can be cloned
    # in the moment before the runner hides itself, so the interpreter is
    # handed nothing of the run: no payload, no credential, no directory and
    # no path on its command line. Once non-dumpable it asks nlpgo for its
    # payload over a socket nlpgo answers by the pid the kernel reports for
    # the process connecting, and moves into its working directory from it.
    # The pid is the whole check, so the payload is handed over once and an
    # ask from anything else is answered with nothing. Where that socket
    # exists and cannot be bound, the engine refuses to run code blocks at
    # all rather than put a payload back on a descriptor.
    #
    # The limit: a process USER CODE starts is a fresh exec, which the kernel
    # makes dumpable again, and it inherits the run's credential and directory
    # from the runner's environment. A concurrent execution can read those out
    # of such a child for as long as it runs. Closing that needs a uid per
    # execution, which the container cannot have.

    @unit
    Scenario: one execution cannot read another's payload, variables or directory through /proc
      Given a code node whose body reads the /proc entries of another running execution
      When the executor runs it beside that execution
      Then reading the other execution's open descriptors is refused
      And reading its initial variables is refused
      And reading its working directory is refused
      And reading its process state still works, because teardown reads it

    @unit
    Scenario: the interpreter is handed nothing belonging to the run
      Given a code node whose body reports the descriptors it was started with
      When the engine invokes the node
      Then its standard input is empty, because the payload did not arrive on one
      And the file its errors go to has no name another execution could open
      And that file is not inside the run's working directory

    @unit
    Scenario: the payload channel answers only the interpreter it started, once
      Given a code node whose body asks nlpgo for a payload, from the interpreter and from a process it starts
      When the engine invokes the node
      Then the interpreter asking again is told nothing, because its payload was handed over once
      And the process the code started is told nothing, because it is not an execution the engine started

    @unit
    Scenario: the run's credential is never in the interpreter's initial variables
      Given the run carries a sandbox key
      When the engine invokes a code node
      Then user code still reads the key as LANGWATCH_API_KEY
      And the key is not among the variables the interpreter was started with
      And the command line names no directory belonging to the run

    @unit
    Scenario: a result file this execution did not write is not read as its output
      Given a code node whose body writes a result file of its own and exits
      When the executor runs the request
      Then the execution reports a runner error
      And the values in that file are not returned as the node's outputs

  Rule: No process an execution started outlives it

    # The interpreter leads a process group of its own and every exit path
    # kills the group — success, user-code error and timeout alike. A process
    # that detached from the group by calling setsid cannot also stop being a
    # descendant: orphans reparent to the nearest ancestor marked
    # PR_SET_CHILD_SUBREAPER, which the engine marks itself, so teardown finds
    # them as its own children, kills them and collects their exit status.
    # This needs no capability, no cgroup write, no PID namespace and no second
    # UID, which is what makes it deployable in the shipped container.
    #
    # Adoption says an execution started a process, not which one. A process
    # that also erased the run's marks from its environment and working
    # directory is swept by the first teardown that can tell it apart from
    # every execution still running, which is the moment it is older than all
    # of them: killing a live tenant's helper would be worse than sweeping one
    # process late.
    #
    # An engine that is its container's PID 1 (the shipped k8s and compose
    # images start no init) adopts every orphan in the container, an exec
    # session's included. There an orphan is tied only by the run's marks or,
    # for a fork that never exec'd, the interpreter's command line it kept.
    # Such an engine confines each run to its process group where the platform
    # allows the filter; only where it refuses it can a process that left the
    # group, exec'd and erased both marks outlive its run.

    @unit
    Scenario: no process an execution started is left running
      Given a code node whose body starts a process in a session of its own
      When the execution returns an output, raises, or runs out of time
      Then the process it started is gone once the executor returns
      And a process that detached with a scrubbed environment is gone too
      And an execution running beside it is left alone

  Rule: Container packages a stable Python toolchain for user code

    @integration
    Scenario: the bundled Python interpreter exposes the standard library
      Given a code node whose body imports json, math, datetime, re, hashlib, base64, urllib
      When I POST /go/studio/execute_sync
      Then the node returns successfully

  Rule: Network traffic from user code follows the operator's egress settings: public destinations, private ones where local calls are allowed, the run's LangWatch endpoint and allow-listed hosts; never cloud metadata

    # Enforced where the platform accepts a seccomp filter. Where it does not
    # (AWS Lambda), the function's own network configuration applies and the
    # engine logs codeblock_network_unconfined.

    @integration
    Scenario: with local calls allowed, a code block reaches the operator's own network but never metadata
      Given BLOCK_LOCAL_HTTP_CALLS is false, the default for a self-hosted install
      When a code node opens a TCP connection to a private address and to "169.254.169.254:80"
      Then the private address connects
      And the metadata address is refused with a permission error

    @integration
    Scenario: a code block cannot open a socket to a loopback or private address
      Given local calls are blocked (BLOCK_LOCAL_HTTP_CALLS is true)
      And a code node whose body opens a TCP connection to a listener on 127.0.0.1
      When I POST /go/studio/execute_sync
      Then the connection is refused
      And the listener never sees a connection

    @integration
    Scenario Outline: a code block cannot open a socket to the instance metadata address
      Given local calls are blocked (BLOCK_LOCAL_HTTP_CALLS is true)
      And a code node whose body opens a TCP connection to "<target>"
      When I POST /go/studio/execute_sync
      Then the connection is refused with a permission error

      Examples:
        | target                      |
        | 169.254.169.254:80          |
        | 10.0.0.1:80                 |
        | [fd00:ec2::254]:80          |
        | metadata.google.internal:80 |

    @integration
    Scenario: a code block cannot create an IP socket by any API
      Given a code node whose body calls socket(2) through ctypes for IPv4, IPv6, packet and netlink
      When I POST /go/studio/execute_sync
      Then every call fails with EPERM

    @integration
    Scenario: a process a code block starts is held to the same network rules
      Given a code node whose body starts a Python child that creates an IP socket
      When I POST /go/studio/execute_sync
      Then the child's socket call fails

    @integration
    Scenario: a code block reaches a host the operator allow-listed
      Given the operator allow-listed the host of a local upstream
      And a code node whose body POSTs to that upstream with urllib
      When I POST /go/studio/execute_sync
      Then the node returns the upstream's response

    @integration
    Scenario: a platform that refuses seccomp filters still runs code blocks
      Given a platform that refuses the seccomp filter
      When a code node runs
      Then it runs without the egress proxy and the engine logs codeblock_network_unconfined

    @integration
    Scenario: one code block cannot hold more than its share of the engine's connections
      Given a code node whose body opens 400 connections to a host it may reach
      When I POST /go/studio/execute_sync
      Then the first 256 connect and the next one fails with EMFILE

    @integration
    Scenario: a code block reaches the LangWatch endpoint it was given
      Given a code node whose body fetches the run's LangWatch endpoint with urllib
      When I POST /go/studio/execute_sync
      Then the node returns the response body

  Rule: A standard-library HTTP call from user code is not refused for its User-Agent

    # Cloudflare in front of app.langwatch.ai refuses urllib's default agent,
    # "Python-urllib/3.x", with 403 error 1010, and blocks are told to call
    # LangWatch. Every opener urllib builds names the code block instead.
    @unit
    Scenario: a block's urllib calls name the code block as their User-Agent
      Given a code node whose body calls a server with urlopen on a URL and on a Request
      And with urlopen given its own SSL context, with urlretrieve and with an opener it built
      When the engine invokes the node
      Then every request reaches the server with the User-Agent "langwatch-code-block/1.0"

    @unit
    Scenario: a block that sets its own User-Agent keeps it
      Given a code node whose body calls a server with a Request carrying the User-Agent "mine/2.0"
      When the engine invokes the node
      Then the request reaches the server with the User-Agent "mine/2.0"

    @unit
    Scenario: a proxy a block sets before its first urllib call is still used
      Given a code node whose body sets http_proxy in its environment and then calls urlopen
      When the engine invokes the node
      Then the request goes through that proxy

  Rule: Project secrets are exposed to user code as the `secrets` namespace

    # Parity with the Python executor's build_secrets_preamble
    # (langwatch_nlp/studio/utils.py): decrypted project secrets ride on
    # the workflow DSL (`workflow.secrets`, populated by
    # WorkflowService.prepareStudioEvent) and
    # are surfaced to user code as attribute access on a `secrets` object,
    # matching the Studio code-editor hint ("Use secrets.NAME syntax").

    @unit
    Scenario: a configured project secret is readable as secrets.NAME
      Given the workflow carries secret "CLOUDFLARE_ACCESS_CLIENT_ID" = "id-123"
      And a code node whose body returns {"token": secrets.CLOUDFLARE_ACCESS_CLIENT_ID}
      When the engine invokes the node
      Then the node's output equals {"token": "id-123"}
      And the node's status is "success"

    @unit
    Scenario: referencing an undefined secret raises AttributeError, not NameError
      Given the workflow carries secret "PRESENT" = "yes"
      And a code node whose body returns {"x": secrets.ABSENT}
      When the engine invokes the node
      Then the node's status is "error"
      And the error message contains "ABSENT"

    @unit
    Scenario: with no project secrets the `secrets` name is left undefined (Python parity)
      Given the workflow carries no secrets
      And a code node whose body returns {"x": secrets.ANYTHING}
      When the engine invokes the node
      Then the node's status is "error"
      And the error message contains "secrets"

    # Stored stdout and stderr ride along on execution events, traces and
    # logs exactly as node errors do, so a printed credential is exposed as
    # widely as one echoed in an error message.
    @unit
    Scenario: Secret values are scrubbed from stored code node stdout and stderr
      Given the workflow carries secret "API_TOKEN" = "sk-live-abc123"
      And the run carries parameter "REGION" = "eu-central"
      And a code node whose body prints both to stdout, and the secret to stderr
      When the engine invokes the node
      Then the stored stdout shows the secret value as "[redacted]"
      And the stored stderr shows the secret value as "[redacted]"
      And the stored stdout still contains "eu-central", because a run parameter is not a credential

  Rule: What the interpreter wrote to stderr explains a runner failure, without leaking a secret

    # Only the last 64 KiB of interpreter stderr is read, and only when no result
    # exists. The cut falls inside no secret, invalid UTF-8 is replaced before
    # matching, and a secret cut off at the end is dropped, even an ordinary
    # tail such as "1000" for a secret "0000", on purpose: a leak is worse than
    # a lost byte; a partial inside a match stays.
    @unit
    Scenario: A runner error carries the end of the interpreter stderr
      Given a runner that exits without writing a result and wrote to stderr
      When the runner fails
      Then the error message is the exit reason followed by the end of that stderr
      And the stderr part of the message is bounded
      And a stderr that is one long line keeps the end of that line

    @unit
    Scenario: The error message carries the end of a stderr longer than the cap
      Given a runner that exits without writing a result and wrote more stderr than the cap
      When the runner fails
      Then the error message carries the final lines of that stderr, not the first

    @unit
    Scenario: A cut interpreter stderr starts with a truncation marker
      Given a runner that wrote more stderr than the cap
      When the interpreter stderr is read back
      Then the stored stderr starts with "[stderr truncated]" and keeps the end
      And the kept text is the last 64 KiB even when it has no newline

    @unit
    Scenario: A secret cut off at the end of the stderr is never partly shown
      Given the workflow carries a secret
      And the runner wrote a stderr that ends partway through that secret
      When the interpreter stderr is read back
      Then no fragment of that secret is shown

    @unit
    Scenario: A secret split by an invalid byte is never joined
      Given the workflow carries a secret
      And the runner wrote a stderr in which an invalid byte splits that secret
      When the interpreter stderr is read back
      Then the stored stderr shows the replacement character where the byte was
      And the secret is not shown joined

    @unit
    Scenario: A secret is scrubbed from stderr in its JSON-escaped forms
      Given the workflow carries a secret with quotes, newlines and non-ASCII characters
      And the runner wrote that secret to stderr raw, as Go JSON and as Python JSON
      When the interpreter stderr is redacted
      Then none of the three forms is shown and each reads "[redacted]"

    @unit
    Scenario: A secret that crosses the stderr cap is never partly shown
      Given the workflow carries secrets of different lengths, one of them one character long
      And the runner wrote a stderr in which a long secret starts before the kept part and ends inside it
      When the runner fails
      Then the stored stderr and the error message show no fragment of that secret
      And the stored stderr starts with "[stderr truncated]"

  Rule: A run's own LangWatch credential reaches user code through the environment

    # Project secrets never travel in the environment. The one exception is
    # the credential the run itself mints for the sandbox: it belongs to one
    # run, reaches the project's agent cache and nothing else, and expires by
    # itself. It travels in the environment because that is where the
    # LangWatch SDK reads LANGWATCH_API_KEY and LANGWATCH_ENDPOINT, so any
    # other place would mean every agent wiring it up by hand.

    @unit
    Scenario: the run's credential and endpoint reach user code
      Given the run carries a sandbox key
      And the engine knows the LangWatch endpoint
      When the engine invokes a code node
      Then user code reads the sandbox key as LANGWATCH_API_KEY
      And user code reads the endpoint as LANGWATCH_ENDPOINT
      And user code reads LANGWATCH_SKIP_OTEL_SETUP as "true", because the run already reports the row

    @unit
    Scenario: a run with no sandbox key gets no LangWatch environment at all
      Given the run carries no sandbox key
      And the engine knows the LangWatch endpoint
      When the engine invokes a code node
      Then user code reads none of the three variables
      # An endpoint with no key gives agent code half a credential and one
      # failure it cannot act on.

    @unit
    Scenario: a sandbox key with no endpoint is not injected either
      Given the run carries a sandbox key
      And the engine does not know the LangWatch endpoint
      When the engine invokes a code node
      Then user code reads none of the three variables

    @unit
    Scenario: the engine's own LangWatch key never reaches user code
      Given the engine's environment carries its own LANGWATCH_API_KEY
      And the run carries no sandbox key
      When the engine invokes a code node
      Then user code reads no LANGWATCH_API_KEY

    @unit
    Scenario: The sandbox key is scrubbed from stored code node stdout and stderr
      Given the run carries a sandbox key
      And a code node whose body prints the whole environment
      When the engine invokes the node
      Then the stored stdout shows the sandbox key as "[redacted]"
      And the stored stderr shows the sandbox key as "[redacted]"

    # A node error carries the exception text and the traceback the runner
    # captured, and it travels the same execution events, traces and logs the
    # stored output travels. An exception raised inside a call that carries the
    # credential quotes it, so the error is scrubbed the same way.
    @unit
    Scenario: The sandbox key is scrubbed from a code node error
      Given the run carries a sandbox key
      And a code node whose body raises an exception that quotes the sandbox key
      When the engine invokes the node
      Then the node error message shows the sandbox key as "[redacted]"
      And the node error traceback shows the sandbox key as "[redacted]"

  # The former "identical outputs on Go and Python" parity scenario was removed:
  # the Python langwatch_nlp engine has been removed (see _shared/contract.md —
  # nlpgo is the sole NLP engine), so /studio/execute_sync no longer exists and
  # there is no second engine to compare against.

  Rule: The failure shape the TypeScript scenario adapter classifies on stays stable

    # langwatch#3439. The TS SerializedCodeAgentAdapter decides "user code
    # failed" vs "our infra failed" from this endpoint's response. It once
    # classified against a FastAPI envelope this engine has never served, and
    # nothing caught it because the TS side mocked the response by hand. These
    # scenarios pin the shape the adapter depends on, from the engine side.

    @integration
    Scenario: a failing code block is reported as a 200 the TS adapter can classify
      Given a code node whose body raises a Python exception
      When the engine invokes the node
      Then the HTTP response status is 200, not an error status
      And the response status field is "error"
      And the error carries the raised exception class as its type
      And the error carries a message, a traceback, and the failing node id
      And the error type is not one the TS adapter treats as an infra failure

    @integration
    Scenario: an unparseable workflow is reported with a type the TS adapter treats as infra
      Given a workflow whose nodes cannot be parsed
      When the engine is asked to execute it
      Then the response status field is "error"
      And the error type is "invalid_workflow"

  Rule: The engine hides its process files, or says plainly that it cannot

    # AWS Lambda's seccomp answers EPERM to prctl(PR_SET_DUMPABLE). There the
    # image ships the engine, the adapter and python execute-only, and exec
    # makes each non-dumpable instead. The engine checks the outcome once at
    # start-up and no setting runs code blocks without it; see
    # _shared/contract.md §7.

    @integration
    Scenario: a platform that lets the engine hide its process files runs code blocks in strict mode
      Given the platform accepts PR_SET_DUMPABLE
      When a trivial code block runs
      Then it returns its value
      And the runner must hide itself or the run fails

    @integration
    Scenario: a platform that refuses the hide step runs code blocks when the image ships the engine and python execute-only
      Given the platform refuses PR_SET_DUMPABLE
      And the engine and the interpreter are files their user can execute but not read
      When a trivial code block runs
      Then it returns its value
      And the runner finds itself hidden by exec, without loading ctypes, and continues
      And user code finds a value a readable process holds under a name the check ignores, and is refused that process's memory and its own by the path, a doubled slash, an alias through /proc/self/root, a pathlib path, a directory descriptor, an opener on one, a /proc/self/fd path to one, a bytes path, a relative path, a symlink and a symlink to its /proc directory
      And user code still reads and writes its own files by str or pathlib, one named mem among them

    @regression @integration
    Scenario: a platform that refuses the hide step serves no code blocks when the engine's binary is readable
      Given the platform refuses PR_SET_DUMPABLE
      And the engine's binary is readable
      When a code block runs
      Then the code block is refused, and the engine keeps the reason for its log: the engine's process files are readable by user code
      And the other block types keep working

    @regression @integration
    Scenario: a platform that refuses the hide step serves no code blocks when the interpreter is readable
      Given the platform refuses PR_SET_DUMPABLE
      And the engine is execute-only but the interpreter is readable
      When a code block runs
      Then the code block is refused, and the engine keeps the reason for its log: the interpreter cannot hide a run
      And the runner on its own still fails its hide step

    @integration
    Scenario: a platform that refuses the hide step and PR_GET_DUMPABLE still tells a hidden process from a readable one
      Given the platform refuses PR_SET_DUMPABLE and PR_GET_DUMPABLE
      When the engine and the runner check their outcome by who owns their /proc files
      Then an execute-only engine and interpreter run code blocks in strict mode
      And a readable engine disables code blocks, and a readable runner fails its run

    # A shell or IDE that exports AWS_* is readable to code blocks too, and no
    # execute-only binary fixes that, so the reason says what does.
    @regression @integration
    Scenario: a credential in the environment that starts the engine disables code blocks with advice to start it without one
      Given the platform accepts PR_SET_DUMPABLE
      And the process that started the engine holds a cloud credential in its environment
      When a code block runs
      Then the code block is refused, and the reason kept for the log names that process and the variable
      And the advice is to stop that process and start the engine from a process started without the variable, since unsetting it there leaves it in that process's /proc environment

    @regression @integration
    Scenario: a credential held in another PID namespace disables code blocks with advice that fits it
      Given a readable process in another PID namespace holds a cloud credential in its environment
      When a code block runs
      Then the code block is refused, and the reason kept for the log names that process and the variable
      And the advice is to stop it, or run the engine in a PID namespace of its own with its own /proc mounted

    # A workload identity (EKS IRSA, Azure workload identity, a Google service
    # account key) lives in a file, not in a variable. The engine's own
    # environment is hidden from user code, but the file is not: it runs as the
    # same user, and the public token exchange needs no other secret.
    @regression @integration
    Scenario: a cloud credential file the engine's environment names disables code blocks
      Given the platform accepts PR_SET_DUMPABLE
      And the engine's environment names a cloud credential file, such as AWS_WEB_IDENTITY_TOKEN_FILE
      And the engine's user can read that file
      When a code block that reads that file runs
      Then the code block is refused, and the reason kept for the log names the variable and the file, and no part of the file
      And the advice is to run code blocks on an NLP service without that workload identity

    @regression @integration
    Scenario: a cloud credential file at the platform's usual path disables code blocks
      Given the platform accepts PR_SET_DUMPABLE
      And a file the engine's user can read sits where a platform mounts a workload identity token
      When a code block runs
      Then the code block is refused, and the reason kept for the log names the file

    @integration
    Scenario: a cloud credential file the engine's user cannot read leaves code blocks running
      Given the engine's environment names a cloud credential file its user cannot read
      When a trivial code block runs
      Then it returns its value

    @regression @unit
    Scenario: a credential file path that is not a regular file neither blocks the engine nor disables code blocks
      Given a credential path names a directory, a missing file or a FIFO with no writer
      When the engine checks it at start-up
      Then the check returns at once and counts none of them as a readable credential file

    @unit
    Scenario: the credential file check looks for every variable and path the shared list names
      Given the shared list of cloud credential file variables and usual paths
      Then the exposure check looks for exactly those variables and paths

    @regression @integration
    Scenario: a code block refused by the server tells its author nothing about the server
      Given a server whose code blocks are disabled because of what user code could read there
      When a code block runs
      Then its error says this LangWatch server cannot run code and to ask the administrator
      And the error names no process, variable or file of the server
      And the engine's start-up record names what is exposed

    @integration
    Scenario: the engine reports its hide mode once at start-up
      Given a platform that accepts the hide step, or refuses it with an execute-only or a readable image
      When the code block executor is built
      Then exactly one nlpgo_code_block_hide_mode record carries the mode
      And the record is at info when the mode is strict and at warn, naming what is exposed, otherwise

  Rule: On AWS Lambda, user code cannot obtain the runner's cloud credentials

    # Lambda puts the function role's credentials into the environment of the
    # runtime (the engine) and of every extension (the web adapter), all
    # running as the code block's own user with no namespace between them.

    @integration
    Scenario: on AWS Lambda, user code finds no cloud credential in its own environment
      Given the engine runs on AWS Lambda with the role's credentials in its environment
      When a code block lists its own environment
      Then it finds no AWS_ variable and no credential value

    @regression @integration
    Scenario: on AWS Lambda, user code cannot read the runner's process files
      Given the engine runs on AWS Lambda from a readable binary
      When the code block executor is built
      Then code blocks refuse to run, so no code reads the engine's environment or memory

    @regression @integration
    Scenario: on AWS Lambda, user code cannot read another process that holds the credentials
      Given the engine and python are execute-only
      And the web adapter runs beside the engine from a readable binary with the role's credentials
      When the code block executor is built
      Then code blocks refuse to run, naming the process and the variable it holds

    @regression @unit
    Scenario: on AWS Lambda, the web adapter starts without the role's credentials
      Given the image starts the web adapter through a readable launcher in /opt/extensions
      When Lambda starts the extension with the role's credentials in its environment
      Then the adapter runs execute-only with every other variable but none of the role's credentials

    # Lambda also refuses PR_SET_CHILD_SUBREAPER, so an orphan lands on PID 1
    # and the sweep cannot claim one that scrubbed the run's marks; the run is
    # kept in its process group instead.
    @regression @integration
    Scenario: on AWS Lambda, nothing user code starts outlives its run
      Given the platform refuses PR_SET_CHILD_SUBREAPER
      When user code starts a process in a session of its own, in a process group of its own, or double forks one
      Then the new session and the new process group are refused
      And the process is gone once the run returns
      And a runner on a machine it has no syscall table for refuses to confine the run rather than guess

    # AWS Lambda also refuses PR_SET_NO_NEW_PRIVS, so the runner cannot install
    # the filter; the engine probes this once at start-up and sweeps instead.
    @regression @integration
    Scenario: on AWS Lambda, a run the platform will not confine still leaves nothing behind
      Given the platform refuses PR_SET_CHILD_SUBREAPER, PR_SET_NO_NEW_PRIVS and the seccomp filter
      When user code starts a process in a session of its own, with no mark of the run it can be read by
      Then the run still runs and the new session is allowed
      And the process is gone once the run returns, and once it times out
      And user code still reads no process that holds the role's credentials, though it reads one that holds the value under another name

    # A sweep kills orphans by age, which is safe only in a sandbox that holds
    # nothing else of this user's, as Lambda's does.
    @regression @unit
    Scenario: off AWS Lambda, teardown never sweeps for strays
      Given the platform refuses both adopting orphans and confining a run
      When the engine runs anywhere but AWS Lambda
      Then runs are torn down by their process group alone, never by a sweep

    @regression @unit
    Scenario: off AWS Lambda, an engine that is its container's PID 1 claims no orphan by adoption alone
      Given the engine is its container's PID 1 and the subreaper flag took
      When teardown finds an orphan that carries neither the run's token nor its directory
      Then the orphan is left running
      And an orphan still running the run's interpreter command line, a fork that never exec'd, is claimed
      And a child of the engine that has exited is collected, unless it is a running execution's interpreter
      And an engine that is not PID 1 still claims an orphan it adopted
      And on AWS Lambda the stray sweep still claims an orphan of init

    # PID 1 adopts every orphan in the container, so an escapee that exec'd
    # with neither mark is tied to no run: the run is kept in its group instead.
    @regression @unit
    Scenario: an engine that is its container's PID 1 confines each run where the platform allows it
      Given the engine is its container's PID 1, the subreaper flag took and the interpreter is readable
      When the engine chooses how runs are torn down
      Then the process group alone is not enough
      And each run is confined to its process group where the platform allows a seccomp filter

    @regression @unit
    Scenario: teardown signals a swept process only while its pid still names it
      Given teardown read a process to kill
      When that pid now names a process that started at another time
      Then teardown does not signal it
      And where the platform refuses pidfds it checks the start time again just before a plain kill, which narrows the window to that one call but cannot close it

    @unit
    Scenario: the start-up record names what the platform refused
      When the code block executor is built
      Then nlpgo_code_block_hide_mode names the answer to PR_SET_DUMPABLE, PR_SET_CHILD_SUBREAPER and the prctl that refused confinement

    @regression @unit
    Scenario: the web adapter launcher strips every credential the exposure check looks for
      Given the variables the engine counts as a workload credential
      When the launcher starts the adapter with each of them set
      Then the adapter gets none of them

    @regression @unit
    Scenario: only the Lambda image ships the code-block interpreter execute-only
      Given infra/docker/Dockerfile.go-services
      Then the lambda stage copies python3.11 with a mode that leaves others no read
      And no other stage does, so user code keeps setsid and setpgid where the engine runs below an init that let it adopt orphans

    @integration
    Scenario: a run from an execute-only interpreter leaves nothing behind while an older run is live
      Given the interpreter is execute-only, so the marks teardown reads are closed
      And an older run is still live
      When user code starts a process that leaves the run's session
      Then the run is kept in its process group
      And the process is gone once the run returns, and the older run finishes untouched

    # A second layer: the boundary is that an invocation carries only the
    # project's own run. The hook shares the interpreter with user code, so
    # code that runs while it judges and holds a frame gets past it (contract §7).
    @regression @integration
    Scenario: on AWS Lambda, the runner refuses user code the usual routes to the Lambda runtime API
      Given AWS_LAMBDA_RUNTIME_API names a listener on this machine
      When user code tries urllib, a socket by address and by name, TCP fast open, the unspecified address, a link-local address, a socket subclass that lies about its family, a patched address parser, ctypes and a pointer built from its types, another program, a shell, a forked, multiprocessing or spawned child, a sub-interpreter and the unaudited fork_exec (also from a re-created built-in, a renamed extension module or a re-created _imp)
      And user code edits what the runner's guards close over, reads each guard's code, defaults or closure, takes the module creator or the judge from a refused call's traceback, walks the garbage collector or installs a tracer
      And user code hands the module creator a spec whose name property walks to the guard's frame, and calls the judge from a refused call's traceback with its own callable or argument sequence
      And user code gives the signal relay code that would hand its handler the frame
      And another thread's judgement in progress refuses nothing on this one
      Then every route is refused and the listener sees no connection
      And an ordinary loopback service stays reachable

    @regression @integration
    Scenario: on AWS Lambda, user code cannot run bytecode it supplies
      Given AWS_LAMBDA_RUNTIME_API names a listener on this machine
      When user code builds or replaces a code object, unmarshals one from bytes or a file, imports a cached module file it wrote, or hands crafted bytes to the frozen-module loader
      And a signal handler or a finaliser tries to unmarshal code while library modules load
      Then each is refused, the signal handler is handed no frame, and the frozen-module loader ignores the bytes
      And a cached file it wrote beside its own source is ignored and the source is compiled
      And library and frozen modules still import, and asyncio runs and puts its SIGINT handler back
      And types.coroutine leaves an async def as it is, and wraps a generator function, which then cannot yield from a native coroutine

    @unit
    Scenario: the egress proxy never dials the Lambda runtime API, whatever the allow-list admits
      Given AWS_LAMBDA_RUNTIME_API names a loopback address and the operator allows loopback destinations
      When a run asks the egress proxy for the API's port at a loopback, unspecified or mapped address, or by a name that resolves there
      Then the proxy refuses it before it dials
      And a connection that lands on the API anyway is closed unused
      And every other destination is left to the operator's policy

    @unit
    Scenario: a runtime API endpoint given by name is fenced at the address it resolves to
      Given AWS_LAMBDA_RUNTIME_API names its host by name
      When the code block executor is built
      Then the runner is handed the address that name resolves to

    @regression @unit
    Scenario: on AWS Lambda, a readable interpreter disables code blocks
      Given AWS_LAMBDA_RUNTIME_API is set and the interpreter is readable
      When the code block executor is built
      Then code blocks are disabled, naming the interpreter, since a runner that loads ctypes to hide itself cannot be fenced
      And an execute-only interpreter is not refused for it

    @integration
    Scenario: on AWS Lambda, the runner's loopback listener serves no credential and no debug route
      Given the engine serves its routes on loopback
      When a code block requests /env, /debug/pprof/, /metrics, /healthz, /readyz, /startupz and /go/version
      Then no response carries a credential
      And /env, /debug/pprof/ and /metrics are not served
      And /healthz, /readyz, /startupz and /go/version each reach their handler
