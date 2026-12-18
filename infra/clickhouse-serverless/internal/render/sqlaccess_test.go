package render_test

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"

	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/config"
	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/render"
)

const testAdminPassword = "admin-password-0123456789"

// A well-formed 32-hex-digit key, built so no scanner reads it as a credential.
var testNamedCollectionsKey = strings.Repeat("ab", 16)

func withSQLAccessStorage(input *config.Input) *config.Input {
	input.SQLAccessStorage = true
	input.AdminUser = "langwatch_admin"
	input.AdminPassword = testAdminPassword
	input.NamedCollectionsKey = testNamedCollectionsKey
	input.LocalAccessPath = "/var/lib/clickhouse/access/"
	return input
}

func renderTo(t *testing.T, input *config.Input, dir string) {
	t.Helper()
	computed := config.ComputeFromResources(input.CPU, input.RAMBytes, input)
	if err := render.RenderAll(testLogger(), input, computed, dir); err != nil {
		t.Fatalf("RenderAll: %v", err)
	}
}

func readRendered(t *testing.T, path string) (string, map[string]any) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var parsed map[string]any
	if err := yaml.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	return string(raw), parsed
}

// @scenario "Replicated SQL access storage keeps users and named collections in Keeper"
func TestRenderAll_SQLAccessStorageReplicated(t *testing.T) {
	dir := t.TempDir()
	renderTo(t, withSQLAccessStorage(replicatedInput()), dir)

	raw, _ := readRendered(t, filepath.Join(dir, "config.d/user-directories.yaml"))
	for _, want := range []string{"'@replace': replace", "zookeeper_path: /clickhouse/access", "path: /var/lib/clickhouse/access/"} {
		if !strings.Contains(raw, want) {
			t.Errorf("user-directories.yaml lacks %q:\n%s", want, raw)
		}
	}
	// ClickHouse writes a new entity to the first writable storage.
	users, replicated, local := strings.Index(raw, "users_xml:"), strings.Index(raw, "replicated:"), strings.Index(raw, "local_directory:")
	if users < 0 || replicated < users || local < replicated {
		t.Errorf("storages out of order, want users_xml, replicated, local_directory:\n%s", raw)
	}

	_, nc := readRendered(t, filepath.Join(dir, "config.d/named-collections-storage.yaml"))
	storage, _ := nc["named_collections_storage"].(map[string]any)
	want := map[string]any{
		"type":      "keeper_encrypted",
		"path":      "/clickhouse/named_collections",
		"algorithm": "aes_128_ctr",
		"key_hex":   testNamedCollectionsKey,
	}
	for k, v := range want {
		if storage[k] != v {
			t.Errorf("named_collections_storage.%s = %v, want %v", k, storage[k], v)
		}
	}
}

// @scenario "Standalone SQL access storage encrypts named collections on the local disk"
func TestRenderAll_SQLAccessStorageStandalone(t *testing.T) {
	dir := t.TempDir()
	renderTo(t, withSQLAccessStorage(testInput()), dir)

	raw, _ := readRendered(t, filepath.Join(dir, "config.d/user-directories.yaml"))
	if strings.Contains(raw, "replicated") || strings.Contains(raw, "zookeeper") {
		t.Errorf("a standalone server has no Keeper, yet user-directories.yaml names one:\n%s", raw)
	}
	_, nc := readRendered(t, filepath.Join(dir, "config.d/named-collections-storage.yaml"))
	storage, _ := nc["named_collections_storage"].(map[string]any)
	if storage["type"] != "local_encrypted" || storage["path"] != nil {
		t.Errorf("named_collections_storage = %v, want local_encrypted with no Keeper path", storage)
	}
}

// @scenario "The admin user runs access DDL and the default user runs none"
func TestRenderAll_SQLAccessStorageAdminUser(t *testing.T) {
	dir := t.TempDir()
	renderTo(t, withSQLAccessStorage(replicatedInput()), dir)

	raw, admin := readRendered(t, filepath.Join(dir, "users.d/sql-access-admin.yaml"))
	if strings.Contains(raw, testAdminPassword) {
		t.Fatal("the admin password is rendered in plain text")
	}
	user, _ := admin["users"].(map[string]any)["langwatch_admin"].(map[string]any)
	wantHash := fmt.Sprintf("%x", sha256.Sum256([]byte(testAdminPassword)))
	for k, v := range map[string]any{
		"password_sha256_hex":            wantHash,
		"access_management":              1,
		"named_collection_control":       1,
		"show_named_collections":         1,
		"show_named_collections_secrets": 0,
	} {
		if user[k] != v {
			t.Errorf("langwatch_admin.%s = %v, want %v", k, user[k], v)
		}
	}

	defRaw, _ := readRendered(t, filepath.Join(dir, "users.d/zz-access-management.yaml"))
	for _, want := range []string{"REVOKE ACCESS MANAGEMENT, NAMED COLLECTION ADMIN ON *.*", "GRANT NAMED COLLECTION, SHOW NAMED COLLECTIONS ON lwql_postgres*"} {
		if !strings.Contains(defRaw, want) {
			t.Errorf("default user lacks %q:\n%s", want, defRaw)
		}
	}
	if strings.Contains(defRaw, "access_management: 1") {
		t.Errorf("default keeps access_management:\n%s", defRaw)
	}
}

func TestRenderAll_SQLAccessStorageAdminNetworksFollowDefault(t *testing.T) {
	dir := t.TempDir()
	input := withSQLAccessStorage(testInput())
	input.DefaultNetworks = "10.0.0.0/8"
	renderTo(t, input, dir)

	_, admin := readRendered(t, filepath.Join(dir, "users.d/sql-access-admin.yaml"))
	user, _ := admin["users"].(map[string]any)["langwatch_admin"].(map[string]any)
	ips := fmt.Sprint(user["networks"].(map[string]any)["ip"])
	if ips != "[127.0.0.1 ::1 10.0.0.0/8]" {
		t.Errorf("admin networks = %s, want loopback plus CLICKHOUSE_DEFAULT_NETWORKS", ips)
	}
}

func TestRenderAll_SQLAccessStorageExplicitDefaultAccessManagementWins(t *testing.T) {
	dir := t.TempDir()
	input := withSQLAccessStorage(testInput())
	keep := true
	input.DefaultUserAccessManagement = &keep
	renderTo(t, input, dir)

	raw, _ := readRendered(t, filepath.Join(dir, "users.d/zz-access-management.yaml"))
	if !strings.Contains(raw, "access_management: 1") {
		t.Errorf("DEFAULT_USER_ACCESS_MANAGEMENT=true should keep the flags:\n%s", raw)
	}
}

// @scenario "Turning SQL access storage off removes its files"
func TestRenderAll_SQLAccessStorageOffRemovesFiles(t *testing.T) {
	dir := t.TempDir()
	renderTo(t, withSQLAccessStorage(replicatedInput()), dir)
	renderTo(t, replicatedInput(), dir)

	for _, f := range []string{
		"config.d/user-directories.yaml",
		"config.d/named-collections-storage.yaml",
		"users.d/sql-access-admin.yaml",
	} {
		if _, err := os.Stat(filepath.Join(dir, f)); err == nil {
			t.Errorf("%s survived turning SQL access storage off", f)
		}
	}
	raw, _ := readRendered(t, filepath.Join(dir, "users.d/zz-access-management.yaml"))
	if !strings.Contains(raw, "access_management: 1") {
		t.Errorf("default should get the access flags back in sql mode:\n%s", raw)
	}
}
