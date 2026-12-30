package packagesuites

import (
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/langwatch/langwatch/pkg/ciscan"
)

var workflowFile = regexp.MustCompile(`[\w.-]+\.ya?ml`)

// UnrunElsewhere is one annotation per script the register says another workflow runs, when the
// line names no workflow or the workflow has no step that runs the script of that package.
func UnrunElsewhere(entries []RegisterEntry, discovered []Package, root string) []string {
	var lines []string
	refuseEntry := func(problem string) {
		lines = append(lines, "::error file=.github/package-suites.excluded::"+problem)
	}
	for _, entry := range entries {
		name := workflowFile.FindString(entry.Reason)
		if name == "" {
			refuseEntry(fmt.Sprintf("'%s' names no workflow file. Say which one runs its scripts.", entry.Name))
			continue
		}
		workflow, err := ciscan.Load(root, ".github/workflows/"+name)
		if err != nil {
			refuseEntry(fmt.Sprintf("'%s' names %s, which cannot be read: %v", entry.Name, name, err))
			continue
		}
		pkg := Package{Name: entry.Name, Dir: dirOf(discovered, entry.Name)}
		for _, script := range entry.Scripts {
			if !runsScript(workflow, pkg, script) {
				refuseEntry(fmt.Sprintf("%s has no step that runs '%s' of %s, so no job runs it. Add the step, or take the script off the line.", name, script, entry.Name))
			}
		}
	}
	return lines
}

// dirOf is the folder of the package, empty when the workspace has none by that name.
func dirOf(discovered []Package, name string) string {
	for i := range discovered {
		if discovered[i].Name == name {
			return discovered[i].Dir
		}
	}
	return ""
}

// runsScript is whether a step runs the package's script by name. A unit suite may also be run by
// its vitest command, which is how the applications' own job shards it.
func runsScript(workflow *ciscan.Workflow, pkg Package, script string) bool {
	for name := range workflow.Jobs {
		job := workflow.Jobs[name]
		if slices.ContainsFunc(commandsOf(&job), func(command stepCommand) bool {
			return command.runs(script) && command.isFor(pkg)
		}) {
			return true
		}
	}
	return false
}

// stepCommand is one command of a job's step: its words, the folder it runs in when the workflow
// names one, and the job's matrix.
type stepCommand struct {
	words  []string
	dir    string
	matrix *yaml.Node
}

// commandsOf is every command the job's steps run. A continued line is joined to its next, and a
// matrix value is one word.
func commandsOf(job *ciscan.Job) []stepCommand {
	var commands []stepCommand
	for i := range job.Steps {
		dir := job.Steps[i].WorkingDirectory
		if dir == "" {
			dir = job.Defaults.Run.WorkingDirectory
		}
		run := strings.ReplaceAll(job.Steps[i].Run, "\\\n", " ")
		for _, command := range commandBreak.Split(matrixValue.ReplaceAllString(run, "matrix.$1."), -1) {
			commands = append(commands, stepCommand{strings.Fields(command), dir, &job.Strategy.Matrix})
		}
	}
	return commands
}

func (c stepCommand) runs(script string) bool {
	if i := slices.Index(c.words, script); i >= 0 {
		return !namesFiles(c.words[i+1:])
	}
	for i := 0; LaneOf(script) == laneShared && i+2 < len(c.words); i++ {
		if slices.Equal(c.words[i:i+3], []string{"exec", "vitest", "run"}) {
			return !namesFiles(c.words[i+3:])
		}
	}
	return false
}

// valueOptions take the next word as their value, which is no file the run is narrowed to. An
// option that narrows it to a folder or files, such as --dir or --exclude, is left out.
var valueOptions = []string{
	"--config", "-c", "--outputFile", "--reporter", "--coverage", "--bail", "--retry",
	"--maxWorkers", "--pool", "--environment", "--mode", "--testTimeout", "--hookTimeout", "--filter", "-F",
}

// booleanOptions take no value, so the word after one can still be a file filter.
var booleanOptions = []string{"--coverage.enabled"}

// namesFiles is whether a run's arguments narrow it to a file or folder: a word that is neither an
// option nor an option's value. After an option not in valueOptions, only a path is taken for one.
// Redirections are skipped, targets included, because words after one still reach the command.
func namesFiles(arguments []string) bool {
	previous := ""
	for i := 0; i < len(arguments); i++ {
		word := arguments[i]
		if word == "|" || word == "|&" {
			return false
		}
		if consumesNext, redirect := redirection(word); redirect {
			if consumesNext && i+1 < len(arguments) {
				i++
			}
			continue
		}
		name, _, _ := strings.Cut(word, "=")
		if name == "--exclude" {
			return true
		}
		option := previous
		previous = word
		switch {
		case strings.HasPrefix(word, "-"), strings.HasPrefix(word, "$"):
			continue
		case takesValue(option):
			previous = ""
			continue
		case option == "" || option == "--" || strings.Contains(option, "="):
			return true
		case strings.Contains(word, "/") || strings.Contains(word, ".test."):
			return true
		}
	}
	return false
}

// redirection says whether a word is a shell redirection and, unless its target is attached or is
// a file descriptor such as in 2>&1, whether the next word is that target.
func redirection(word string) (consumesNext, ok bool) {
	at := strings.IndexAny(word, "<>")
	if at < 0 {
		return false, false
	}
	if prefix := word[:at]; prefix != "" && prefix != "&" && strings.Trim(prefix, "0123456789") != "" {
		return false, false
	}
	rest := word[at:]
	switch {
	case strings.HasPrefix(rest, ">>"), strings.HasPrefix(rest, "<<"):
		rest = rest[2:]
	case strings.HasPrefix(rest, ">&"), strings.HasPrefix(rest, "<&"):
		return rest[2:] == "", true
	default:
		rest = rest[1:]
	}
	return rest == "", true
}

// takesValue is whether the option's value is the next word. A dotted option, such as
// --outputFile.json or --coverage.provider, takes one as its parent does; bare --coverage and
// boolean options such as --coverage.enabled take none.
func takesValue(option string) bool {
	name, _, dotted := strings.Cut(option, ".")
	if strings.Contains(option, "=") || (name == "--coverage" && !dotted) || slices.Contains(booleanOptions, option) {
		return false
	}
	return slices.Contains(valueOptions, name)
}

// isFor is whether the command is the package's: its --filter names the package, or without one it
// runs in the package's folder.
func (c stepCommand) isFor(pkg Package) bool {
	filters := filtersOf(c.words)
	if len(filters) == 0 {
		return c.dir != "" && path.Clean(c.dir) == pkg.Dir
	}
	return slices.ContainsFunc(filters, func(filter string) bool {
		return slices.Contains(matrixNames(filter, c.matrix), pkg.Name)
	})
}

// filtersOf is the packages a pnpm command names with --filter.
func filtersOf(command []string) []string {
	var filters []string
	for i, word := range command {
		name, value, inline := strings.Cut(word, "=")
		if name != "--filter" && name != "-F" {
			continue
		}
		if !inline && i+1 < len(command) {
			value = command[i+1]
		}
		filters = append(filters, strings.Trim(value, "\"'"))
	}
	return filters
}

var (
	// commandBreak is where one shell command ends and the next begins.
	commandBreak = regexp.MustCompile(`&&|;|\|\||\n`)
	matrixValue  = regexp.MustCompile(`\$\{\{\s*matrix\.([\w-]+)\s*\}\}`)
	matrixTaken  = regexp.MustCompile(`matrix\.([\w-]+)\.`)
	matrixWord   = regexp.MustCompile(`[@\w/-]+`)
)

// matrixNames is what a filter reads as for each value of the matrix entry it takes, whether the
// matrix lists the values, gives them in its include rows, or picks them from an expression that
// spells them out.
func matrixNames(filter string, matrix *yaml.Node) []string {
	taken := matrixTaken.FindStringSubmatch(filter)
	if taken == nil {
		return []string{filter}
	}
	var names []string
	for _, values := range matrixValues(matrix, taken[1]) {
		for _, value := range append([]*yaml.Node{values}, values.Content...) {
			for _, word := range matrixWord.FindAllString(value.Value, -1) {
				names = append(names, strings.ReplaceAll(filter, taken[0], word))
			}
		}
	}
	return names
}

// matrixValues is what the matrix holds under the key, in the matrix itself and its include rows.
func matrixValues(matrix *yaml.Node, key string) []*yaml.Node {
	var values []*yaml.Node
	for i := 0; i+1 < len(matrix.Content); i += 2 {
		switch matrix.Content[i].Value {
		case key:
			values = append(values, matrix.Content[i+1])
		case "include":
			for _, row := range matrix.Content[i+1].Content {
				values = append(values, matrixValues(row, key)...)
			}
		}
	}
	return values
}
