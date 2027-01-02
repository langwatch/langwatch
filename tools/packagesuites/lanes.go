package packagesuites

import (
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// repoScanScript is run for every package by its own step of the package suites job.
const repoScanScript = "test:repo"

var integrationFile = regexp.MustCompile(`\.integration\.test\.tsx?$`)

// vitestCommand is one `vitest run` of a script: the files it filters by name or leaves out.
type vitestCommand struct {
	config           string
	filters, exclude []string
	// narrowed is true when an option picks files or tests in a way this reader cannot follow.
	narrowed bool
}

// narrowingOptions leave files or tests out by a rule other than a path.
var narrowingOptions = []string{"--project", "--dir", "--root", "-r", "--testNamePattern", "-t", "--shard", "--changed"}

// vitestCommandsOf reads the `vitest run` commands of a script's body.
func vitestCommandsOf(body string) []vitestCommand {
	var found []vitestCommand
	for _, command := range scriptSeparator.Split(body, -1) {
		if _, args, ok := strings.Cut(command, "vitest run"); ok {
			found = append(found, vitestCommandFrom(strings.Fields(args)))
		}
	}
	return found
}

func vitestCommandFrom(args []string) vitestCommand {
	var command vitestCommand
	for i := 0; i < len(args); i++ {
		name, value, inline := strings.Cut(args[i], "=")
		takesValue := name == "--config" || name == "-c" || name == "--exclude"
		if takesValue && !inline && i+1 < len(args) {
			i++
			value = args[i]
		}
		value = strings.Trim(value, "\"'")
		switch {
		case slices.Contains(narrowingOptions, name):
			command.narrowed = true
		case name == "--exclude":
			command.exclude = append(command.exclude, value)
		case takesValue:
			command.config = value
		case !strings.HasPrefix(name, "-"):
			command.filters = append(command.filters, strings.Trim(args[i], "\"'"))
		}
	}
	return command
}

// collects is whether the command run in dir picks the file, a path relative to dir.
func (c vitestCommand) collects(dir, file string) bool {
	named := func(filter string) bool { return strings.Contains(file, filter) }
	if c.narrowed {
		return false
	}
	if len(c.filters) > 0 && !slices.ContainsFunc(c.filters, named) {
		return false
	}
	if (fileGlobs{exclude: c.exclude}).collects(file) {
		return globsOf(c.configSource(dir)).collects(file)
	}
	return false
}

// configSource is the config the command reads, empty when the package has none.
func (c vitestCommand) configSource(dir string) string {
	candidates := []string{c.config}
	if c.config == "" {
		candidates = []string{"vitest.config.ts", "vitest.config.mts", "vitest.config.js", "vitest.config.mjs"}
	}
	for _, name := range candidates {
		if source, err := os.ReadFile(filepath.Join(dir, name)); err == nil {
			return string(source)
		}
	}
	return ""
}

// Unrun names every integration test file no CI script collects. The scripts are the ones the
// gate runs or the excluded register says another job runs, plus the repo-scanning one.
func Unrun(projects []PnpmProject, root string) ([]string, error) {
	files, err := integrationFiles(root)
	if err != nil {
		return nil, err
	}
	owners := ownersOf(projects, root)
	lanes := map[string][]vitestCommand{}
	var unrun []string
	for _, file := range files {
		dir := ownerOf(file, owners)
		if _, read := lanes[dir]; !read {
			if lanes[dir], err = laneCommands(filepath.Join(root, dir)); err != nil {
				return nil, err
			}
		}
		if !collectedBy(lanes[dir], filepath.Join(root, dir), strings.TrimPrefix(file, dir+"/")) {
			unrun = append(unrun, file)
		}
	}
	return unrun, nil
}

func collectedBy(commands []vitestCommand, dir, file string) bool {
	return slices.ContainsFunc(commands, func(command vitestCommand) bool { return command.collects(dir, file) })
}

// laneCommands is the vitest commands of every script of the package CI runs.
func laneCommands(dir string) ([]vitestCommand, error) {
	scripts, err := manifestScripts(filepath.Join(dir, "package.json"))
	if err != nil {
		return nil, err
	}
	var commands []vitestCommand
	for _, script := range append(ScriptsFor(scripts), repoScanScript) {
		body, _ := scripts[script].(string)
		commands = append(commands, vitestCommandsOf(body)...)
	}
	return commands, nil
}

// ownersOf is every project's directory relative to root, the root project left out.
func ownersOf(projects []PnpmProject, root string) []string {
	var dirs []string
	for _, project := range projects {
		if dir, err := filepath.Rel(root, project.Path); err == nil && dir != "." {
			dirs = append(dirs, filepath.ToSlash(dir))
		}
	}
	return dirs
}

// ownerOf is the deepest project holding the file, "." when none does.
func ownerOf(file string, dirs []string) string {
	for dir := path.Dir(file); dir != "."; dir = path.Dir(dir) {
		if slices.Contains(dirs, dir) {
			return dir
		}
	}
	return "."
}

// integrationFiles is every *.integration.test.ts(x) under root, installed and built trees and
// dot folders left out.
func integrationFiles(root string) ([]string, error) {
	return filesNamed(root, integrationFile.MatchString)
}

// filesNamed lists the files of the workspace whose path from the root the predicate accepts.
func filesNamed(root string, isWanted func(string) bool) ([]string, error) {
	var files []string
	err := filepath.WalkDir(root, func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return skipBuiltTree(root, file)
		}
		relative, _ := filepath.Rel(root, file)
		if relative = filepath.ToSlash(relative); isWanted(relative) {
			files = append(files, relative)
		}
		return nil
	})
	return files, err
}

func skipBuiltTree(root, dir string) error {
	name := filepath.Base(dir)
	if dir != root && (name == "node_modules" || name == "dist" || strings.HasPrefix(name, ".")) {
		return filepath.SkipDir
	}
	return nil
}

// unrunLines is one annotation per integration test file no CI script collects.
func unrunLines(files []string) []string {
	lines := make([]string, len(files))
	for i, file := range files {
		lines[i] = fmt.Sprintf("::error file=%s::no CI job runs this file: no test, test:unit or test:integration script of its package collects it. Collect it in one of those lanes.", file)
	}
	return lines
}
