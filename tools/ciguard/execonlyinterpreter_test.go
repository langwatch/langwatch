package ciguard_test

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/langwatch/langwatch/tools/ciguard"
)

const sharedStages = "FROM distroless AS python-runtime\nFROM python-runtime AS service\nCOPY --from=go-build --chmod=0711 /out/service /usr/local/bin/service\n"

// @scenario "only the Lambda image ships the code-block interpreter execute-only"
func TestExecOnlyInterpreter(t *testing.T) {
	cases := []struct {
		name       string
		dockerfile string
		want       string
	}{
		{
			name:       "the lambda stage alone ships it execute-only",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nFROM service AS gateway\n",
		},
		{
			name:       "the shared service stage ships it execute-only",
			dockerfile: sharedStages + "COPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "a copy into a directory",
			dockerfile: sharedStages + "COPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "a copy over continued lines",
			dockerfile: sharedStages + "COPY --from=python-runtime --chmod=0711 \\\n    /usr/bin/python3.11 /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "a RUN chmod",
			dockerfile: sharedStages + "RUN chmod 711 /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "a symbolic RUN chmod",
			dockerfile: sharedStages + "RUN chmod go-r /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "the lambda stage copies it execute-only, then readable again",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nCOPY --from=python-runtime /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "the lambda stage leaves it unrunnable",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0000 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a stage built on an execute-only one inherits it",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nFROM lambda AS extra\n",
			want:       `stage "extra" ships the interpreter execute-only`,
		},
		{
			name:       "a readable RUN chmod is fine",
			dockerfile: sharedStages + "RUN chmod 755 /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
		},
		{
			name:       "a RUN chmod with a flag before the mode",
			dockerfile: sharedStages + "RUN chmod -R 0711 /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "a symbolic RUN chmod with a flag before the mode",
			dockerfile: sharedStages + "RUN chmod -v o-r /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "a RUN whose last chmod of the interpreter leaves it execute-only",
			dockerfile: sharedStages + "RUN chmod 755 /usr/bin/python3.11 && chmod 0711 /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "a RUN whose last chmod of the interpreter makes it readable again",
			dockerfile: sharedStages + "RUN chmod 0711 /usr/bin/python3.11; chmod 755 /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
		},
		{
			name:       "a later chmod of another file does not count",
			dockerfile: sharedStages + "RUN chmod 0711 /usr/bin/python3.11 && chmod 755 /usr/local/bin/service\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "the lambda stage named in capitals",
			dockerfile: sharedStages + "FROM service AS Lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nFROM service AS gateway\n",
		},
		{
			name:       "a stage built on the lambda stage named in capitals",
			dockerfile: sharedStages + "FROM service AS Lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nFROM LAMBDA AS extra\n",
			want:       `stage "extra" ships the interpreter execute-only`,
		},
		{
			name:       "a copy from the lambda stage keeps its mode",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nFROM service AS gateway\nCOPY --from=Lambda /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "gateway" ships the interpreter execute-only`,
		},
		{
			name:       "a copy from an image this file does not build",
			dockerfile: sharedStages + "COPY --from=python:3.11-slim /usr/local/bin/python3.11 /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a copy from the build context",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nCOPY bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod that runs only when another command fails",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN test -x /bin/true || chmod 0755 /usr/bin/python3.11\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod whose failure is ignored",
			dockerfile: sharedStages + "RUN chmod 0711 /usr/bin/python3.11 || true\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a JSON-form copy that makes it readable again",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nCOPY --from=python-runtime --chmod=0755 [\"/usr/bin/python3.11\", \"/usr/bin/python3.11\"]\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "an execute-only copy of the interpreter to another path",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /tmp/python-backup\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a RUN whose commands are joined by a semicolon without spaces",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod 0711 /usr/bin/python3.11;chmod 0755 /usr/bin/python3.11\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a symbolic chmod that sets others to execute only",
			dockerfile: sharedStages + "RUN chmod o=x /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "a symbolic chmod of the owner alone leaves others reading",
			dockerfile: sharedStages + "RUN chmod u=rwx,o+r /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
		},
		{
			name:       "a chmod mode this guard cannot read",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod $MODE /usr/bin/python3.11\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a copy of the lambda stage's bin directory",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nFROM service AS gateway\nCOPY --from=lambda /usr/bin/ /usr/bin/\n",
			want:       `stage "gateway" ships the interpreter execute-only`,
		},
		{
			name:       "a readable copy into the interpreter's directory without a trailing slash",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nCOPY --from=python-runtime --chmod=0755 /usr/bin/python3.11 /usr/bin\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "chmod as an argument of another command",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN echo chmod 0755 /usr/bin/python3.11\n",
		},
		{
			name:       "a chmod of a quoted path",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod 0755 \"/usr/bin/python3.11\"\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a chmod of a path quoted in the middle",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod 0755 /usr/bin/\"python3.11\"\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a chmod of a path with an escaped character",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod 0755 /usr/bin/python3\\.11\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a chmod in the background",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN sleep 0.1 && chmod 0755 /usr/bin/python3.11 & chmod 0711 /usr/bin/python3.11; wait\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a symbolic chmod with X",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod o-rX /usr/bin/python3.11\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "chmod +x after the execute-only copy keeps it execute-only",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod +x /usr/bin/python3.11\n",
		},
		{
			name:       "chmod u+x after the execute-only copy keeps it execute-only",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod u+x /usr/bin/python3.11\n",
		},
		{
			name:       "o=x then u+x leaves it execute-only",
			dockerfile: sharedStages + "RUN chmod o=x /usr/bin/python3.11 && chmod u+x /usr/bin/python3.11\nFROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       `stage "service" ships the interpreter execute-only`,
		},
		{
			name:       "an ADD that names the interpreter",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nADD --chmod=0755 python3.11 /usr/bin/python3.11\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "install over the interpreter",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN install -m 0755 /tmp/python3.11 /usr/bin/python3.11\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "an exec-form RUN that names the interpreter",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN [\"chmod\", \"0755\", \"/usr/bin/python3.11\"]\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod inside sh -c",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN sh -c \"chmod 0755 /usr/bin/python3.11\"\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod by glob",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod 0755 /usr/bin/python3*\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a recursive chmod of the interpreter's directory",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod -R 0755 /usr/bin\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a chmod with its output redirected",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod 0711 /usr/bin/python3.11 >/dev/null 2>&1\n",
		},
		{
			name:       "a || in a RUN that leaves the interpreter alone",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN ls /x || true\n",
		},
		{
			name:       "a || later in the RUN can hide a failed chmod",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod 0711 /usr/bin/python3.11 && false || true\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod that may be skipped when a later command decides the RUN",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN false && chmod 0711 /usr/bin/python3.11; true\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod whose failure a later command hides",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod 0711 /usr/bin/python3.11; true\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod in the RUN's last chain, after other commands",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0755 /usr/bin/python3.11 /usr/bin/python3.11\nRUN true; ls / && chmod 0711 /usr/bin/python3.11\n",
		},
		{
			name:       "a chmod inside an if",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN if true; then chmod 0755 /usr/bin/python3.11; fi\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod in a subshell",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN (chmod 0755 /usr/bin/python3.11)\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod that copies another file's mode",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod --reference=/tmp/readable /usr/bin/python3.11\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod behind a wrapper option that takes an operand",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN env -u PYTHONHOME chmod 0755 /usr/bin/python3.11\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod behind sudo -u",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN sudo -u root chmod 0755 /usr/bin/python3.11\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "a chmod followed by a trailing semicolon",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0755 /usr/bin/python3.11 /usr/bin/python3.11\nRUN chmod 0711 /usr/bin/python3.11;\n",
		},
		{
			name:       "a chmod of another file behind a wrapper option",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN env -u PYTHONHOME chmod 0755 /tmp/helper\n",
		},
		{
			name:       "a recursive chmod of the interpreter's directory behind a wrapper option",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN env -u PYTHONHOME chmod -R 0755 /usr/bin\n",
			want:       `stage "lambda" sets the interpreter's mode in a way this guard cannot resolve`,
		},
		{
			name:       "an echo that mentions a chmod",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN echo chmod 0755 /usr/bin/python3.11\n",
		},
		{
			name:       "a chmod behind sudo",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN sudo chmod 0755 /usr/bin/python3.11\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a chmod behind env",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN env LC_ALL=C chmod 0755 /usr/bin/python3.11\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "a chmod behind busybox",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0711 /usr/bin/python3.11 /usr/bin/python3.11\nRUN busybox chmod 0755 /usr/bin/python3.11\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
		{
			name:       "the lambda stage leaves it readable",
			dockerfile: sharedStages + "FROM service AS lambda\nCOPY --from=python-runtime --chmod=0755 /usr/bin/python3.11 /usr/bin/python3.11\n",
			want:       "the lambda stage does not ship the interpreter execute-only",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			problems, err := ciguard.ExecOnlyInterpreter(goRepo(t, tc.dockerfile))
			require.NoError(t, err)
			if tc.want == "" {
				assert.Empty(t, problems)
				return
			}
			require.Len(t, problems, 1)
			assert.Contains(t, problems[0], tc.want)
		})
	}
}

func TestExecOnlyInterpreterHoldsOnTheRepository(t *testing.T) {
	problems, err := ciguard.ExecOnlyInterpreter("../..")
	require.NoError(t, err)
	assert.Empty(t, problems)
}
