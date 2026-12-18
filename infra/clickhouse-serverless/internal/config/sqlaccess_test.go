package config

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// A well-formed 32-hex-digit key, built so no scanner reads it as a credential.
var testKey = strings.Repeat("ab", 16)

func TestLoad_SQLAccessStorageReadsItsSecretFiles(t *testing.T) {
	setMinimalEnv(t)
	t.Setenv("CLICKHOUSE_SQL_ACCESS_STORAGE", "true")
	t.Setenv("CLICKHOUSE_ADMIN_PASSWORD_FILE", writeSecret(t, "admin", "admin-value\n"))
	t.Setenv("CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE", writeSecret(t, "key", testKey+"\n"))

	input, err := Load()
	if err != nil {
		t.Fatalf("Load() error: %v", err)
	}
	if input.AdminPassword != "admin-value" || input.NamedCollectionsKey != testKey {
		t.Errorf("secrets not read from their files: admin %q, key %q", input.AdminPassword, input.NamedCollectionsKey)
	}
	if input.AdminUser != "langwatch_admin" || input.LocalAccessPath != "/var/lib/clickhouse/access/" {
		t.Errorf("defaults: admin user %q, local access path %q", input.AdminUser, input.LocalAccessPath)
	}
	if err := input.Validate(); err != nil {
		t.Errorf("Validate() error: %v", err)
	}
}

func TestLoad_SQLAccessStorageOffIgnoresItsFiles(t *testing.T) {
	setMinimalEnv(t)
	t.Setenv("CLICKHOUSE_ADMIN_PASSWORD_FILE", "/does/not/exist")
	t.Setenv("CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE", "/does/not/exist")

	input, err := Load()
	if err != nil {
		t.Fatalf("Load() error: %v", err)
	}
	if input.SQLAccessStorage || input.AdminPassword != "" || input.NamedCollectionsKey != "" {
		t.Errorf("SQL access storage is off by default and reads nothing: %+v", input.SQLAccessStorage)
	}
}

// @scenario "SQL access storage refuses an unsafe configuration: <case>"
func TestValidate_SQLAccessStorageRefusals(t *testing.T) {
	valid := func() *Input {
		i := validInput()
		i.SQLAccessStorage = true
		i.AdminUser = "langwatch_admin"
		i.AdminPasswordFile = "/mnt/admin"
		i.AdminPassword = "admin-value"
		i.NamedCollectionsKeyFile = "/mnt/key"
		i.NamedCollectionsKey = testKey
		i.LocalAccessPath = "/var/lib/clickhouse/access/"
		return i
	}
	if err := valid().Validate(); err != nil {
		t.Fatalf("valid input refused: %v", err)
	}
	for _, tc := range []struct {
		name   string
		change func(*Input)
		want   string
	}{
		{"default as admin", func(i *Input) { i.AdminUser = "default" }, "CLICKHOUSE_ADMIN_USER"},
		{"no admin password file", func(i *Input) { i.AdminPasswordFile = "" }, "CLICKHOUSE_ADMIN_PASSWORD_FILE is required"},
		{"admin shares default's password", func(i *Input) { i.AdminPassword = i.Password }, "must differ"},
		{"no key file", func(i *Input) { i.NamedCollectionsKeyFile = "" }, "CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE is required"},
		{"short key", func(i *Input) { i.NamedCollectionsKey = "abcd" }, "32 hex characters"},
		{"non-hex key", func(i *Input) { i.NamedCollectionsKey = strings.Repeat("z", 32) }, "32 hex characters"},
		{"relative local path", func(i *Input) { i.LocalAccessPath = "access/" }, "absolute path"},
		{"dynamic-only", func(i *Input) { i.DynamicOnly = true; i.Password = "" }, "dynamic-only"},
		{"admin named like a rendered user", func(i *Input) { i.RenderedUserNames = []string{"grafana", "langwatch_admin"} }, "already a user"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			i := valid()
			tc.change(i)
			if err := i.Validate(); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("want an error containing %q, got: %v", tc.want, err)
			}
		})
	}
}

// @scenario "The admin user cannot share a name with a rendered user"
func TestLoad_SQLAccessStorageReadsTheRenderedUserNames(t *testing.T) {
	setMinimalEnv(t)
	t.Setenv("CLICKHOUSE_SQL_ACCESS_STORAGE", "true")
	t.Setenv("CLICKHOUSE_ADMIN_PASSWORD_FILE", writeSecret(t, "admin", "admin-value\n"))
	t.Setenv("CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE", writeSecret(t, "key", testKey+"\n"))
	lwqlDir := t.TempDir()
	model := "users:\n  langwatch_admin: {password_sha256_hex: abc, profile: default}\n"
	if err := os.WriteFile(filepath.Join(lwqlDir, LWQLAccessFile), []byte(model), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("LWQL_ACCESS_DIR", lwqlDir)

	input, err := Load()
	if err != nil {
		t.Fatalf("Load() error: %v", err)
	}
	if !slices.Contains(input.RenderedUserNames, "langwatch_admin") {
		t.Fatalf("the LangWatchQL model's users were not read: %v", input.RenderedUserNames)
	}
	if err := input.Validate(); err == nil || !strings.Contains(err.Error(), "already a user") {
		t.Errorf("an admin named like a LangWatchQL user was accepted: %v", err)
	}
}

func TestLoad_SQLAccessStorageRefusesAMissingLWQLModel(t *testing.T) {
	setMinimalEnv(t)
	t.Setenv("CLICKHOUSE_SQL_ACCESS_STORAGE", "true")
	t.Setenv("CLICKHOUSE_ADMIN_PASSWORD_FILE", writeSecret(t, "admin", "admin-value\n"))
	t.Setenv("CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE", writeSecret(t, "key", testKey+"\n"))
	t.Setenv("LWQL_ACCESS_DIR", t.TempDir())

	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "LWQL_ACCESS_DIR") {
		t.Errorf("a missing LangWatchQL model must fail Load naming LWQL_ACCESS_DIR, got: %v", err)
	}
}
