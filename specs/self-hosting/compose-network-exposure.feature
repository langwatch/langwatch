Feature: The self-hosted Docker Compose stack publishes only the app to the network
  As someone running LangWatch with infra/compose.yml on a server
  I want the datastores and the internal services to stay off the network
  so that only the LangWatch app answers from another machine

  # Docker writes its own iptables rules for published ports, ahead of host
  # firewalls such as ufw, so a port published on every interface is reachable
  # even when the firewall denies it. Guide: docs/self-hosting/deployment/docker-compose.mdx

  @unit
  Scenario: Only the app is published on every interface
    Given the self-hosted compose file
    When its published ports are read
    Then the app publishes 5560 on every interface
    And postgres and clickhouse publish their ports on 127.0.0.1 only
    And langwatch_nlp, redis and the workers publish no port

  @unit
  Scenario: The stack runs no langevals
    Given the self-hosted compose file
    When its services are read
    Then there is no langevals service
    And the app and the workers get no LANGEVALS_ENDPOINT

  @unit
  Scenario: The Postgres password comes from POSTGRES_PASSWORD
    Given the self-hosted compose file
    When Postgres and the app's database URL are read
    Then Postgres takes its password from POSTGRES_PASSWORD
    And the app and the workers connect with that same password
    And an unset POSTGRES_PASSWORD falls back to the password existing installs were created with
    And langwatch_nlp, which never connects to the datastores, gets neither datastore password

  @unit
  Scenario: Development and test compose files publish datastores on loopback only
    Given the development and agentic e2e compose files
    When their datastore and internal service ports are read
    Then every one of them is published on 127.0.0.1
