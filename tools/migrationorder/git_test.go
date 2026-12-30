package migrationorder_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"github.com/langwatch/langwatch/tools/migrationorder"
)

const clickhouseDir = "packages/clickhouse-migrations/migrations"

func gitIn(t *testing.T, root string, args ...string) {
	t.Helper()
	gitWithEnv(t, root, nil, args...)
}

// gitWithEnv is gitIn with extra environment entries, which win over earlier
// ones because exec keeps the last value of a repeated key.
func gitWithEnv(t *testing.T, root string, env []string, args ...string) {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), "git", append([]string{"-C", root}, args...)...) //nolint:gosec // test helper driving git with fixed subcommands
	cmd.Env = append(append(os.Environ(),
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_CONFIG_SYSTEM=/dev/null",
		"GIT_AUTHOR_NAME=test", "GIT_AUTHOR_EMAIL=test@example.com",
		"GIT_COMMITTER_NAME=test", "GIT_COMMITTER_EMAIL=test@example.com",
	), env...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func initRepo(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	gitIn(t, root, "init", "-q", "-b", "main")
	return root
}

func commitMigration(t *testing.T, root, name string) {
	t.Helper()
	commitMigrationAt(t, root, clickhouseDir, name)
}

func commitMigrationAt(t *testing.T, root, directory, name string) {
	t.Helper()
	commitMigrationContent(t, root, directory, name, "SELECT 1;\n")
}

func commitMigrationContent(t *testing.T, root, directory, name, content string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(directory), name)
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	gitIn(t, root, "add", ".")
	gitIn(t, root, "commit", "-q", "-m", "add "+name)
}

func TestRepoInputs(t *testing.T) {
	// main starts with one migration; the branch adds one, renames the merged
	// one, and then main moves ahead — the exact staleness the check exists for.
	root := initRepo(t)
	commitMigration(t, root, "00040_a.sql")
	gitIn(t, root, "checkout", "-q", "-b", "feature")
	commitMigration(t, root, "00043_mine.sql")
	gitIn(t, root, "mv", clickhouseDir+"/00040_a.sql", clickhouseDir+"/00042_renamed.sql")
	gitIn(t, root, "commit", "-q", "-m", "rename merged migration")
	gitIn(t, root, "checkout", "-q", "main")
	commitMigration(t, root, "00041_theirs.sql")
	gitIn(t, root, "checkout", "-q", "feature")

	inputs, err := migrationorder.Repo{Root: root}.Inputs(t.Context(), "main")
	if err != nil {
		t.Fatal(err)
	}
	index := slices.IndexFunc(inputs, func(in migrationorder.Input) bool {
		return in.Set.Name == "ClickHouse"
	})
	if index < 0 {
		t.Fatalf("no ClickHouse input in %+v", inputs)
	}
	in := inputs[index]

	if want := []string{"00040_a.sql", "00041_theirs.sql"}; !slices.Equal(in.Base, want) {
		t.Errorf("Base = %v, want %v", in.Base, want)
	}
	if want := []string{"00040_a.sql"}; !slices.Equal(in.MergeBase, want) {
		t.Errorf("MergeBase = %v, want %v", in.MergeBase, want)
	}
	if want := []string{"00042_renamed.sql", "00043_mine.sql"}; !slices.Equal(in.Head, want) {
		t.Errorf("Head = %v, want %v", in.Head, want)
	}
	// The rename's old name must surface as touched: rename detection would
	// report only the destination and let the merged migration escape.
	if want := []string{"00040_a.sql"}; !slices.Equal(in.Touched, want) {
		t.Errorf("Touched = %v, want %v", in.Touched, want)
	}

	findings := migrationorder.Check(in)
	if len(findings) != 1 {
		t.Fatalf("got %d findings, want 1: %+v", len(findings), findings)
	}
	if findings[0].Entry != "00040_a.sql" {
		t.Errorf("finding entry = %q, want the renamed merged migration", findings[0].Entry)
	}
}

func TestRepoInputsRelocatedSet(t *testing.T) {
	// A repo restructure moves the whole migration directory. The relocated
	// merged migrations are history, not additions — only what the branch adds
	// on top is judged.
	previousDir := "langwatch/src/server/clickhouse/migrations"
	root := initRepo(t)
	commitMigrationAt(t, root, previousDir, "00040_a.sql")
	commitMigrationAt(t, root, previousDir, "00041_b.sql")
	gitIn(t, root, "checkout", "-q", "-b", "restructure")
	if err := os.MkdirAll(filepath.Join(root, filepath.Dir(filepath.FromSlash(clickhouseDir))), 0o750); err != nil {
		t.Fatal(err)
	}
	gitIn(t, root, "mv", previousDir, clickhouseDir)
	gitIn(t, root, "commit", "-q", "-m", "move migrations")
	commitMigration(t, root, "00042_mine.sql")

	inputs, err := migrationorder.Repo{Root: root}.Inputs(t.Context(), "main")
	if err != nil {
		t.Fatal(err)
	}
	index := slices.IndexFunc(inputs, func(in migrationorder.Input) bool {
		return in.Set.Name == "ClickHouse"
	})
	if index < 0 {
		t.Fatalf("no ClickHouse input in %+v", inputs)
	}
	in := inputs[index]

	// The moved entries surface as base history via the previous directory.
	if want := []string{"00040_a.sql", "00041_b.sql"}; !slices.Equal(in.Base, want) {
		t.Errorf("Base = %v, want %v", in.Base, want)
	}
	if findings := migrationorder.Check(in); len(findings) != 0 {
		t.Errorf("got findings for a pure relocation plus an in-order addition: %+v", findings)
	}
}

func TestRepoInputsFindsPrismaMigrationsInTheOldRoot(t *testing.T) {
	root := initRepo(t)
	commitMigrationAt(t, root, "platform/app/prisma/migrations", "20260827120000_old_root/migration.sql")
	gitIn(t, root, "checkout", "-q", "-b", "feature")

	inputs, err := migrationorder.Repo{Root: root}.Inputs(t.Context(), "main")
	if err != nil {
		t.Fatal(err)
	}
	index := slices.IndexFunc(inputs, func(in migrationorder.Input) bool {
		return in.Set.Name == "Prisma"
	})
	if index < 0 {
		t.Fatalf("no Prisma input in %+v", inputs)
	}

	want := []string{"platform/app/prisma/migrations/20260827120000_old_root"}
	if !slices.Equal(inputs[index].Misplaced, want) {
		t.Fatalf("Misplaced = %v, want %v", inputs[index].Misplaced, want)
	}
}

// @scenario "A PR into a long-running branch ports a migration main already released"
func TestRepoInputsPortOfAMigrationReleasedOnMain(t *testing.T) {
	// main released a migration from its old root. A long-running branch forked
	// earlier and numbered its own migration above it; a PR into that branch
	// ports main's migration under its exact name, because databases that ran
	// the release already recorded it under that name.
	const prismaDir = "packages/prisma-client/prisma/migrations"
	root := initRepo(t)
	commitMigrationAt(t, root, "platform/app/prisma/migrations", "20260901000000_shared/migration.sql")
	gitIn(t, root, "checkout", "-q", "-b", "long-branch")
	if err := os.MkdirAll(filepath.Join(root, filepath.Dir(filepath.FromSlash(prismaDir))), 0o750); err != nil {
		t.Fatal(err)
	}
	gitIn(t, root, "mv", "platform/app/prisma/migrations", prismaDir)
	gitIn(t, root, "commit", "-q", "-m", "move migrations")
	commitMigrationAt(t, root, prismaDir, "20260929100100_branch_own/migration.sql")
	gitIn(t, root, "checkout", "-q", "main")
	commitMigrationAt(t, root, "platform/app/prisma/migrations", "20260928120001_released/migration.sql")
	gitIn(t, root, "checkout", "-q", "long-branch")
	gitIn(t, root, "checkout", "-q", "-b", "port")
	commitMigrationAt(t, root, prismaDir, "20260928120001_released/migration.sql")

	prismaFindings := func(released ...string) []migrationorder.Finding {
		t.Helper()
		inputs, err := migrationorder.Repo{Root: root}.Inputs(t.Context(), "long-branch", released...)
		if err != nil {
			t.Fatal(err)
		}
		index := slices.IndexFunc(inputs, func(in migrationorder.Input) bool {
			return in.Set.Name == "Prisma"
		})
		if index < 0 {
			t.Fatalf("no Prisma input in %+v", inputs)
		}
		return migrationorder.Check(inputs[index])
	}

	if findings := prismaFindings(); len(findings) != 1 || findings[0].Entry != "20260928120001_released" {
		t.Errorf("without the release line, want one finding for the port, got %+v", findings)
	}
	if findings := prismaFindings("main"); len(findings) != 0 {
		t.Errorf("with main as a release line, the port is history, got findings %+v", findings)
	}
}

func TestRepoInputsPortWithDifferentSQLThanTheRelease(t *testing.T) {
	// The PR carries a migration under a name main released, but with other SQL.
	// Databases that ran the release recorded that name for main's SQL, so the
	// port would never run there: the name alone does not make it history.
	const prismaDir = "packages/prisma-client/prisma/migrations"
	root := initRepo(t)
	commitMigrationAt(t, root, "platform/app/prisma/migrations", "20260901000000_shared/migration.sql")
	gitIn(t, root, "checkout", "-q", "-b", "long-branch")
	if err := os.MkdirAll(filepath.Join(root, filepath.Dir(filepath.FromSlash(prismaDir))), 0o750); err != nil {
		t.Fatal(err)
	}
	gitIn(t, root, "mv", "platform/app/prisma/migrations", prismaDir)
	gitIn(t, root, "commit", "-q", "-m", "move migrations")
	gitIn(t, root, "checkout", "-q", "main")
	commitMigrationContent(t, root, "platform/app/prisma/migrations",
		"20260928120001_released/migration.sql", "ALTER TABLE a ADD COLUMN b TEXT;\n")
	gitIn(t, root, "checkout", "-q", "long-branch")
	gitIn(t, root, "checkout", "-q", "-b", "port")
	commitMigrationContent(t, root, prismaDir,
		"20260928120001_released/migration.sql", "DROP TABLE a;\n")

	inputs, err := migrationorder.Repo{Root: root}.Inputs(t.Context(), "long-branch", "main")
	if err != nil {
		t.Fatal(err)
	}
	index := slices.IndexFunc(inputs, func(in migrationorder.Input) bool {
		return in.Set.Name == "Prisma"
	})
	if index < 0 {
		t.Fatalf("no Prisma input in %+v", inputs)
	}

	want := []migrationorder.Divergence{{
		Entry: "20260928120001_released",
		Ref:   "main",
		Path:  "platform/app/prisma/migrations/20260928120001_released",
	}}
	if !slices.Equal(inputs[index].Diverged, want) {
		t.Fatalf("Diverged = %+v, want %+v", inputs[index].Diverged, want)
	}
	findings := migrationorder.Check(inputs[index])
	if len(findings) != 1 || findings[0].Entry != "20260928120001_released" {
		t.Fatalf("want one finding for the changed port, got %+v", findings)
	}
}

func TestTopLevelEntries(t *testing.T) {
	tests := []struct {
		name      string
		paths     []string
		directory string
		want      []string
	}{
		{
			name: "prisma directories dedupe to one entry and the lock file is dropped",
			paths: []string{
				"packages/prisma-client/prisma/migrations/20260102000000_new/migration.sql",
				"packages/prisma-client/prisma/migrations/20260102000000_new/README.md",
				"packages/prisma-client/prisma/migrations/20260101000000_old/migration.sql",
				"packages/prisma-client/prisma/migrations/migration_lock.toml",
			},
			directory: "packages/prisma-client/prisma/migrations",
			want:      []string{"20260101000000_old", "20260102000000_new"},
		},
		{
			name: "clickhouse files are taken flat and sorted",
			paths: []string{
				"packages/clickhouse-migrations/migrations/00041_b.sql",
				"packages/clickhouse-migrations/migrations/00040_a.sql",
			},
			directory: "packages/clickhouse-migrations/migrations",
			want:      []string{"00040_a.sql", "00041_b.sql"},
		},
		{
			name: "paths outside the directory are ignored, prefix-alikes included",
			paths: []string{
				"packages/prisma-client/prisma/migrations_archive/20260101000000_old/migration.sql",
				"packages/prisma-client/prisma/schema.prisma",
			},
			directory: "packages/prisma-client/prisma/migrations",
			want:      nil,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			entries := migrationorder.TopLevelEntries(test.paths, test.directory)
			if !slices.Equal(entries, test.want) {
				t.Fatalf("entries = %v, want %v", entries, test.want)
			}
		})
	}
}
