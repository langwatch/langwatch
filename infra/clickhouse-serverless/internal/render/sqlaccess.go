package render

import (
	"crypto/sha256"
	"fmt"
	"path/filepath"

	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/config"
)

// The files CLICKHOUSE_SQL_ACCESS_STORAGE renders (ADR-259).
const (
	userDirectoriesFile         = "user-directories.yaml"
	namedCollectionsStorageFile = "named-collections-storage.yaml"
	sqlAccessAdminFile          = "sql-access-admin.yaml"
)

// Keeper paths of the replicated access store and the named collections.
// A replica rebuilt later reads both at boot, which ON CLUSTER DDL would miss.
const (
	keeperAccessPath           = "/clickhouse/access"
	keeperNamedCollectionsPath = "/clickhouse/named_collections"
)

type userDirectories struct {
	Replace string `yaml:"@replace"`
	// Field order is the storage order. ClickHouse writes a new entity to
	// the first writable storage, so replicated must come before local.
	UsersXML       directoryPath     `yaml:"users_xml"`
	Replicated     *replicatedAccess `yaml:"replicated,omitempty"`
	LocalDirectory directoryPath     `yaml:"local_directory"`
}

type directoryPath struct {
	Path string `yaml:"path"`
}

type replicatedAccess struct {
	ZooKeeperPath string `yaml:"zookeeper_path"`
}

// renderUserDirectories puts the replicated store first when replicated. The
// local directory stays, so users created there before the switch still log
// in; a standalone server keeps the local directory alone.
func renderUserDirectories(input *config.Input, configD string) error {
	dirs := userDirectories{
		Replace:        "replace",
		UsersXML:       directoryPath{Path: "users.xml"},
		LocalDirectory: directoryPath{Path: input.LocalAccessPath},
	}
	if input.Replicated {
		dirs.Replicated = &replicatedAccess{ZooKeeperPath: keeperAccessPath}
	}
	return writeYAML(filepath.Join(configD, userDirectoriesFile), map[string]any{
		"user_directories": dirs,
	})
}

// renderNamedCollectionsStorage keeps SQL named collections encrypted at
// rest: in Keeper when replicated, on the local disk otherwise.
func renderNamedCollectionsStorage(input *config.Input, configD string) error {
	storage := map[string]any{
		"type":      "local_encrypted",
		"algorithm": "aes_128_ctr",
		"key_hex":   input.NamedCollectionsKey,
	}
	if input.Replicated {
		storage["type"] = "keeper_encrypted"
		storage["path"] = keeperNamedCollectionsPath
	}
	return writeYAML(filepath.Join(configD, namedCollectionsStorageFile), map[string]any{
		"named_collections_storage": storage,
	})
}

// renderSQLAccessAdmin renders the one user that runs access and named
// collection DDL, with only its password hash. It never sees collection
// secrets: SHOW CREATE NAMED COLLECTION would print the PostgreSQL password.
func renderSQLAccessAdmin(input *config.Input, usersD string) error {
	h := sha256.Sum256([]byte(input.AdminPassword))
	networks := []string{"::/0"}
	if extra := input.DefaultNetworkList(); len(extra) > 0 {
		networks = append([]string{"127.0.0.1", "::1"}, extra...)
	}
	return writeYAML(filepath.Join(usersD, sqlAccessAdminFile), map[string]any{
		"users": map[string]any{
			input.AdminUser: map[string]any{
				"password_sha256_hex":            fmt.Sprintf("%x", h),
				"networks":                       map[string]any{"ip": networks},
				"profile":                        "default",
				"quota":                          "default",
				"access_management":              1,
				"named_collection_control":       1,
				"show_named_collections":         1,
				"show_named_collections_secrets": 0,
			},
		},
	})
}
