package config

import (
	"fmt"
	"math"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/langwatch/langwatch/infra/clickhouse-serverless/internal/access"
)

// Validate checks the Input for invalid or inconsistent values.
// Uses `validate` struct tags for simple rules, plus manual checks for conditional logic.
func (i *Input) Validate() error {
	// Tag-based validation (required, oneof, gte)
	errs := validateStruct(i)

	// As before, only an empty password is refused; a published or blank-looking
	// one starts with a warning (WeakPasswordWarning).
	switch {
	case i.DynamicOnly:
		errs = append(errs, i.dynamicOnlyErrors()...)
	case i.Password == "":
		errs = append(errs, "CLICKHOUSE_PASSWORD or CLICKHOUSE_PASSWORD_FILE must set a password for the default user")
	}

	// TieredMoveFactor must be a float in [0, 1]. Zero turns off moves by free space,
	// so only TTL moves parts to cold storage.
	if i.TieredMoveFactor != "" {
		f, err := strconv.ParseFloat(i.TieredMoveFactor, 64)
		if err != nil {
			errs = append(errs, fmt.Sprintf("TIERED_MOVE_FACTOR: invalid float %q", i.TieredMoveFactor))
		} else if math.IsNaN(f) || math.IsInf(f, 0) || f < 0 || f > 1 {
			errs = append(errs, fmt.Sprintf("TIERED_MOVE_FACTOR: must be in [0, 1] (got %v)", f))
		}
	}

	if i.AccessFile != "" {
		if err := access.ValidateListen(i.AccessListen); err != nil {
			errs = append(errs, err.Error())
		}
	}

	if i.InterserverPasswordFile != "" && strings.TrimSpace(i.InterserverUser) == "" {
		errs = append(errs, "CLICKHOUSE_INTERSERVER_USER must not be empty when CLICKHOUSE_INTERSERVER_PASSWORD_FILE is set")
	}

	if i.ClusterSecretEnabled && strings.TrimSpace(i.ClusterSecretFile) == "" {
		errs = append(errs, "CLICKHOUSE_CLUSTER_SECRET_FILE is required when CLICKHOUSE_CLUSTER_SECRET_ENABLED=true")
	}

	if i.SQLAccessStorage {
		errs = append(errs, i.sqlAccessStorageErrors()...)
	}

	// Conditional: replicated fields required when CH_REPLICATED=true
	if i.Replicated {
		if err := validateReplicated(i); err != nil {
			errs = append(errs, err...)
		}
	}

	// Conditional: object storage fields validated when cold storage or backups are enabled
	if i.ColdEnabled || i.BackupEnabled {
		if err := validateObjectStorage(i); err != nil {
			errs = append(errs, err...)
		}
	}

	if len(errs) > 0 {
		return fmt.Errorf("configuration errors:\n  - %s", strings.Join(errs, "\n  - "))
	}
	return nil
}

func validateReplicated(i *Input) []string {
	var errs []string
	if strings.TrimSpace(i.KeeperNodes) == "" {
		errs = append(errs, "CH_KEEPER_NODES is required when CH_REPLICATED=true (comma-separated keeper hostnames)")
	}
	if strings.TrimSpace(i.Replica) == "" {
		errs = append(errs, "CH_REPLICA is required when CH_REPLICATED=true (unique replica name, e.g. hostname)")
	}
	if strings.TrimSpace(i.DataNodes) == "" {
		errs = append(errs, "CH_DATA_NODES is required when CH_REPLICATED=true (comma-separated data node hostnames)")
	}
	return errs
}

func validateObjectStorage(i *Input) []string {
	var errs []string

	accessKey := strings.TrimSpace(i.S3AccessKey)
	secretKey := strings.TrimSpace(i.S3SecretKey)

	if (accessKey != "") != (secretKey != "") {
		errs = append(errs, "S3_ACCESS_KEY and S3_SECRET_KEY must both be set or both empty")
	}

	return errs
}

var namedCollectionsKeyRE = regexp.MustCompile(`^[0-9a-fA-F]{32}$`)

// sqlAccessStorageErrors are the inputs CLICKHOUSE_SQL_ACCESS_STORAGE needs (ADR-259).
func (i *Input) sqlAccessStorageErrors() []string {
	var errs []string
	const mode = "CLICKHOUSE_SQL_ACCESS_STORAGE: "
	if i.DynamicOnly {
		errs = append(errs, mode+"cannot run with dynamic-only mode (access.yaml), which refuses the admin user's password")
	}
	if user := strings.TrimSpace(i.AdminUser); user == "" || user == "default" {
		errs = append(errs, mode+"CLICKHOUSE_ADMIN_USER must name a user other than default")
	} else if slices.Contains(i.RenderedUserNames, user) {
		errs = append(errs, mode+"CLICKHOUSE_ADMIN_USER "+user+" is already a user in the access file or the LangWatchQL model; pick another name")
	}
	if strings.TrimSpace(i.AdminPasswordFile) == "" {
		errs = append(errs, mode+"CLICKHOUSE_ADMIN_PASSWORD_FILE is required")
	} else if i.AdminPassword == i.Password {
		errs = append(errs, mode+"the admin user's password must differ from the default user's")
	}
	if strings.TrimSpace(i.NamedCollectionsKeyFile) == "" {
		errs = append(errs, mode+"CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE is required")
	} else if !namedCollectionsKeyRE.MatchString(i.NamedCollectionsKey) {
		errs = append(errs, mode+"CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE must hold 32 hex characters "+
			"(a 128-bit key, generate with `openssl rand -hex 16`)")
	}
	if !filepath.IsAbs(i.LocalAccessPath) {
		errs = append(errs, mode+"CLICKHOUSE_LOCAL_ACCESS_PATH must be an absolute path")
	}
	return errs
}

// dynamicOnlyErrors are the inputs dynamic-only mode refuses (ADR-198).
func (i *Input) dynamicOnlyErrors() []string {
	var errs []string
	const mode = "dynamic-only mode (access.yaml): "
	if i.Password != "" {
		errs = append(errs, mode+"unset CLICKHOUSE_PASSWORD and CLICKHOUSE_PASSWORD_FILE; "+
			"the default user gets no password and no network, logins are tokens only")
	}
	if !filepath.IsAbs(i.AccessBootstrapDir) {
		errs = append(errs, mode+"CLICKHOUSE_ACCESS_BOOTSTRAP_DIR must be an absolute path (mount a tmpfs there)")
	}
	if i.Replicated && !i.ClusterSecretEnabled {
		errs = append(errs, mode+"set CLICKHOUSE_CLUSTER_SECRET_ENABLED=true; without the cluster secret "+
			"replicas log in to each other as default, which is locked")
	}
	return errs
}
