package sqlaccesse2e

import (
	"fmt"
	"os"
	"strings"
	"testing"
)

const pgProbeTable = "CREATE TABLE IF NOT EXISTS pg_probe (a Int32) " +
	"ENGINE = PostgreSQL(lwql_postgres_probe, table = 't')"

func (c *cluster) defaultRunsNoAccessDDL(t *testing.T) {
	for _, sql := range []string{
		"CREATE USER refused_probe IDENTIFIED WITH no_password",
		"CREATE NAMED COLLECTION refused_probe AS host = 'h'",
	} {
		if _, err := c.asDefault(c.a, sql); err == nil || !strings.Contains(err.Error(), "ACCESS_DENIED") {
			t.Errorf("%s was not refused for default: %v", sql, err)
		}
	}
}

func (c *cluster) userReachesTheOtherReplica(t *testing.T) {
	mustRun(t, c.asAdmin, c.a,
		fmt.Sprintf("CREATE USER sql_probe IDENTIFIED WITH sha256_password BY '%s'", c.probePassword),
		"GRANT SELECT ON system.one TO sql_probe",
	)
	eventually(t, "sql_probe on replica b", func() error {
		storage, err := c.asDefault(c.b, "SELECT storage FROM system.users WHERE name = 'sql_probe'")
		if err != nil {
			return err
		}
		if storage != "replicated" {
			return fmt.Errorf("storage %q, want replicated", storage)
		}
		_, err = query(c.b, "sql_probe", c.probePassword, "SELECT 1")
		return err
	})
}

func (c *cluster) rotationIsAdditive(t *testing.T) {
	mustRun(t, c.asAdmin, c.a, fmt.Sprintf(
		"ALTER USER sql_probe ADD IDENTIFIED WITH sha256_password BY '%s' VALID UNTIL '2099-01-01 00:00:00'",
		c.rotatedPassword))
	eventually(t, "both passwords on replica b", func() error {
		for _, pw := range []string{c.probePassword, c.rotatedPassword} {
			if _, err := query(c.b, "sql_probe", pw, "SELECT 1"); err != nil {
				return err
			}
		}
		return nil
	})
	mustRun(t, c.asAdmin, c.a, "ALTER USER sql_probe RESET AUTHENTICATION METHODS TO NEW")
	eventually(t, "only the rotated password on replica b", func() error {
		if _, err := query(c.b, "sql_probe", c.probePassword, "SELECT 1"); err == nil {
			return fmt.Errorf("the old password still logs in")
		}
		_, err := query(c.b, "sql_probe", c.rotatedPassword, "SELECT 1")
		return err
	})
}

func (c *cluster) collectionReachesTheOtherReplica(t *testing.T) {
	mustRun(t, c.asAdmin, c.a, fmt.Sprintf(
		"CREATE NAMED COLLECTION lwql_postgres_probe AS host = '127.0.0.1', port = 5432, "+
			"database = 'd', user = 'u', password = '%s'", c.collectionPassword))
	eventually(t, "lwql_postgres_probe on replica b", func() error {
		_, err := c.asDefault(c.b, pgProbeTable)
		return err
	})
	shown, err := c.asAdmin(c.b, "SELECT toString(collection) FROM system.named_collections "+
		"WHERE name = 'lwql_postgres_probe' FORMAT TSVRaw")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(shown, "'password':'[HIDDEN]'") || strings.Contains(shown, c.collectionPassword) {
		t.Errorf("the admin user should see the collection on replica b with its values hidden, got %q", shown)
	}
}

func (c *cluster) lateReplicaReadsEverything(t *testing.T) {
	late := c.startReplica(t, "c")
	eventually(t, "sql_probe and lwql_postgres_probe on replica c", func() error {
		if _, err := query(late, "sql_probe", c.rotatedPassword, "SELECT 1"); err != nil {
			return err
		}
		_, err := c.asDefault(late, pgProbeTable)
		return err
	})
}

func (c *cluster) noPasswordLeaks(t *testing.T) {
	haystacks := append(c.systemLogs(t), c.keeperEntries(t))
	// The console log holds every trace line each server wrote.
	for _, s := range []*server{c.a, c.b} {
		data, err := os.ReadFile(s.logPath)
		if err != nil {
			t.Fatal(err)
		}
		haystacks = append(haystacks, string(data))
	}

	for name, secret := range c.secrets() {
		for _, h := range haystacks {
			if strings.Contains(h, secret) {
				t.Errorf("the %s reached a system table or Keeper", name)
			}
		}
		for _, s := range []*server{c.a, c.b} {
			if path := fileContaining(t, s.dir, secret); path != "" {
				t.Errorf("the %s is on disk in %s", name, path)
			}
		}
	}
}

// systemLogs is query_log then text_log of each replica, after checking they
// hold the statements the stages ran, so an empty log cannot pass the check.
func (c *cluster) systemLogs(t *testing.T) []string {
	for _, s := range []*server{c.a, c.b} {
		mustRun(t, c.asDefault, s, "SYSTEM FLUSH LOGS")
	}
	var logs []string
	for _, s := range []*server{c.a, c.b} {
		for _, sql := range []string{
			"SELECT query FROM system.query_log FORMAT TSVRaw",
			"SELECT message FROM system.text_log FORMAT TSVRaw",
		} {
			out, err := c.asDefault(s, sql)
			if err != nil {
				t.Fatalf("%s: %v", sql, err)
			}
			logs = append(logs, out)
		}
	}
	for _, logged := range []string{"CREATE USER sql_probe", "CREATE NAMED COLLECTION lwql_postgres_probe"} {
		if !strings.Contains(logs[0], logged) {
			t.Fatalf("query_log on replica a lacks %q, the check would prove nothing", logged)
		}
	}
	textLogRows, err := c.asDefault(c.a, "SELECT count() FROM system.text_log")
	if err != nil || textLogRows == "0" {
		t.Fatalf("text_log holds %q rows (%v); the check would prove nothing", textLogRows, err)
	}
	return logs
}

// keeperEntries is what Keeper holds for the access and named collection
// stores, after checking it holds the entities the stages created.
func (c *cluster) keeperEntries(t *testing.T) string {
	keeper, err := c.asDefault(c.a, "SELECT path, name, value FROM system.zookeeper "+
		"WHERE path IN ('/clickhouse/access/U', '/clickhouse/access/uuid', '/clickhouse/named_collections') "+
		"FORMAT TSVRaw")
	if err != nil {
		t.Fatal(err)
	}
	for _, entity := range []string{"/clickhouse/access/U\tsql_probe", "/clickhouse/named_collections\tlwql_postgres_probe"} {
		if !strings.Contains(keeper, entity) {
			t.Fatalf("Keeper does not hold %q, the check would prove nothing:\n%s", entity, keeper)
		}
	}
	return keeper
}
