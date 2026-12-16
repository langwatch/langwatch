package postgresbrew

import "testing"

func TestParseHealthReadsTheOneRow(t *testing.T) {
	got := parseHealth("postgresql@17", "14|t|19\n")
	if got.formula != "postgresql@14" || !got.untuned || got.databases != 19 {
		t.Errorf("parseHealth = %+v, want postgresql@14, untuned, 19 databases", got)
	}
}

func TestParseHealthKeepsTheFallbackOnAnUnreadableRow(t *testing.T) {
	got := parseHealth("postgresql@17", "")
	if got.formula != "postgresql@17" || got.untuned || got.databases != 0 {
		t.Errorf("parseHealth = %+v, want the fallback formula, tuned, no databases", got)
	}
}

func TestRoleMissingReadsPsqlsMissingRoleError(t *testing.T) {
	missing := `psql: exit status 2: psql: error: connection to server at "127.0.0.1", port 5432 failed: FATAL:  role "root" does not exist`
	if !roleMissing(missing) {
		t.Error("roleMissing = false for a missing connecting role, want true")
	}
	if roleMissing(`psql: exit status 2: FATAL:  database "postgres" does not exist`) {
		t.Error("roleMissing = true for a missing database, want false")
	}
	if roleMissing(`psql: exit status 2: FATAL:  password authentication failed for user "root"`) {
		t.Error("roleMissing = true for a failed password, want false")
	}
}
