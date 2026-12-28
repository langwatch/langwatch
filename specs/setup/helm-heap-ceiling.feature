Feature: The JavaScript heap of the app, the worker and the upgrade Jobs follows their container memory limit
  As someone running LangWatch on my own cluster,
  I want the app, the worker and the upgrade Jobs to use the memory their containers are given,
  so that a heavy request or job does not kill them with half their memory unused.

  Node sizes its JavaScript heap at about half the memory it can see. A worker
  limited to 4Gi therefore had a heap ceiling near 2 GiB while it idled at 1.6 to
  2.0 GiB, and one large evaluation took it past the ceiling with 2 GiB of its
  container still free. A ceiling at three quarters of the limit leaves a quarter for
  memory outside the heap: buffers, sockets and the runtime itself. The app gets the
  same ceiling, since the worker is given everything the app is given.

  # Verified by rendering the chart: tools/chartheap (go run ./cmd/chartheap in the chart workflow)
  # (template: langwatch.heapCeilingEnv in templates/_helpers.tpl).

  Rule: The ceiling follows the memory limit

    @e2e
    Scenario: The app and the worker with a memory limit get a heap of three quarters of it
      Given the app and the workers have a memory limit
      When the chart renders
      Then each is started with a heap ceiling of 75 percent of its memory

    @e2e
    Scenario: With no memory limit the app and the worker keep Node's own heap size
      Given the app and the workers have no memory limit
      When the chart renders
      Then neither is started with a heap ceiling of the chart's

  Rule: The operator stays in charge

    @e2e
    Scenario: The operator's own Node options win
      Given the operator sets NODE_OPTIONS in the app's or the workers' extra environment
      When the chart renders
      Then each process that gets that environment starts with the operator's NODE_OPTIONS as its only one

    @e2e
    Scenario: The operator can turn the ceiling off
      Given the operator turns the chart's heap ceiling off, as when NODE_OPTIONS comes from extraEnvFrom
      When the chart renders
      Then neither the app, the worker nor the upgrade Jobs are started with a heap ceiling of the chart's

  Rule: The upgrade Jobs size their own heap

    The migration Job runs the same Node process as the app on the new image, and
    an upgrade across several releases can need more memory than serving does.
    Without its own values it takes the larger of its default and the app's size,
    so trimming the app does not starve it and raising the app still reaches it.

    @e2e
    Scenario: The upgrade Jobs get a heap of three quarters of their own memory limit
      Given the chart renders the migration Job and the other upgrade Jobs on the app image
      When the chart renders
      Then each is started with a heap ceiling of 75 percent of its memory

    @e2e
    Scenario: Trimming the app's memory leaves the migration Job's memory alone
      Given the operator lowers the app's memory limit to 2Gi
      When the chart renders
      Then the migration Job keeps its own 4Gi memory limit and its heap ceiling

    @e2e
    Scenario: The operator's Node options reach the migration Job
      Given the operator sets NODE_OPTIONS in the app's extra environment
      When the chart renders
      Then the migration Job starts with the operator's NODE_OPTIONS as its only one

    @e2e
    Scenario: A raised app memory limit still reaches the migration Job
      Given the operator raises the app's memory limit to 8Gi and gives the migration Job no resources of its own
      When the chart renders
      Then the migration Job gets the 8Gi memory limit and its heap ceiling

    @e2e
    Scenario: An upgrade reusing values from before the migration Job's own resources sizes it by default
      Given the values of an earlier release, reused on upgrade, have no migration Job resources
      When the chart renders
      Then the migration Job gets the default 4Gi memory limit and its heap ceiling

    @e2e
    Scenario: The migration Job's own resources win over the app's
      Given the operator sets the migration Job's memory limit to 6Gi and the app's to 8Gi
      When the chart renders
      Then the migration Job gets the 6Gi memory limit and its heap ceiling
