package gowatch

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// @scenario "A Go edit burst rebuilds the combined child once, after the quiet window"
func TestClockWaitsOutTheQuietWindow(t *testing.T) {
	at := time.Unix(0, 0)
	c := Clock{Quiet: 2 * time.Second, MaxWait: 30 * time.Second}
	if c.Due(at) {
		t.Fatal("due with no change")
	}
	c.Change(at)
	c.Change(at.Add(1500 * time.Millisecond))
	if c.Due(at.Add(3 * time.Second)) {
		t.Fatal("due before the quiet window since the last change passed")
	}
	if !c.Due(at.Add(3500 * time.Millisecond)) {
		t.Fatal("not due after the quiet window")
	}
	c.Reset()
	if c.Due(at.Add(time.Hour)) {
		t.Fatal("due again after reset with no new change")
	}
}

// @scenario "A steady trickle of Go edits still rebuilds within the max wait"
func TestClockMaxWaitBoundsATrickle(t *testing.T) {
	at := time.Unix(0, 0)
	c := Clock{Quiet: 2 * time.Second, MaxWait: 30 * time.Second}
	for s := 0; s < 30; s++ {
		c.Change(at.Add(time.Duration(s) * time.Second))
		if c.Due(at.Add(time.Duration(s) * time.Second)) {
			t.Fatalf("due at %ds, inside both windows", s)
		}
	}
	if !c.Due(at.Add(30 * time.Second)) {
		t.Fatal("trickle never rebuilt within the max wait")
	}
}

func TestFingerprintIgnoresTestsAndNodeModules(t *testing.T) {
	repo := t.TempDir()
	write := func(rel string) {
		path := filepath.Join(repo, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(rel+time.Now().String()), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("pkg/a/a.go")
	before := Fingerprint(repo)
	write("pkg/a/a_test.go")
	write("services/x/node_modules/y/z.go")
	write("services/x/web/dist/app.js")
	if Fingerprint(repo) != before {
		t.Fatal("a test file, node_modules or a dist changed the fingerprint")
	}
	write("services/x/x.go")
	if Fingerprint(repo) == before {
		t.Fatal("a new source file did not change the fingerprint")
	}
}

func sleeper(ctx context.Context) (*exec.Cmd, error) {
	cmd := exec.CommandContext(ctx, "sleep", "60")
	err := cmd.Start()
	return cmd, err
}

// @scenario "A failed Go build keeps the running child"
func TestFailedBuildKeepsTheRunningChild(t *testing.T) {
	isBroken := false
	s := &Swapper{
		Build: func(context.Context) error {
			if isBroken {
				return errors.New("compile error")
			}
			return nil
		},
		Start: sleeper, Grace: time.Second, Log: func(string) {},
	}
	defer s.Stop()
	if err := s.Rebuild(t.Context()); err != nil {
		t.Fatal(err)
	}
	first := s.Pid()
	isBroken = true
	if err := s.Rebuild(t.Context()); err == nil {
		t.Fatal("a failed build reported success")
	}
	if s.Pid() != first {
		t.Fatalf("failed build replaced the child: %d -> %d", first, s.Pid())
	}
	isBroken = false
	if err := s.Rebuild(t.Context()); err != nil {
		t.Fatal(err)
	}
	if s.Pid() == first || s.Pid() == 0 {
		t.Fatal("a good build did not swap in a new child")
	}
}

func TestFingerprintPathsSeesAWatchedFileAndATreeButNotATest(t *testing.T) {
	root := t.TempDir()
	write := func(rel, body string) {
		path := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("go.mod", "module x\n")
	write("src/a.go", "package a\n")
	before := FingerprintPaths(root, "go.mod", "src", "missing")
	write("src/a_test.go", "package a\n")
	if FingerprintPaths(root, "go.mod", "src", "missing") != before {
		t.Error("a test file changed the fingerprint")
	}
	write("go.mod", "module x // edited\n")
	if FingerprintPaths(root, "go.mod", "src", "missing") == before {
		t.Error("an edited go.mod did not change the fingerprint")
	}
}

func TestUIFingerprintSeesBrowserSourceButNotTestsOrBackendHalves(t *testing.T) {
	repo := t.TempDir()
	write := func(rel string) {
		path := filepath.Join(repo, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(rel+time.Now().String()), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("modules/a/browser/src/a.tsx")
	before := UIFingerprint(repo)
	for _, ignored := range []string{
		"modules/a/browser/src/a.test.tsx", "modules/a/browser/src/__tests__/b.ts",
		"modules/a/process/src/service.ts", "apps/ui/dist/client/index.js",
		"packages/x/node_modules/y/z.ts", "apps/ui/.vite/deps.json", "apps/ui/src/notes.md",
	} {
		write(ignored)
		if UIFingerprint(repo) != before {
			t.Fatalf("%s changed the UI fingerprint", ignored)
		}
	}
	for _, watched := range []string{"apps/ui/src/main.tsx", "packages/design-system/theme.css", "enterprise/modules/b/browser/icon.svg", "modules/a/browser/package.json"} {
		write(watched)
		if fp := UIFingerprint(repo); fp == before {
			t.Fatalf("%s did not change the UI fingerprint", watched)
		} else {
			before = fp
		}
	}
}

// BenchmarkFingerprint is one idle poll of the go lane's watch over this checkout.
func BenchmarkFingerprint(b *testing.B) {
	root, err := filepath.Abs("../../../..")
	if err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	for b.Loop() {
		_ = Fingerprint(root)
	}
}

// BenchmarkUIFingerprint is one idle poll of the built UI's watch over this checkout.
func BenchmarkUIFingerprint(b *testing.B) {
	root, err := filepath.Abs("../../../..")
	if err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	for b.Loop() {
		_ = UIFingerprint(root)
	}
}

// BenchmarkUITreeIdlePoll is one idle poll of the built UI's watch with the
// directory listings kept from the poll before.
func BenchmarkUITreeIdlePoll(b *testing.B) {
	root, err := filepath.Abs("../../../..")
	if err != nil {
		b.Fatal(err)
	}
	tree := UITree(root)
	tree.Fingerprint()
	b.ReportAllocs()
	for b.Loop() {
		_ = tree.Fingerprint()
	}
}

// BenchmarkGoTreeIdlePoll is the go lane's idle poll with listings kept.
func BenchmarkGoTreeIdlePoll(b *testing.B) {
	root, err := filepath.Abs("../../../..")
	if err != nil {
		b.Fatal(err)
	}
	tree := GoTree(root)
	tree.Fingerprint()
	b.ReportAllocs()
	for b.Loop() {
		_ = tree.Fingerprint()
	}
}

func TestTreeKeptAcrossPollsSeesEditsNewFilesAndRemovals(t *testing.T) {
	root := t.TempDir()
	write := func(rel, body string) {
		path := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("src/a.go", "package a\n")
	tree := PathsTree(root, "src")
	last := tree.Fingerprint()
	steps := []struct {
		name   string
		change func()
	}{
		{"an edit in place", func() { write("src/a.go", "package a // edited\n") }},
		{"a new file in a known directory", func() { write("src/b.go", "package a\n") }},
		{"a new nested directory", func() { write("src/deep/c.go", "package deep\n") }},
		{"an edit inside the nested directory", func() { write("src/deep/c.go", "package deep // edited\n") }},
		{"a removed file", func() {
			if err := os.Remove(filepath.Join(root, "src", "b.go")); err != nil {
				t.Fatal(err)
			}
		}},
	}
	for _, step := range steps {
		step.change()
		fp := tree.Fingerprint()
		if fp == last {
			t.Errorf("%s did not change the fingerprint", step.name)
		}
		if fp != FingerprintPaths(root, "src") {
			t.Errorf("after %s the kept tree disagrees with a fresh walk", step.name)
		}
		last = fp
	}
	if tree.Fingerprint() != last {
		t.Error("an idle poll changed the fingerprint")
	}
}

// @scenario "A file added in the same clock tick as the last look is still seen"
func TestTreeSeesAFileAddedWithinTheDirectorysClockTick(t *testing.T) {
	root := t.TempDir()
	writeUnder(t, root, "src/a.go", "package a\n")
	src := filepath.Join(root, "src")
	tree := PathsTree(root, "src")
	before := tree.Fingerprint()
	info, err := os.Stat(src)
	if err != nil {
		t.Fatal(err)
	}
	writeUnder(t, root, "src/b.go", "package a\n")
	if err := os.Chtimes(src, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if tree.Fingerprint() == before {
		t.Error("a file added within the directory's clock tick was not seen")
	}
}
