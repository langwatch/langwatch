// Package sqlaccesse2e runs two native ClickHouse servers that share one
// Keeper, both configured by ch-config with CLICKHOUSE_SQL_ACCESS_STORAGE,
// and checks that SQL access entities and named collections reach both
// replicas without a password reaching a log, Keeper or the disk (ADR-259).
package sqlaccesse2e

import (
	"os"
	"testing"
)

const adminUser = "langwatch_admin"

type server struct {
	dir      string
	httpPort int
	tcpPort  int
	logPath  string
}

// cluster is two replicas and the Keeper they share, with the passwords the
// stages create; the last stage checks none of them leaked.
type cluster struct {
	binary             string
	keeperPort         int
	a, b               *server
	defaultPassword    string
	adminPassword      string
	probePassword      string
	rotatedPassword    string
	collectionPassword string
}

func (c *cluster) asDefault(s *server, sql string) (string, error) {
	return query(s, "default", c.defaultPassword, sql)
}

func (c *cluster) asAdmin(s *server, sql string) (string, error) {
	return query(s, adminUser, c.adminPassword, sql)
}

func (c *cluster) secrets() map[string]string {
	return map[string]string{
		"probe user password":   c.probePassword,
		"rotated user password": c.rotatedPassword,
		"collection password":   c.collectionPassword,
		"admin password":        c.adminPassword,
	}
}

// @scenario "SQL access entities and named collections reach every replica without a password in any log"
func TestSQLAccessStorageAcrossTwoReplicas(t *testing.T) {
	binary := os.Getenv("CH_SQL_ACCESS_E2E_BINARY")
	if binary == "" {
		t.Skip("CH_SQL_ACCESS_E2E_BINARY not set; run `make e2e-sql-access` (needs a clickhouse binary)")
	}
	c := &cluster{
		binary:             binary,
		defaultPassword:    randomHex(t, 24),
		adminPassword:      randomHex(t, 24),
		probePassword:      "probe" + randomHex(t, 16),
		rotatedPassword:    "rotated" + randomHex(t, 16),
		collectionPassword: "pgsecret" + randomHex(t, 16),
	}
	c.keeperPort = startKeeper(t, binary)
	c.a = c.startReplica(t, "a")
	c.b = c.startReplica(t, "b")

	t.Run("default runs no access DDL", c.defaultRunsNoAccessDDL)
	t.Run("a user created on one replica logs in on the other", c.userReachesTheOtherReplica)
	t.Run("a rotation adds the new password before the old one goes", c.rotationIsAdditive)
	t.Run("a named collection created on one replica is usable on the other", c.collectionReachesTheOtherReplica)
	t.Run("a replica started later reads the users and collections at boot", c.lateReplicaReadsEverything)
	t.Run("no password reaches a log, Keeper or the disk", c.noPasswordLeaks)
}

func (c *cluster) startReplica(t *testing.T, name string) *server {
	return startServer(t, c.binary, name, c.defaultPassword, c.adminPassword, c.keeperPort)
}
