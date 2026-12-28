Feature: Live updates reach only the people allowed to read them
  As a customer with private data in LangWatch
  I want every live update to ask who is reading before it sends anything
  So that an open stream shows a person no more than the page behind it does

  A live update is a subscription served at two addresses, /api/sse/ and /api/trpc/.
  An event stream answers 200 before its procedure runs, so a refusal arrives as an
  error frame inside the stream and the stream then closes. The list of live updates is
  read from the installed modules, so a new one is held to these scenarios by default.

  Rule: A live update asks who is reading before it reads or subscribes to anything

    @integration
    Scenario: A signed-out caller receives no live update while a member receives it
      Given a member of a project is receiving a live update
      When a signed-out caller opens the same live update at either address
      Then the caller receives only a refusal to authenticate, and the stream closes
      And nothing is subscribed to for the caller
      And the member goes on receiving updates

    @integration
    Scenario: A member of another organization receives no live update
      Given updates are being published for a project
      When a signed-in member of another organization opens a live update of that project
      Then the caller receives only a permission refusal, and the stream closes
      And nothing is subscribed to for the caller
