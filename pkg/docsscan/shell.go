package docsscan

import "strings"

// shellLine reads one documented shell line the small way a page needs: quotes
// and backslash escapes, the separators between commands (`&&`, `||`, `|`, `;`),
// and what ends a command's words (a redirect, a comment, `$(`). It is not a
// shell: no expansion, no here-documents, no nested substitutions.
type shellLine struct {
	text     string
	quote    byte
	dropping bool
	comment  bool
	current  strings.Builder
	segments []string
}

// shellSegments splits a line into the commands it runs.
func shellSegments(text string) []string {
	line := &shellLine{text: text}
	for at := 0; at < len(text); {
		at += line.step(at)
	}
	line.end()
	return line.segments
}

// openQuote reports whether a line stops inside a quoted argument.
func openQuote(text string) bool {
	line := &shellLine{text: text}
	for at := 0; at < len(text); {
		at += line.step(at)
	}
	return line.quote != 0
}

// step reads the character at `at` and returns how many it consumed.
func (l *shellLine) step(at int) int {
	c := l.text[at]
	if l.comment {
		return len(l.text) - at
	}
	if l.quote != 0 {
		return l.inQuote(at, c)
	}
	if width := l.separator(at); width > 0 {
		l.end()
		return width
	}
	if l.endsWords(at) {
		l.dropping = true
		l.comment = c == '#'
	}
	if c == '"' || c == '\'' {
		l.quote = c
	}
	if c == '\\' && at+1 < len(l.text) {
		l.keep(l.text[at : at+2])
		return 2
	}
	l.keepByte(c)
	return 1
}

func (l *shellLine) inQuote(at int, c byte) int {
	if c == '\\' && l.quote == '"' && at+1 < len(l.text) {
		l.keep(l.text[at : at+2])
		return 2
	}
	if c == l.quote {
		l.quote = 0
	}
	l.keepByte(c)
	return 1
}

// separator is the width of a command separator at `at`, or 0.
func (l *shellLine) separator(at int) int {
	rest := l.text[at:]
	if strings.HasPrefix(rest, "&&") || strings.HasPrefix(rest, "||") {
		return 2
	}
	if rest[0] == '|' || rest[0] == ';' {
		return 1
	}
	return 0
}

// endsWords reports a redirect, a comment or a command substitution at `at`:
// what follows is not an argument of the command.
func (l *shellLine) endsWords(at int) bool {
	rest := l.text[at:]
	afterSpace := at == 0 || l.text[at-1] == ' ' || l.text[at-1] == '\t'
	return strings.HasPrefix(rest, "$(") || startsComment(l.text, at) ||
		(afterSpace && (rest[0] == '>' || strings.HasPrefix(rest, "2>")))
}

func (l *shellLine) keep(s string) {
	if !l.dropping {
		l.current.WriteString(s)
	}
}

func (l *shellLine) keepByte(c byte) {
	if !l.dropping {
		l.current.WriteByte(c)
	}
}

func (l *shellLine) end() {
	if segment := strings.TrimSpace(l.current.String()); segment != "" {
		l.segments = append(l.segments, segment)
	}
	l.current.Reset()
	l.dropping = false
}

// commandsOf is every command a line runs: its segments, and the segments of
// each `$( … )` in it, read as commands of their own.
func commandsOf(text string) []string {
	commands := shellSegments(text)
	for _, inner := range substitutions(text) {
		commands = append(commands, commandsOf(inner)...)
	}
	return commands
}

// substitutions returns the inside of each outermost `$( … )` that the shell
// would run: not in single quotes, not escaped, not after a comment's `#`.
func substitutions(text string) []string {
	var inners []string
	inDouble := false
	for at := 0; at < len(text); at++ {
		switch c := text[at]; {
		case c == '\\':
			at++
		case c == '"':
			inDouble = !inDouble
		case inDouble:
			at += substitutionAt(text, at, &inners)
		case c == '\'':
			at += skipQuoted(text[at:])
		case c == '#' && startsComment(text, at):
			return inners
		default:
			at += substitutionAt(text, at, &inners)
		}
	}
	return inners
}

// substitutionAt records the `$( … )` starting at `at`, if one does, and
// returns how far past `at` it reaches.
func substitutionAt(text string, at int, inners *[]string) int {
	if !strings.HasPrefix(text[at:], "$(") {
		return 0
	}
	width := closingParen(text[at+2:])
	*inners = append(*inners, text[at+2:at+2+width])
	return 2 + width
}

// skipQuoted is the offset of the quote that closes the one at text[0].
func skipQuoted(text string) int {
	if end := strings.IndexByte(text[1:], text[0]); end >= 0 {
		return end + 1
	}
	return len(text) - 1
}

// closingParen is the length of the text before the `)` that closes an
// already-open parenthesis, or the whole text when none does.
func closingParen(text string) int {
	depth := 1
	for at := 0; at < len(text); at++ {
		switch text[at] {
		case '\'':
			at += skipQuoted(text[at:])
		case '(':
			depth++
		case ')':
			if depth--; depth == 0 {
				return at
			}
		}
	}
	return len(text)
}

// startsComment reports a `#` the shell reads as a comment: at the start of a
// word, after a space, a tab or a command separator.
func startsComment(text string, at int) bool {
	return text[at] == '#' && (at == 0 || strings.ContainsRune(" \t;&|", rune(text[at-1])))
}
