// Package sqlaccesse2e runs two native ClickHouse servers that share one
// Keeper, both configured by ch-config with CLICKHOUSE_SQL_ACCESS_STORAGE,
// and checks that SQL access entities and named collections reach both
// replicas without a password reaching a log, Keeper or the disk (ADR-259).
package sqlaccesse2e

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"go.uber.org/zap"

	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/config"
	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/render"
)

const adminUser = "langwatch_admin"

type server struct {
	dir      string
	httpPort int
	tcpPort  int
	logPath  string
}

// @scenario "SQL access entities and named collections reach every replica without a password in any log"
func TestSQLAccessStorageAcrossTwoReplicas(t *testing.T) {
	binary := os.Getenv("CH_SQL_ACCESS_E2E_BINARY")
	if binary == "" {
		t.Skip("CH_SQL_ACCESS_E2E_BINARY not set; run `make e2e-sql-access` (needs a clickhouse binary)")
	}
	defaultPassword := randomHex(t, 24)
	adminPassword := randomHex(t, 24)
	keeperPort := startKeeper(t, binary)

	a := startServer(t, binary, "a", defaultPassword, adminPassword, keeperPort)
	b := startServer(t, binary, "b", defaultPassword, adminPassword, keeperPort)

	asDefault := func(s *server, sql string) (string, error) { return query(s, "default", defaultPassword, sql) }
	asAdmin := func(s *server, sql string) (string, error) { return query(s, adminUser, adminPassword, sql) }

	probePassword := "probe" + randomHex(t, 16)
	rotatedPassword := "rotated" + randomHex(t, 16)
	collectionPassword := "pgsecret" + randomHex(t, 16)
	secrets := map[string]string{
		"probe user password":   probePassword,
		"rotated user password": rotatedPassword,
		"collection password":   collectionPassword,
		"admin password":        adminPassword,
	}

	t.Run("default runs no access DDL", func(t *testing.T) {
		for _, sql := range []string{
			"CREATE USER refused_probe IDENTIFIED WITH no_password",
			"CREATE NAMED COLLECTION refused_probe AS host = 'h'",
		} {
			if _, err := asDefault(a, sql); err == nil || !strings.Contains(err.Error(), "ACCESS_DENIED") {
				t.Errorf("%s was not refused for default: %v", sql, err)
			}
		}
	})

	t.Run("a user created on one replica logs in on the other", func(t *testing.T) {
		mustRun(t, asAdmin, a,
			fmt.Sprintf("CREATE USER sql_probe IDENTIFIED WITH sha256_password BY '%s'", probePassword),
			"GRANT SELECT ON system.one TO sql_probe",
		)
		eventually(t, "sql_probe on replica b", func() error {
			storage, err := asDefault(b, "SELECT storage FROM system.users WHERE name = 'sql_probe'")
			if err != nil {
				return err
			}
			if storage != "replicated" {
				return fmt.Errorf("storage %q, want replicated", storage)
			}
			_, err = query(b, "sql_probe", probePassword, "SELECT 1")
			return err
		})
	})

	t.Run("a rotation adds the new password before the old one goes", func(t *testing.T) {
		mustRun(t, asAdmin, a, fmt.Sprintf(
			"ALTER USER sql_probe ADD IDENTIFIED WITH sha256_password BY '%s' VALID UNTIL '2099-01-01 00:00:00'",
			rotatedPassword))
		eventually(t, "both passwords on replica b", func() error {
			for _, pw := range []string{probePassword, rotatedPassword} {
				if _, err := query(b, "sql_probe", pw, "SELECT 1"); err != nil {
					return err
				}
			}
			return nil
		})
		mustRun(t, asAdmin, a, "ALTER USER sql_probe RESET AUTHENTICATION METHODS TO NEW")
		eventually(t, "only the rotated password on replica b", func() error {
			if _, err := query(b, "sql_probe", probePassword, "SELECT 1"); err == nil {
				return fmt.Errorf("the old password still logs in")
			}
			_, err := query(b, "sql_probe", rotatedPassword, "SELECT 1")
			return err
		})
	})

	t.Run("a named collection created on one replica is usable on the other", func(t *testing.T) {
		mustRun(t, asAdmin, a, fmt.Sprintf(
			"CREATE NAMED COLLECTION lwql_postgres_probe AS host = '127.0.0.1', port = 5432, "+
				"database = 'd', user = 'u', password = '%s'", collectionPassword))
		eventually(t, "lwql_postgres_probe on replica b", func() error {
			_, err := asDefault(b, "CREATE TABLE IF NOT EXISTS pg_probe (a Int32) "+
				"ENGINE = PostgreSQL(lwql_postgres_probe, table = 't')")
			return err
		})
		shown, err := asAdmin(b, "SELECT toString(collection) FROM system.named_collections "+
			"WHERE name = 'lwql_postgres_probe' FORMAT TSVRaw")
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(shown, "'password':'[HIDDEN]'") || strings.Contains(shown, collectionPassword) {
			t.Errorf("the admin user should see the collection on replica b with its values hidden, got %q", shown)
		}
	})

	t.Run("a replica started later reads the users and collections at boot", func(t *testing.T) {
		c := startServer(t, binary, "c", defaultPassword, adminPassword, keeperPort)
		eventually(t, "sql_probe and lwql_postgres_probe on replica c", func() error {
			if _, err := query(c, "sql_probe", rotatedPassword, "SELECT 1"); err != nil {
				return err
			}
			_, err := asDefault(c, "CREATE TABLE IF NOT EXISTS pg_probe (a Int32) "+
				"ENGINE = PostgreSQL(lwql_postgres_probe, table = 't')")
			return err
		})
	})

	t.Run("no password reaches a log, Keeper or the disk", func(t *testing.T) {
		for _, s := range []*server{a, b} {
			mustRun(t, asDefault, s, "SYSTEM FLUSH LOGS")
		}
		var haystacks []string
		for _, s := range []*server{a, b} {
			for _, sql := range []string{
				"SELECT query FROM system.query_log FORMAT TSVRaw",
				"SELECT message FROM system.text_log FORMAT TSVRaw",
			} {
				out, err := asDefault(s, sql)
				if err != nil {
					t.Fatalf("%s: %v", sql, err)
				}
				haystacks = append(haystacks, out)
			}
		}
		for _, logged := range []string{"CREATE USER sql_probe", "CREATE NAMED COLLECTION lwql_postgres_probe"} {
			if !strings.Contains(haystacks[0], logged) {
				t.Fatalf("query_log on replica a lacks %q, the check would prove nothing", logged)
			}
		}
		keeper, err := asDefault(a, "SELECT path, name, value FROM system.zookeeper "+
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
		haystacks = append(haystacks, keeper)
		// The console log holds every trace line each server wrote.
		for _, s := range []*server{a, b} {
			data, err := os.ReadFile(s.logPath)
			if err != nil {
				t.Fatal(err)
			}
			haystacks = append(haystacks, string(data))
		}

		textLogRows, err := asDefault(a, "SELECT count() FROM system.text_log")
		if err != nil || textLogRows == "0" {
			t.Fatalf("text_log holds %q rows (%v); the check would prove nothing", textLogRows, err)
		}

		for name, secret := range secrets {
			for _, h := range haystacks {
				if strings.Contains(h, secret) {
					t.Errorf("the %s reached a system table or Keeper", name)
				}
			}
			for _, s := range []*server{a, b} {
				if path := fileContaining(t, s.dir, secret); path != "" {
					t.Errorf("the %s is on disk in %s", name, path)
				}
			}
		}
	})
}

func mustRun(t *testing.T, run func(*server, string) (string, error), s *server, statements ...string) {
	t.Helper()
	for _, sql := range statements {
		if _, err := run(s, sql); err != nil {
			t.Fatalf("%v", err)
		}
	}
}

func eventually(t *testing.T, what string, check func() error) {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for {
		err := check()
		if err == nil {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%s: %v", what, err)
		}
		time.Sleep(500 * time.Millisecond)
	}
}

// startKeeper runs a one-node ClickHouse Keeper and returns its client port.
func startKeeper(t *testing.T, binary string) int {
	t.Helper()
	dir := t.TempDir()
	port := freePort(t)
	writeFile(t, filepath.Join(dir, "keeper.xml"), fmt.Sprintf(`<clickhouse>
  <listen_host>127.0.0.1</listen_host>
  <logger><level>warning</level><console>true</console></logger>
  <keeper_server>
    <tcp_port>%d</tcp_port>
    <server_id>1</server_id>
    <log_storage_path>%[2]s/log</log_storage_path>
    <snapshot_storage_path>%[2]s/snapshots</snapshot_storage_path>
    <raft_configuration><server><id>1</id><hostname>127.0.0.1</hostname><port>%[3]d</port></server></raft_configuration>
  </keeper_server>
</clickhouse>
`, port, dir, freePort(t)))
	logPath := filepath.Join(dir, "keeper.log")
	start(t, "keeper", logPath, dir, binary, "keeper", "--config-file", filepath.Join(dir, "keeper.xml"))
	deadline := time.Now().Add(30 * time.Second)
	for {
		conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err == nil {
			_, _ = conn.Write([]byte("ruok"))
			reply, _ := io.ReadAll(conn)
			_ = conn.Close()
			if string(reply) == "imok" {
				return port
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("Keeper did not start")
		}
		time.Sleep(300 * time.Millisecond)
	}
}

// start runs a process until the test ends, its output in logPath.
func start(t *testing.T, name, logPath, dir, binary string, args ...string) {
	t.Helper()
	logFile, err := os.Create(logPath)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(binary, args...)
	cmd.Dir = dir
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		_ = logFile.Close()
		if t.Failed() {
			tail, _ := exec.Command("tail", "-n", "40", logPath).CombinedOutput()
			t.Logf("%s log tail:\n%s", name, tail)
		}
	})
}

// startServer renders the replica's configuration with ch-config's renderer
// from the same env a container would get, then starts the native binary.
func startServer(t *testing.T, binary, replica, defaultPassword, adminPassword string, keeperPort int) *server {
	t.Helper()
	dir := t.TempDir()
	secrets := t.TempDir()
	s := &server{dir: dir, httpPort: freePort(t), tcpPort: freePort(t), logPath: filepath.Join(secrets, "server.log")}

	adminFile := filepath.Join(secrets, "admin-password")
	keyFile := filepath.Join(secrets, "named-collections-key")
	writeFile(t, adminFile, adminPassword+"\n")
	// Both replicas must decrypt what the other wrote: one key for the cluster.
	writeFile(t, keyFile, sharedKey(t)+"\n")

	for k, v := range map[string]string{
		"CH_CPU":                                "2",
		"CH_RAM":                                "4Gi",
		"CLICKHOUSE_PASSWORD":                   defaultPassword,
		"CH_REPLICATED":                         "true",
		"CH_KEEPER_NODES":                       "127.0.0.1",
		"CH_KEEPER_PORT":                        fmt.Sprint(keeperPort),
		"CH_REPLICA":                            replica,
		"CH_DATA_NODES":                         "127.0.0.1",
		"CH_DATA_NODE_PORT":                     fmt.Sprint(s.tcpPort),
		"CLICKHOUSE_SQL_ACCESS_STORAGE":         "true",
		"CLICKHOUSE_ADMIN_PASSWORD_FILE":        adminFile,
		"CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE": keyFile,
		"CLICKHOUSE_LOCAL_ACCESS_PATH":          filepath.Join(dir, "data", "access") + "/",
		"LOG_LEVEL":                             "trace",
		"LOG_TO_FILE":                           "false",
		"ENABLE_TEXT_LOG":                       "true",
		"TEXT_LOG_LEVEL":                        "trace",
		"TEXT_LOG_TTL_DAYS":                     "1",
	} {
		t.Setenv(k, v)
	}
	input, err := config.Load()
	if err != nil {
		t.Fatal(err)
	}
	if err := input.Validate(); err != nil {
		t.Fatal(err)
	}
	computed := config.ComputeFromResources(input.CPU, input.RAMBytes, input)
	if err := render.RenderAll(zap.NewNop(), input, computed, dir); err != nil {
		t.Fatal(err)
	}

	writeFile(t, filepath.Join(dir, "config.xml"), fmt.Sprintf(`<clickhouse>
  <listen_host>127.0.0.1</listen_host>
  <http_port>%d</http_port>
  <tcp_port>%d</tcp_port>
  <interserver_http_port>%d</interserver_http_port>
  <interserver_http_host>127.0.0.1</interserver_http_host>
  <path>%[4]s/data/</path>
  <tmp_path>%[4]s/tmp/</tmp_path>
  <user_files_path>%[4]s/user_files/</user_files_path>
  <format_schema_path>%[4]s/format_schemas/</format_schema_path>
  <logger><level>trace</level><console>true</console></logger>
  <user_directories>
    <users_xml><path>users.xml</path></users_xml>
    <local_directory><path>%[4]s/data/access/</path></local_directory>
  </user_directories>
  <query_log><database>system</database><table>query_log</table></query_log>
  <text_log><database>system</database><table>text_log</table></text_log>
</clickhouse>
`, s.httpPort, s.tcpPort, freePort(t), dir))
	writeFile(t, filepath.Join(dir, "users.xml"), `<clickhouse>
  <profiles><default/></profiles>
  <users>
    <default>
      <password></password>
      <networks><ip>::/0</ip></networks>
      <profile>default</profile>
      <quota>default</quota>
      <access_management>1</access_management>
      <named_collection_control>1</named_collection_control>
    </default>
  </users>
  <quotas><default/></quotas>
</clickhouse>
`)

	start(t, "replica "+replica, s.logPath, dir, binary, "server", "--config-file", filepath.Join(dir, "config.xml"))

	deadline := time.Now().Add(60 * time.Second)
	for {
		if _, err := query(s, "default", defaultPassword, "SELECT 1"); err == nil {
			return s
		}
		if time.Now().After(deadline) {
			t.Fatalf("replica %s did not start", replica)
		}
		time.Sleep(500 * time.Millisecond)
	}
}

var clusterKey string

func sharedKey(t *testing.T) string {
	if clusterKey == "" {
		clusterKey = randomHex(t, 16)
	}
	return clusterKey
}

func query(s *server, user, password, sql string) (string, error) {
	req, err := http.NewRequest(http.MethodPost,
		fmt.Sprintf("http://127.0.0.1:%d/?%s", s.httpPort, url.Values{"wait_end_of_query": {"1"}}.Encode()),
		strings.NewReader(sql))
	if err != nil {
		return "", err
	}
	req.Header.Set("X-ClickHouse-User", user)
	req.Header.Set("X-ClickHouse-Key", password)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("%s: %s", firstWords(sql), strings.TrimSpace(string(body)))
	}
	return strings.TrimSpace(string(body)), nil
}

// firstWords keeps statement text, which may hold a password, out of errors.
func firstWords(sql string) string {
	fields := strings.Fields(sql)
	if len(fields) > 3 {
		fields = fields[:3]
	}
	return strings.Join(fields, " ")
}

// fileContaining returns the first file under dir holding secret, or "".
func fileContaining(t *testing.T, dir, secret string) string {
	t.Helper()
	found := ""
	_ = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || found != "" {
			return nil
		}
		data, err := os.ReadFile(path)
		if err == nil && strings.Contains(string(data), secret) {
			found = path
		}
		return nil
	})
	return found
}

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func randomHex(t *testing.T, n int) string {
	t.Helper()
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

func writeFile(t *testing.T, path, body string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}
