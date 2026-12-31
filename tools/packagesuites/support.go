package packagesuites

import (
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Test support is every file under __tests__ or __fixtures__ that is no test. A package's
// dependants run the part its manifest and its own source lead to, and none of the rest.
// Spec: specs/ci/package-suites-reach.feature

var testSupport = regexp.MustCompile(`(^|/)(__tests__|__fixtures__)(/|$)`)

var testFile = regexp.MustCompile(`\.(test|spec|stories)\.[a-z]+$`)

var codeFile = regexp.MustCompile(`\.[cm]?[jt]sx?$`)

// runnerConfig is a file only the package's own test runs load.
var runnerConfig = regexp.MustCompile(`(^|/)vitest\.[^/]*config\.[a-z]+$`)

// quoted is what follows a quote mark, up to a closing one, a space or a template's variable.
var quoted = regexp.MustCompile("[\"'`]([^\"'`\\s$]+)")

// named is text with a name in it, unlike `.` and `/`.
var named = regexp.MustCompile(`\w`)

// builtFolders hold nothing a person changes, and too many files to read.
var builtFolders = []string{"node_modules", "dist", ".nx"}

// packageFiles are one package's files, by path with and without the extension.
type packageFiles struct {
	workspace, at string
	named         map[string][]string
	// support is the test support under each folder.
	support map[string][]string
	all     []string
}

func filesOf(workspace, at string) *packageFiles {
	return &packageFiles{workspace: workspace, at: at, named: map[string][]string{}, support: map[string][]string{}}
}

// supportRun is the package's files its dependants can run: a walk over every path named in quotes,
// from the manifest and the files matching runtime. A path that names a folder leads to all of its
// test support, so a file is left out only when nothing names it. The changed files count as
// present, since one of them may be deleted.
func supportRun(files *packageFiles, runtime *fileSet, changed []string) (map[string]bool, error) {
	if err := files.list(changed); err != nil {
		return nil, err
	}
	run := map[string]bool{}
	for _, file := range files.all {
		if runtime.matches(file) && !runnerConfig.MatchString(file) {
			files.follow(file, run)
		}
	}
	return run, nil
}

// follow adds a file and every file it leads to.
func (f *packageFiles) follow(file string, run map[string]bool) {
	if run[file] {
		return
	}
	run[file] = true
	for _, next := range f.namedIn(file) {
		f.follow(next, run)
	}
}

func (f *packageFiles) list(changed []string) error {
	err := filepath.WalkDir(filepath.Join(f.workspace, f.at), func(at string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return skipBuilt(entry.Name())
		}
		file, err := filepath.Rel(f.workspace, at)
		f.add(filepath.ToSlash(file))
		return err
	})
	for _, file := range changed {
		if strings.HasPrefix(file, f.at+"/") && !slices.Contains(f.named[file], file) {
			f.add(file)
		}
	}
	return err
}

func skipBuilt(folder string) error {
	if slices.Contains(builtFolders, folder) {
		return filepath.SkipDir
	}
	return nil
}

func (f *packageFiles) add(file string) {
	f.named[file] = append(f.named[file], file)
	if bare := strings.TrimSuffix(file, path.Ext(file)); bare != file {
		f.named[bare] = append(f.named[bare], file)
	}
	f.all = append(f.all, file)
	if !testSupport.MatchString(file) || testFile.MatchString(file) {
		return
	}
	for folder := path.Dir(file); folder != "."; folder = path.Dir(folder) {
		f.support[folder] = append(f.support[folder], file)
	}
}

// namedIn is every file of the package a file names. One that is gone or holds no code names none.
func (f *packageFiles) namedIn(file string) []string {
	isManifest := file == f.at+"/package.json"
	if !isManifest && !codeFile.MatchString(file) {
		return nil
	}
	source, err := os.ReadFile(filepath.Join(f.workspace, file))
	if err != nil {
		return nil
	}
	var found []string
	for _, match := range quoted.FindAllStringSubmatch(string(source), -1) {
		text, _, isGlob := strings.Cut(match[1], "*")
		// A manifest's pattern over the whole source exports nothing by name.
		if isManifest && isGlob && !testSupport.MatchString(text) {
			continue
		}
		found = append(found, f.target(file, text)...)
	}
	return found
}

// target is the files a path in quotes leads to from the file that names it.
func (f *packageFiles) target(from, text string) []string {
	inSupport, relative := testSupport.MatchString(from), strings.HasPrefix(text, ".")
	if !named.MatchString(text) {
		if relative && inSupport {
			return f.resolve(path.Join(path.Dir(from), text), true)
		}
		return nil
	}
	// The manifests' own alias, "#*" for "./src/*.ts".
	if rest, ok := strings.CutPrefix(text, "#"); ok {
		return f.resolve(path.Join(f.at, "src", rest), false)
	}
	namesSupport := testSupport.MatchString(text)
	found := f.resolve(path.Join(path.Dir(from), text), relative || inSupport || namesSupport)
	if namesSupport && !relative {
		found = append(found, f.resolve(path.Join(f.at, text), true)...)
	}
	return found
}

// resolve is the file of that name or the index of that folder, or, for a path that may be read
// as a folder, all test support in it.
func (f *packageFiles) resolve(name string, folder bool) []string {
	bare := name
	if codeFile.MatchString(name) {
		bare = strings.TrimSuffix(name, path.Ext(name))
	}
	for _, spelling := range []string{name, bare, name + "/index"} {
		if files := f.named[spelling]; len(files) > 0 {
			return files
		}
	}
	if folder {
		return f.support[name]
	}
	return nil
}
