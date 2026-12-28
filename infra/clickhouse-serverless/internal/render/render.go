package render

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"go.uber.org/zap"
	"gopkg.in/yaml.v3"

	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/access"
	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/bootstrap"
	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/config"
	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/storage"
)

// RenderAll generates all ClickHouse configuration files under outputDir.
// All output is relative to outputDir — no hardcoded absolute paths.
//
// Output structure:
//
//	outputDir/
//	  config.d/         — ClickHouse server config (limits, storage, keeper, etc.)
//	  users.d/          — ClickHouse user configs (profiles, passwords, custom users)
func RenderAll(log *zap.Logger, input *config.Input, computed *config.Computed, outputDir string) error {
	if input == nil {
		return fmt.Errorf("input must not be nil")
	}
	if log == nil {
		return fmt.Errorf("logger must not be nil")
	}
	if computed == nil {
		return fmt.Errorf("computed settings must not be nil")
	}
	configD := filepath.Join(outputDir, "config.d")
	usersD := filepath.Join(outputDir, "users.d")

	for _, dir := range []string{configD, usersD} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return fmt.Errorf("mkdir %s: %w", dir, err)
		}
	}

	config.ApplyOverrides(log, computed)

	// Core config files (ordered slice for deterministic rendering).
	type step struct {
		name string
		fn   func() error
	}
	for _, s := range []step{
		{"limits", func() error { return renderLimits(input, computed, configD) }},
		{"profiles", func() error { return renderProfiles(input, computed, usersD) }},
		{"password", func() error { return renderDefaultPassword(input, usersD) }},
		{"logging", func() error { return renderLogging(input, configD) }},
		{"network", func() error { return renderNetwork(computed, configD) }},
		{"custom-settings-prefixes", func() error { return renderCustomSettingsPrefixes(configD) }},
		{"access-control", func() error { return renderAccessControl(input, configD) }},
		{"access-management", func() error { return renderAccessManagement(input, usersD) }},
	} {
		if err := s.fn(); err != nil {
			return fmt.Errorf("%s: %w", s.name, err)
		}
	}

	// Conditional files: rendered when enabled, otherwise a copy left by an
	// earlier run is removed. Only these names, never anything else in the
	// directories: a deployment may mount its own files there.
	for _, s := range []struct {
		name    string
		path    string
		enabled bool
		fn      func() error
	}{
		{"keeper", filepath.Join(configD, "keeper.yaml"), input.Replicated,
			func() error { return renderKeeper(input, configD) }},
		{"user-directories", filepath.Join(configD, userDirectoriesFile), input.SQLAccessStorage,
			func() error { return renderUserDirectories(input, configD) }},
		{"named-collections-storage", filepath.Join(configD, namedCollectionsStorageFile), input.SQLAccessStorage,
			func() error { return renderNamedCollectionsStorage(input, configD) }},
		{"sql-access-admin", filepath.Join(usersD, sqlAccessAdminFile), input.SQLAccessStorage,
			func() error { return renderSQLAccessAdmin(input, usersD) }},
		{"interserver", filepath.Join(configD, "interserver.yaml"), input.InterserverPasswordFile != "",
			func() error { return renderInterserver(input, configD) }},
		{"query-masking", filepath.Join(configD, queryMaskingFile), len(input.MaskedSettings) > 0 || input.MaskSHA256Hex,
			func() error { return renderQueryMasking(input, configD) }},
		{"prometheus", filepath.Join(configD, "prometheus.yaml"), input.EnablePrometheus,
			func() error { return renderPrometheus(configD) }},
		{"storage", filepath.Join(configD, "storage.yaml"), input.ColdEnabled || input.BackupEnabled,
			func() error { return renderStorage(input, computed, configD) }},
		{"tiers", filepath.Join(usersD, access.TiersFileName), input.RendersTiers(),
			func() error { return renderTiers(input, computed, usersD) }},
		{"access-users", filepath.Join(usersD, access.UsersFileName), input.AccessFile != "",
			func() error { return renderAccessUsers(log, input, usersD) }},
		{"access-auth", filepath.Join(configD, access.AuthFileName), input.AccessFile != "",
			func() error { return renderAccessAuth(input, configD) }},
		{"local-admin", filepath.Join(usersD, bootstrap.UsersFileName), input.DynamicOnly,
			func() error { return renderLocalAdmin(input, usersD) }},
		{"dynamic-only", filepath.Join(configD, dynamicOnlyFile), input.DynamicOnly,
			func() error { return renderDynamicOnlyServer(configD) }},
	} {
		if !s.enabled {
			if err := os.Remove(s.path); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return fmt.Errorf("%s: remove stale %s: %w", s.name, s.path, err)
			}
			continue
		}
		if err := s.fn(); err != nil {
			return fmt.Errorf("%s: %w", s.name, err)
		}
	}

	if err := linkLWQLAccess(input.LWQLAccessDir, usersD, configD); err != nil {
		return fmt.Errorf("lwql-access: %w", err)
	}

	if input.DynamicOnly {
		if err := refuseStaticCredentials(outputDir); err != nil {
			return err
		}
	} else {
		if input.AccessBootstrapDir != "" {
			if err := bootstrap.Remove(input.AccessBootstrapDir); err != nil {
				return fmt.Errorf("local-admin: remove stale password: %w", err)
			}
		}
		if w := input.WeakPasswordWarning(); w != "" {
			log.Warn(w)
		}
	}
	if input.Replicated && !input.ClusterSecretEnabled {
		log.Warn("remote_servers carries no cluster secret; set CLICKHOUSE_CLUSTER_SECRET_ENABLED=true " +
			"to apply CLICKHOUSE_CLUSTER_SECRET_FILE (README: Cluster secret)")
	}
	if input.RetiredCacheMaxSize != "" {
		log.Warn("CACHE_MAX_SIZE is no longer read and can be unset: ClickHouse never built a cache " +
			"from it on the s3 disk")
	}
	if input.ColdEnabled {
		log.Info("cold storage configured")
	}
	if input.BackupEnabled {
		log.Info("backups configured")
	}

	log.Info("configuration rendered", zap.String("dir", outputDir))
	return nil
}

func renderStorage(input *config.Input, computed *config.Computed, configD string) error {
	data, err := storage.Render(input, computed)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(configD, "storage.yaml"), data, 0600)
}

// writeYAML marshals data to YAML and writes it with 0600 permissions.
func writeYAML(path string, data any) error {
	out, err := yaml.Marshal(data)
	if err != nil {
		return err
	}
	return os.WriteFile(path, out, 0600)
}
