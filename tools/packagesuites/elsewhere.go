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
// option that narrows it to a folder, such as --dir, is left out.
var valueOptions = []string{
	"--config", "-c", "--outputFile", "--reporter", "--coverage", "--bail", "--retry",
	"--maxWorkers", "--pool", "--environment", "--mode", "--testTimeout", "--hookTimeout", "--filter", "-F",
}

// namesFiles is whether a run's arguments narrow it to a file or folder: a word that is neither an
// option nor an option's value. After an option not in valueOptions, only a path is taken for one.
func namesFiles(arguments []string) bool {
	previous := ""
	for i := 0; i < len(arguments); i++ {
		word := arguments[i]
		// A redirection changes the shell's output, not the test arguments.
		if redirect, takesTarget := outputRedirection(word); redirect {
			if takesTarget {
				i++
			}
			continue
		}
		option := previous
		previous = word
		switch {
		case word == "|":
			return false
		case word == "--exclude" || strings.HasPrefix(word, "--exclude="):
			return true
		case word == "--coverage.enabled":
			previous = ""
			continue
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

// outputRedirection recognizes a shell output redirect, optionally with a file
// descriptor or an attached target. A separate target is not a test filter.
func outputRedirection(word string) (redirect, takesTarget bool) {
	operator := strings.TrimLeft(word, "0123456789")
	operator = strings.TrimPrefix(operator, "&")
	if !strings.HasPrefix(operator, ">") {
		return false, false
	}
	target := strings.TrimPrefix(operator, ">")
	target = strings.TrimPrefix(target, ">")
	target = strings.TrimPrefix(target, "&")
	target = strings.TrimPrefix(target, "|")
	return true, target == ""
}

// takesValue is whether the option's value is the next word. A dotted option, such as
// --outputFile.json, takes one as its parent does; bare --coverage takes none.
func takesValue(option string) bool {
	name, _, dotted := strings.Cut(option, ".")
	if strings.Contains(option, "=") || (name == "--coverage" && !dotted) {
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
