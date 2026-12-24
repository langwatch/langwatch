package ciguard

import (
	"encoding/json"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// An execute-only interpreter is what hides a code block's process on AWS
// Lambda, and it also makes the engine keep every run in its process group,
// which refuses setsid and setpgid to user code. Elsewhere a readable one lets
// an engine under an init keep both, so only the lambda stage may ship it
// execute-only, and it must (specs/nlp-go/_shared/contract.md §7).

// interpreterMode is what a stage leaves the interpreter as.
type interpreterMode int

const (
	modeReadable interpreterMode = iota
	modeExecOnly
	// modeUnknown: a copy from outside this file without --chmod, or a chmod
	// that may not run, which this guard cannot resolve.
	modeUnknown
)

// ExecOnlyInterpreter reports a stage other than lambda that leaves the python
// interpreter execute-only, a lambda stage that does not, and a stage whose
// interpreter mode it cannot resolve. The last instruction naming the
// interpreter decides; a stage starts from its parent.
func ExecOnlyInterpreter(repoRoot string) ([]string, error) {
	body, err := os.ReadFile(filepath.Join(repoRoot, GoServicesDockerfile))
	if err != nil {
		return nil, err
	}
	var problems []string
	stages, modes := interpreterFinalModes(string(body))
	for _, stage := range stages {
		switch {
		case modes[stage] == modeUnknown:
			problems = append(problems, fmt.Sprintf("%s: stage %q sets the interpreter's mode in a way this guard cannot resolve; copy it with --chmod or from a stage of this file, and chmod it unconditionally", GoServicesDockerfile, stage))
		case modes[stage] == modeExecOnly && stage != LambdaStage:
			problems = append(problems, fmt.Sprintf("%s: stage %q ships the interpreter execute-only; only the %s stage may", GoServicesDockerfile, stage, LambdaStage))
		case modes[stage] != modeExecOnly && stage == LambdaStage:
			problems = append(problems, fmt.Sprintf("%s: the %s stage does not ship the interpreter execute-only (COPY --chmod=0711 .../python3.11)", GoServicesDockerfile, LambdaStage))
		}
	}
	if !slices.Contains(stages, LambdaStage) {
		problems = append(problems, fmt.Sprintf("%s: the %s stage does not ship the interpreter execute-only (COPY --chmod=0711 .../python3.11)", GoServicesDockerfile, LambdaStage))
	}

	return problems, nil
}

// interpreterFinalModes walks the stages in order and says, per stage, what
// the interpreter ends it as. Stage names are case-insensitive, as Docker's
// are, so they are kept lower-case; an unnamed stage goes by its index.
func interpreterFinalModes(dockerfile string) ([]string, map[string]interpreterMode) {
	var stages []string
	modes := map[string]interpreterMode{}
	stage := ""
	for _, line := range joinedInstructions(dockerfile) {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		if strings.EqualFold(fields[0], "FROM") {
			from := fromStage(fields[1:])
			stage = strings.ToLower(from.name)
			if stage == "" {
				stage = strconv.Itoa(len(stages))
			}
			stages = append(stages, stage)
			modes[stage] = modes[strings.ToLower(from.from)]
		} else if mode, names := instructionMode(fields, modes, modes[stage]); names {
			modes[stage] = mode
		}
	}

	return stages, modes
}

// instructionMode judges one COPY, ADD or RUN: whether it names the
// interpreter, and if so what it leaves it as. modes holds the earlier
// stages', current what the interpreter is now. ADD is not followed.
func instructionMode(fields []string, modes map[string]interpreterMode, current interpreterMode) (interpreterMode, bool) {
	switch strings.ToUpper(fields[0]) {
	case "COPY":
		return copiedInterpreterMode(fields[1:], modes)
	case "ADD":
		return modeUnknown, slices.ContainsFunc(fields[1:], func(arg string) bool { return strings.Contains(arg, "python3") })
	case "RUN":
		return chmodedInterpreterMode(fields[1:], current)
	}

	return modeReadable, false
}

// joinedInstructions splits a Dockerfile into instructions, joining a line
// that ends in a backslash with the next.
func joinedInstructions(dockerfile string) []string {
	var out []string
	current := ""
	for _, line := range strings.Split(dockerfile, "\n") {
		trimmed := strings.TrimSpace(line)
		if body, continued := strings.CutSuffix(trimmed, "\\"); continued {
			current += body + " "
			continue
		}
		out = append(out, current+trimmed)
		current = ""
	}

	return append(out, current)
}

// copiedInterpreterMode reads `COPY [--flag...] src... dst`, JSON form too: a
// copy whose destination is the interpreter, or a directory a source named
// the interpreter lands in, takes its --chmod; without one it keeps the
// source's mode, known only for a stage of this file.
func copiedInterpreterMode(args []string, modes map[string]interpreterMode) (interpreterMode, bool) {
	chmod, source := "", ""
	var operands []string
	for _, arg := range args {
		if value, ok := strings.CutPrefix(arg, "--chmod="); ok {
			chmod = value
		} else if value, ok := strings.CutPrefix(arg, "--from="); ok {
			source = strings.ToLower(value)
		} else if !strings.HasPrefix(arg, "--") {
			operands = append(operands, arg)
		}
	}
	operands, readable := copyOperands(operands)
	if !readable {
		return modeUnknown, true
	}
	if !copiesOverInterpreter(operands) {
		return modeReadable, false
	}
	if chmod != "" {
		return octalOrSymbolicMode(chmod, modeReadable), true
	}
	if mode, built := modes[source]; built && source != "" {
		return mode, true
	}

	return modeUnknown, true
}

// copyOperands decodes a JSON-form operand list; false when one that names
// the interpreter cannot be decoded.
func copyOperands(operands []string) ([]string, bool) {
	if len(operands) == 0 || !strings.HasPrefix(operands[0], "[") {
		return operands, true
	}
	var decoded []string
	if err := json.Unmarshal([]byte(strings.Join(operands, " ")), &decoded); err != nil {
		return nil, !slices.ContainsFunc(operands, func(arg string) bool { return strings.Contains(arg, "python3") })
	}

	return decoded, true
}

// copiesOverInterpreter reports whether a copy writes the interpreter: its
// destination names it, or the destination is a directory (a trailing slash,
// several sources, or a directory the interpreter lives in) and a source names
// the interpreter or is such a directory.
func copiesOverInterpreter(operands []string) bool {
	if len(operands) < 2 {
		return false
	}
	sources, destination := operands[:len(operands)-1], operands[len(operands)-1]
	if namesInterpreter(destination) {
		return true
	}
	directory := strings.HasSuffix(destination, "/") || len(sources) > 1 || holdsInterpreter(destination)

	return directory && slices.ContainsFunc(sources, func(source string) bool {
		return namesInterpreter(source) || holdsInterpreter(source)
	})
}

// holdsInterpreter reports whether path is a directory an interpreter lives
// in, or one above it, so copying it copies the interpreter.
func holdsInterpreter(dir string) bool {
	return slices.Contains([]string{"/", "/bin", "/usr", "/usr/bin", "/usr/local", "/usr/local/bin"}, path.Clean(dir))
}

// chmodedInterpreterMode reads a RUN for what it does to the interpreter,
// starting from the mode it has: each chmod of it in turn, behind a wrapper
// such as sudo or env. Only a chmod in the RUN's last &&-chain, whose failure
// fails the RUN, is known to apply; an earlier one leaves the mode unknown. A
// ||, &, |, subshell or shell keyword makes the whole RUN unknown.
func chmodedInterpreterMode(args []string, current interpreterMode) (interpreterMode, bool) {
	words := runWords(args)
	text := strings.Join(words, " ")
	if len(words) > 0 && (strings.HasPrefix(words[0], "[") || strings.Contains(text, "<<")) {
		return modeUnknown, strings.Contains(text, "python3")
	}
	segments := shellSegments(text)
	plain, decisive := plainList(segments), lastChain(segments)
	mode, names := current, false
	for at, segment := range segments {
		changed, touched, followed := segmentMode(segment, mode)
		if !touched {
			continue
		}
		if !plain {
			return modeUnknown, true
		}
		mode, names = decided(changed, followed && at >= decisive), true
	}

	return mode, names
}

// decided is the mode a command leaves: what it changed when that is certain
// (followed, and in the last chain), else unknown.
func decided(changed interpreterMode, certain bool) interpreterMode {
	if !certain {
		return modeUnknown
	}

	return changed
}

// lastChain is where the RUN's last command list starts, the one whose exit
// status is the RUN's; an empty one after a trailing ; does not count.
func lastChain(segments []shellSegment) int {
	last := len(segments) - 1
	for last > 0 && len(segments[last].words) == 0 {
		last--
	}
	start := 0
	for at, segment := range segments[:last] {
		if segment.after == ";" {
			start = at + 1
		}
	}

	return start
}

// plainList reports a RUN of commands joined only by && and ;, with no
// subshell, substitution or shell keyword such as if or while.
func plainList(segments []shellSegment) bool {
	for _, segment := range segments {
		if !slices.Contains([]string{"", ";", "&&"}, segment.after) {
			return false
		}
		if len(segment.words) > 0 && slices.Contains(shellKeywords, segment.words[0]) {
			return false
		}
	}

	return true
}

// runWords drops a RUN's own --flags (--mount=...), which come first.
func runWords(args []string) []string {
	at := slices.IndexFunc(args, func(arg string) bool { return !strings.HasPrefix(arg, "--") })
	if at < 0 {
		return nil
	}

	return args[at:]
}

// shellSegment is one command of a RUN and the operator after it.
type shellSegment struct {
	words []string
	after string
}

// shellSegments splits a RUN at &&, ||, |, &, ;, parentheses and backquotes,
// with or without spaces, once redirections such as 2>&1 are out of the way.
func shellSegments(text string) []shellSegment {
	text = shellRedirection.ReplaceAllString(text, " ")
	bounds := shellOperator.FindAllStringIndex(text, -1)
	var segments []shellSegment
	start := 0
	for _, bound := range append(bounds, []int{len(text), len(text)}) {
		after := text[bound[0]:bound[1]]
		var words []string
		for _, word := range strings.Fields(text[start:bound[0]]) {
			words = append(words, shellQuotes.Replace(word))
		}
		segments = append(segments, shellSegment{words: words, after: after})
		start = bound[1]
	}

	return segments
}

// segmentMode is what one command does to the interpreter: the mode it
// leaves, whether it touches the interpreter, and whether this follows it.
func segmentMode(segment shellSegment, current interpreterMode) (interpreterMode, bool, bool) {
	command, opaque := unwrapped(segment.words)
	if opaque {
		return modeUnknown, opaqueMayTouch(segment.words), false
	}
	if len(command) == 0 {
		return current, false, true
	}
	name := filepath.Base(command[0])
	if name != "chmod" {
		mentions := slices.ContainsFunc(command, func(word string) bool { return strings.Contains(word, "python3") })
		return modeUnknown, mentions && slices.Contains(fileWriters, name), false
	}
	operands := slices.DeleteFunc(slices.Clone(command[1:]), chmodFlag)
	if slices.ContainsFunc(command[1:], unfollowedChmodOption) {
		return modeUnknown, chmodReaches(command[1:], operands), false
	}
	if len(operands) < 2 || !chmodReaches(command[1:], operands[1:]) {
		return current, false, true
	}

	return octalOrSymbolicMode(operands[0], current), true, true
}

// opaqueMayTouch reports whether a command behind an opaque wrapper may touch
// the interpreter: it names python3, or it is a chmod with a target that may
// reach it (a directory holding it, a glob or a variable).
func opaqueMayTouch(words []string) bool {
	if slices.ContainsFunc(words, func(word string) bool { return strings.Contains(word, "python3") }) {
		return true
	}
	chmod := slices.ContainsFunc(words, func(word string) bool { return filepath.Base(word) == "chmod" })

	return chmod && slices.ContainsFunc(words, func(word string) bool {
		return holdsInterpreter(word) || strings.ContainsAny(word, "$*?[")
	})
}

// unfollowedChmodOption is a long option that may set the mode itself, such
// as --reference=FILE; only those that do not are followed.
func unfollowedChmodOption(arg string) bool {
	followed := []string{"--recursive", "--verbose", "--changes", "--silent", "--quiet", "--preserve-root", "--no-preserve-root"}

	return strings.HasPrefix(arg, "--") && !slices.Contains(followed, arg)
}

// chmodReaches reports whether a chmod's targets include the interpreter: by
// name or glob, or a directory it lives in when the chmod is recursive.
func chmodReaches(args, targets []string) bool {
	if slices.ContainsFunc(targets, namesInterpreter) {
		return true
	}
	recursive := slices.ContainsFunc(args, func(arg string) bool {
		return arg == "--recursive" || (chmodFlag(arg) && !strings.HasPrefix(arg, "--") && strings.Contains(arg, "R"))
	})

	return recursive && slices.ContainsFunc(targets, holdsInterpreter)
}

// unwrapped drops NAME=value words, shell keywords and the wrappers that run
// the command after them (sudo, env, command, exec, nice, busybox...). A
// wrapper with an option is opaque: the option may take the next word.
func unwrapped(words []string) ([]string, bool) {
	for len(words) > 0 {
		switch {
		case envAssignment(words[0]) || slices.Contains(shellKeywords, words[0]):
			words = words[1:]
		case slices.Contains(commandWrappers, filepath.Base(words[0])):
			words = words[1:]
			if len(words) > 0 && strings.HasPrefix(words[0], "-") {
				return nil, true
			}
		default:
			return words, false
		}
	}

	return words, false
}

// shellKeywords open or continue a compound command, after which a command
// may or may not run.
var shellKeywords = []string{"if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac", "{", "}", "!"}

// commandWrappers run the command that follows them.
var commandWrappers = []string{"sudo", "doas", "env", "command", "exec", "nice", "nohup", "time", "busybox"}

// fileWriters change or replace a file in ways this does not follow; a shell
// is here for its -c string.
var fileWriters = []string{"install", "cp", "mv", "ln", "rsync", "setfacl", "sh", "bash", "dash", "ash"}

// envAssignment is a NAME=value word before a command.
var envAssignment = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`).MatchString

// shellQuotes removes the quoting a word may carry anywhere in it.
var shellQuotes = strings.NewReplacer(`"`, "", `'`, "", `\`, "")

var shellOperator = regexp.MustCompile("&&|\\|\\||;|\\||&|\\(|\\)|`")

// shellRedirection is a redirection that carries a & or |, such as 2>&1, &>
// or >|, which is not an operator.
var shellRedirection = regexp.MustCompile(`[0-9]*[<>]&[0-9-]*|&>>?|>\|`)

// chmodFlag is an option of chmod rather than its mode: a long option, or
// short ones (-R, -v, -c, -f). A symbolic mode such as -r is not.
var chmodFlag = regexp.MustCompile(`^(--.+|-[RvcfHLP]+)$`).MatchString

var interpreterName = regexp.MustCompile(`^python3(\.[0-9]+)?$`)

// namesInterpreter matches the interpreter by its file name, or a glob that
// would match it.
func namesInterpreter(path string) bool {
	base := filepath.Base(path)
	if strings.ContainsAny(base, "*?[") {
		for _, name := range []string{"python3", "python3.11", "python3.12"} {
			if matched, err := filepath.Match(base, name); err == nil && matched {
				return true
			}
		}
	}

	return interpreterName.MatchString(base)
}

// octalOrSymbolicMode is the interpreter mode a chmod argument leaves: octal,
// or symbolic clauses applied to the current mode; one it cannot read is
// unknown.
func octalOrSymbolicMode(mode string, current interpreterMode) interpreterMode {
	if bits, err := strconv.ParseUint(mode, 8, 32); err == nil {
		if bits&0o005 == 0o001 {
			return modeExecOnly
		}
		return modeReadable
	}

	return symbolicMode(mode, current)
}

// symbolicMode applies comma-separated symbolic clauses to the current mode.
func symbolicMode(mode string, current interpreterMode) interpreterMode {
	if current == modeUnknown {
		return modeUnknown
	}
	others := othersBits{read: current == modeReadable, execute: true}
	for _, clause := range strings.Split(mode, ",") {
		next, known := others.clause(clause)
		if !known {
			return modeUnknown
		}
		others = next
	}
	if others.execute && !others.read {
		return modeExecOnly
	}

	return modeReadable
}

// symbolicClause is one chmod clause: who, the operator, and the permissions.
var symbolicClause = regexp.MustCompile(`^([ugoa]*)([-+=])([rwxXst]*)$`)

// othersBits is the read and execute permission others hold.
type othersBits struct{ read, execute bool }

// clause applies one symbolic clause; false for one this cannot read, or one
// with X, which depends on the owner's and group's bits it does not model.
func (b othersBits) clause(clause string) (othersBits, bool) {
	parts := symbolicClause.FindStringSubmatch(clause)
	if len(parts) < 4 || strings.Contains(parts[3], "X") {
		return b, false
	}
	if parts[1] != "" && !strings.ContainsAny(parts[1], "oa") {
		return b, true
	}

	return b.apply(parts[2], parts[3]), true
}

// apply is one clause's operator applied to others' bits.
func (b othersBits) apply(op, perms string) othersBits {
	r, x := strings.Contains(perms, "r"), strings.Contains(perms, "x")
	switch op {
	case "+":
		return othersBits{read: b.read || r, execute: b.execute || x}
	case "-":
		return othersBits{read: b.read && !r, execute: b.execute && !x}
	}

	return othersBits{read: r, execute: x}
}
