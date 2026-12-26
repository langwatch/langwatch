import { describe, expect, it } from "vitest";

import { isPlainCommand } from "../plain-command";

describe("given the plain grammar a command must fit to run without a card", () => {
  /** @scenario "A line is read where bash ends it" */
  it("leaves out every form bash could read in another way, one line per rule", () => {
    const outside: Record<string, string> = {
      "a bracket that starts a word": "ls [ab]x",
      "a lone ampersand": "ls & ls",
      "a trailing ampersand": "ls &",
      "a brace list": "ls {a,b}",
      "a brace inside a word": "ls a{b}",
      "an open brace alone": "ls a{b",
      "a carriage return": "ls a\rb",
      "a no-break space": "ls a\u00a0b",
      "an unquoted delimiter": "cat <<EOF\nx\nEOF",
      "an unusual delimiter": "cat <<'E-F'\nx\nE-F",
      "a here-document with no end": "cat <<'EOF'\nx",
      "a delimiter joined to a word": "cat <<'EOF'x\nx\nEOF",
      "a here-string": "cat <<<x",
      "a tilde that starts a word": "ls ~/x",
      "a tilde after an equals sign": "ls --a=~/x",
      "a tilde after a colon": "ls a:~/x",
      "two semicolons": "ls ;; ls",
      "a pipe of both outputs": "ls |& cat",
      "a dollar": "ls $a",
      "a backquote": "ls `a`",
      "a backslash outside quotes": "ls a\\b",
      "a hash": "ls a#b",
      "a parenthesis": "(ls)",
      "a dollar in double quotes": 'echo "$a"',
      "a backslash in double quotes": 'echo "a\\b"',
      "a backquote in single quotes": "echo 'a`b`'",
      "a quote that never closes": "echo 'a",
      "a redirect with no target": "ls >",
      "a redirect with no target before a separator": "ls > | cat",
      "two redirects in a row": "ls > >f",
      "a delimiter line with tabs and no <<-": "cat <<'EOF'\nx\n\tEOF",
      "a word joined to a copied output": "ls 2>&1x",
      "a continuation not after a blank": "ls a\\\nb",
      "braces after @ with a comma": "git show @{a,b}",
    };
    for (const [rule, command] of Object.entries(outside)) {
      expect(isPlainCommand(command), rule).toBe(false);
    }
  });

  /** @scenario "A line is read where bash ends it" */
  it("fits the ordinary forms", () => {
    for (const command of [
      "ls -la src",
      "cat app/[id]/page.tsx",
      "cat é.txt",
      "git show HEAD@{1}",
      "git diff HEAD~1",
      "printf '%s\\n' x",
      "cat <<'EOF'\nx\nEOF",
      'cat <<-"EOF"\n\tx\n\tEOF',
      "ls 2>&1 | head -5",
      "ls > out.txt",
      "ls \\\n  -la",
      "a && b || c; d",
      'echo "hello world"',
    ]) {
      expect(isPlainCommand(command), command).toBe(true);
    }
  });
});
