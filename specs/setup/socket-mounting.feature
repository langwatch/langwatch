Feature: Sockets are declared like routes and mounted by the process
  As an operator running the api process
  I want every module's socket served from one upgrade listener
  So that the connected agents and the local folder reach the paths main served

  # ARCHITECTURE.md §8: a module declares its WebSocketProtocol; the process
  # opens one upgrade router and mounts every installed module's protocols, as
  # it mounts REST. Main's shape: platform/app/src/server/websockets/upgrade-router.ts.

  Rule: The api process opens one upgrade router

    @unit
    Scenario: An upgrade to a mounted protocol's path reaches that protocol
      Given protocols are mounted at the agent path and the local folder path
      When a client upgrades to each path
      Then each upgrade reaches its own protocol with its own application and headers

    @unit
    Scenario: An upgrade to a path no protocol mounted is answered 404
      When a client upgrades to a path no protocol declared
      Then the upgrade is answered 404 and the socket is closed

    @unit
    Scenario: Two protocols on one path are refused
      Given a protocol is mounted at a path
      When a second protocol is mounted at the same path
      Then the mount is refused naming the path

    @unit
    Scenario: An upgrade with no upgrade router is answered 404
      Given a server that was given no upgrade router
      When a client upgrades
      Then the upgrade is answered 404

    @unit
    Scenario: The upgrade router receives every upgrade and closes before the door
      Given a server with an upgrade router
      When a client upgrades and the server then shuts down
      Then the router received the upgrade
      And the router was closed

    @unit
    Scenario: A second upgrade router is refused
      When a server is given a second upgrade router
      Then it refuses by name

    @unit
    Scenario: A draining server answers an upgrade 503
      Given a server that is shutting down with a drain still running
      When a client upgrades
      Then the upgrade is answered 503 and never reaches the router

    @unit
    Scenario: A client that resets while the upgrade router holds its socket leaves the server answering
      Given a server whose upgrade router holds the socket without answering
      When a client upgrades and resets the connection
      Then the server keeps answering the next upgrade

  Rule: The kernel mounts a declared socket only where the api opened a router

    @unit
    Scenario: A declared socket mounts on the api process's upgrade router
      Given a module declares a socket among its transports
      When the api process boots with an upgrade router
      Then the socket is mounted on it, bound to the module's own application

    @unit
    Scenario: An api process without an upgrade router refuses a declared socket by name
      When the api process boots with REST doors but no upgrade router
      Then boot is refused naming the module and the WebSocket protocol

    @unit
    Scenario: The worker never mounts a declared socket
      When the worker boots the same module
      Then no door is opened and boot succeeds

  Rule: A socket handed on unopened is a raw-socket door the worker hosts on its own port

    @unit
    Scenario: A declared raw-socket door mounts on the worker's own port
      Given a module declares a raw-socket door among its transports
      When the worker boots with a raw-socket host
      Then the door is mounted on it, bound to the module's own application

    @unit
    Scenario: The api process never mounts a raw-socket door
      When the api process boots the same module with its doors open
      Then the raw-socket door is not mounted on any of them

    @integration
    Scenario: An upgrade on a declared pattern reaches the handler with its captured values
      Given a raw-socket door declared at "/twilio/:nonce"
      When a client upgrades "/twilio/abc"
      Then the handler receives the raw socket with nonce "abc"

    @integration
    Scenario: An upgrade no pattern matches is refused 404 and the liveness path answers
      When a client upgrades "/elsewhere" and requests "/healthz"
      Then the upgrade is refused 404 and the liveness path answers 200

    @integration
    Scenario: An upgrade whose address cannot be read is answered 400 and the door keeps answering
      When a client upgrades "//[", "//[/../twilio/abc" or "http://["
      Then each upgrade is answered 400 and its socket closed
      And the next upgrade to "/twilio/abc" still reaches the handler

    @integration
    Scenario: A door handler that throws has its socket closed and the door keeps answering
      Given a raw-socket door whose handler throws
      When a client upgrades to it
      Then the socket is closed
      And the next upgrade to "/twilio/abc" still reaches the handler

    @integration
    Scenario: A client that resets while a door holds its socket leaves the door answering
      Given a raw-socket door whose handler holds the socket without answering
      When a client upgrades to it and resets the connection
      Then the next upgrade to "/twilio/abc" still reaches the handler

  Rule: A request answered over the raw Node request is a raw HTTP door the api answers first

    @unit
    Scenario: A declared raw HTTP door mounts on the api process, bound to its module's application
      Given a module declares a raw HTTP door among its transports
      When the api process boots with a raw HTTP host
      Then the door is mounted on it, bound to the module's own application

    @unit
    Scenario: An api process without a raw HTTP host refuses a declared door by name
      When the api process boots with REST doors but no raw HTTP host
      Then boot is refused naming the module and the raw HTTP protocol

    @unit
    Scenario: The worker never mounts a raw HTTP door
      When the worker boots the same module
      Then no raw HTTP door is mounted

    @integration
    Scenario: A request on a claimed path is answered by the door ahead of the routes
      Given a raw HTTP door claiming "/mcp" and everything beneath "/.well-known/oauth-protected-resource"
      When clients request those paths and others
      Then the claimed ones are answered by the door and every other one reaches the routes

    @integration
    Scenario: A failed raw request is logged with its path and no query
      Given a raw HTTP door that fails a request whose address has a query
      When the failure is logged
      Then the line holds the path that was asked and nothing after it

    @integration
    Scenario: Shutdown closes what every raw HTTP door holds open
      Given a mounted raw HTTP door
      When the process shuts down
      Then the door's close runs once

    @unit
    Scenario: Main's fourteen MCP root paths reach the API through the raw HTTP door
      Given the api surface with a door claiming main's MCP paths and metadata subtrees
      When a client requests each of main's fourteen MCP root paths
      Then every one is answered by the door, none by the browser application

  Rule: The two sockets main served are declared by their modules

    @unit
    Scenario: The agent module declares its socket where main served it
      Then the agent module's transports include a socket at "/api/v1/agents/connect"

    @unit
    Scenario: An upgrade to the agent socket reaches the agent module with its headers
      When an SDK upgrades with authorization, x-project-id and x-agent-instance-token
      Then the agent application accepts the connection with those three values

    @unit
    Scenario: The langy module declares the local folder's socket where main served it
      Then the langy module's transports include a socket at "/api/v1/langy/control/connect"

    @unit
    Scenario: An upgrade to the local folder's socket reaches langy with the session key
      When the command line upgrades with its session key and x-project-id
      Then langy's session key door is asked before the socket opens
      And the langy application accepts the connection with what the door resolved, reading no header

    @unit
    Scenario: An upgrade to the local folder's socket with a refused key answers main's refused frame
      When the command line upgrades with no key, an invalid key, the wrong kind of key or a key bound to no conversation
      Then the socket opens and carries main's refused frame with its code and message
      And it closes with code 1008 naming the refusal code

  Rule: A socket may sit behind its module's own session key door (Alex, round 86, E2)

    @unit
    Scenario: A socket behind the session key door is admitted by the module's own door
      Given a protocol that declares the session key door and a module that bound one
      When a client upgrades with a session key
      Then the module's door is asked before the socket opens
      And the handler is handed the door's session, parsed by the protocol's schema
      And a refused key still opens the socket and is handed to the protocol's own refuse
      And an upgrade to a protocol whose module bound no session key door is answered 503

  Rule: A socket behind the project door survives an address it cannot read

    @integration
    Scenario: An upgrade to a project-door socket whose address cannot be read opens for a refusal
      When a client upgrades to a project-door socket at an address carrying credentials
      Then the socket opens and is handed to the protocol's own refuse
      And the next upgrade is still admitted
