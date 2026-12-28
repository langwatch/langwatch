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
	return strings.HasPrefix(rest, "$(") || (afterSpace && (rest[0] == '#' || rest[0] == '>' || strings.HasPrefix(rest, "2>")))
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
