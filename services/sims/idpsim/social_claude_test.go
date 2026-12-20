package idpsim

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	claudeBase     = testBase + "/t/1/social/claude"
	claudeRedirect = "https://app.example/api/auth/callback/claude"
	claudeVerifier = "claude-verifier-0123456789-0123456789-0123456789"
)

func claudeChallenge() string {
	sum := sha256.Sum256([]byte(claudeVerifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// claudeAuthorizeQuery is a sound authorize request; edit drops or overrides fields.
func claudeAuthorizeQuery(hint string, edit func(url.Values)) url.Values {
	q := url.Values{
		"response_type": {"code"}, "client_id": {"claude-client"}, "redirect_uri": {claudeRedirect},
		"scope": {"openid email profile"}, "state": {"st-1"}, "nonce": {"n-1"},
		"code_challenge": {claudeChallenge()}, "code_challenge_method": {"S256"},
	}
	if hint != "" {
		q.Set("login_hint", hint)
	}
	if edit != nil {
		edit(q)
	}
	return q
}

func claudeAuthorize(t *testing.T, s *Server, q url.Values) url.Values {
	t.Helper()
	rec := do(s, httptest.NewRequest(http.MethodGet, claudeBase+"/oauth/authorize?"+q.Encode(), nil))
	require.Equal(t, http.StatusFound, rec.Code, rec.Body.String())
	back, err := url.Parse(rec.Header().Get("Location"))
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(back.String(), claudeRedirect), back.String())
	return back.Query()
}

func claudeCode(t *testing.T, s *Server, clientID string) string {
	t.Helper()
	back := claudeAuthorize(t, s, claudeAuthorizeQuery("admin@acme1.test", func(q url.Values) { q.Set("client_id", clientID) }))
	require.NotEmpty(t, back.Get("code"), back.Encode())
	return back.Get("code")
}

func claudeTokenForm(code, clientID string) url.Values {
	return url.Values{
		"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {claudeRedirect},
		"code_verifier": {claudeVerifier}, "client_id": {clientID}, "client_secret": {"any-secret"},
	}
}

func claudeToken(s *Server, form url.Values, basic bool) (int, map[string]any) {
	req := httptest.NewRequest(http.MethodPost, claudeBase+"/oauth/token", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if basic {
		req.SetBasicAuth(form.Get("client_id"), form.Get("client_secret"))
	}
	rec := do(s, req)
	var body map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	return rec.Code, body
}

// claudeKeyfunc reads the served JWKS into the EC P-256 key it names.
func claudeKeyfunc(t *testing.T, s *Server) jwt.Keyfunc {
	t.Helper()
	keys := getJSON(t, s, "/t/1/social/claude/.well-known/jwks.json")["keys"].([]any)
	require.Len(t, keys, 1)
	jwk := keys[0].(map[string]any)
	assert.Equal(t, "EC", jwk["kty"])
	assert.Equal(t, "P-256", jwk["crv"])
	assert.Equal(t, "ES256", jwk["alg"])
	x, err := base64.RawURLEncoding.DecodeString(jwk["x"].(string))
	require.NoError(t, err)
	y, err := base64.RawURLEncoding.DecodeString(jwk["y"].(string))
	require.NoError(t, err)
	pub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), append(append([]byte{4}, x...), y...))
	require.NoError(t, err)
	return func(token *jwt.Token) (any, error) {
		assert.Equal(t, jwk["kid"], token.Header["kid"])
		return pub, nil
	}
}

func claudeIDToken(t *testing.T, s *Server, clientID string) jwt.MapClaims {
	t.Helper()
	status, body := claudeToken(s, claudeTokenForm(claudeCode(t, s, clientID), clientID), false)
	require.Equal(t, http.StatusOK, status, body)
	parsed, err := jwt.Parse(body["id_token"].(string), claudeKeyfunc(t, s),
		jwt.WithValidMethods([]string{"ES256"}), jwt.WithIssuer(claudeBase), jwt.WithAudience(clientID))
	require.NoError(t, err)
	return parsed.Claims.(jwt.MapClaims)
}

func setClaude(t *testing.T, s *Server, body string) *httptest.ResponseRecorder {
	t.Helper()
	return do(s, httptest.NewRequest(http.MethodPost, testBase+"/control/t/1/social/claude", strings.NewReader(body)))
}

// @scenario "The simulator's Claude publishes a login-only discovery document"
func TestClaudeDiscoveryIsLoginOnlyOIDC(t *testing.T) {
	s := newTestServer(t, 1)
	doc := getJSON(t, s, "/t/1/social/claude/.well-known/openid-configuration")
	for field, want := range map[string]any{
		"issuer":                                         claudeBase,
		"authorization_endpoint":                         claudeBase + "/oauth/authorize",
		"token_endpoint":                                 claudeBase + "/oauth/token",
		"jwks_uri":                                       claudeBase + "/.well-known/jwks.json",
		"response_types_supported":                       []any{"code"},
		"grant_types_supported":                          []any{"authorization_code"},
		"code_challenge_methods_supported":               []any{"S256"},
		"token_endpoint_auth_methods_supported":          []any{"client_secret_post", "none"},
		"id_token_signing_alg_values_supported":          []any{"ES256"},
		"scopes_supported":                               []any{"openid", "email", "profile"},
		"subject_types_supported":                        []any{"pairwise"},
		"authorization_response_iss_parameter_supported": true,
	} {
		assert.Equal(t, want, doc[field], field)
	}
	assert.NotContains(t, doc, "userinfo_endpoint")
}

// @scenario "The simulator's Claude signs ID tokens with ES256 and Claude's claims"
func TestClaudeIDTokenIsES256WithClaudesClaims(t *testing.T) {
	s := newTestServer(t, 1)
	start := time.Now().Unix()
	status, body := claudeToken(s, claudeTokenForm(claudeCode(t, s, "claude-client"), "claude-client"), false)
	require.Equal(t, http.StatusOK, status, body)
	assert.Equal(t, "Bearer", body["token_type"])
	assert.NotEmpty(t, body["access_token"])
	assert.Equal(t, "openid email profile", body["scope"])
	assert.NotContains(t, body, "refresh_token")

	parsed, err := jwt.Parse(body["id_token"].(string), claudeKeyfunc(t, s),
		jwt.WithValidMethods([]string{"ES256"}), jwt.WithIssuer(claudeBase), jwt.WithAudience("claude-client"))
	require.NoError(t, err)
	claims := parsed.Claims.(jwt.MapClaims)
	assert.Equal(t, "admin@acme1.test", claims["email"])
	assert.Equal(t, "Ada Admin", claims["name"])
	assert.Equal(t, true, claims["email_verified"])
	assert.Equal(t, "n-1", claims["nonce"])
	assert.Equal(t, []any{"pwd"}, claims["amr"])
	assert.NotEmpty(t, claims["jti"])
	iat := int64(claims["iat"].(float64))
	assert.GreaterOrEqual(t, iat, start)
	assert.InDelta(t, float64(iat), claims["nbf"], 0)
	assert.InDelta(t, float64(iat+600), claims["exp"], 0)
	assert.InDelta(t, float64(iat), claims["auth_time"], 2)

	_, err = jwt.Parse(body["id_token"].(string), jwksKeyfunc(t, s, 1), jwt.WithValidMethods([]string{"RS256"}))
	assert.Error(t, err, "the tenant's RS256 keys do not verify a Claude token")
}

// @scenario "The simulator's Claude signs ID tokens with ES256 and Claude's claims"
func TestClaudeSubjectIsPairwisePerClient(t *testing.T) {
	s := newTestServer(t, 1)
	one, again, other := claudeIDToken(t, s, "client-a"), claudeIDToken(t, s, "client-a"), claudeIDToken(t, s, "client-b")
	assert.Equal(t, one["sub"], again["sub"], "stable for one client")
	assert.NotEqual(t, one["sub"], other["sub"], "different for another client")
	assert.NotContains(t, one["sub"], "admin")
	assert.NotContains(t, one["sub"], "t1-user")
}

// @scenario "The simulator's Claude signs ID tokens with ES256 and Claude's claims"
func TestClaudeAuthorizeRedirectsNameTheIssuer(t *testing.T) {
	s := newTestServer(t, 1)
	tests := []struct {
		name, wantError string
		hint            string
		edit            func(url.Values)
	}{
		{name: "success", hint: "admin@acme1.test"},
		{name: "declined at the picker", wantError: "access_denied", edit: func(q url.Values) { q.Set("cancel", "1") }},
		{name: "no openid scope", wantError: "invalid_scope", hint: "admin@acme1.test", edit: func(q url.Values) { q.Set("scope", "email") }},
		{name: "no PKCE", wantError: "invalid_request", hint: "admin@acme1.test", edit: func(q url.Values) { q.Del("code_challenge") }},
		{name: "plain PKCE", wantError: "invalid_request", hint: "admin@acme1.test", edit: func(q url.Values) { q.Set("code_challenge_method", "plain") }},
		{name: "wrong response type", wantError: "unsupported_response_type", hint: "admin@acme1.test", edit: func(q url.Values) { q.Set("response_type", "token") }},
		{name: "unknown person", wantError: "access_denied", hint: "nobody@acme1.test"},
		{name: "no state", wantError: "invalid_request", hint: "admin@acme1.test", edit: func(q url.Values) { q.Del("state") }},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			q := claudeAuthorizeQuery(tc.hint, tc.edit)
			back := claudeAuthorize(t, s, q)
			assert.Equal(t, claudeBase, back.Get("iss"))
			assert.Equal(t, q.Get("state"), back.Get("state"))
			assert.Equal(t, tc.wantError, back.Get("error"))
			if tc.wantError == "" {
				assert.NotEmpty(t, back.Get("code"))
				return
			}
			assert.Empty(t, back.Get("code"))
			assert.NotEmpty(t, back.Get("error_description"))
		})
	}
}

func TestClaudeAuthorizeWithoutClientOrRedirectIsAPage(t *testing.T) {
	s := newTestServer(t, 1)
	for _, drop := range []string{"client_id", "redirect_uri"} {
		q := claudeAuthorizeQuery("admin@acme1.test", func(q url.Values) { q.Del(drop) })
		rec := do(s, httptest.NewRequest(http.MethodGet, claudeBase+"/oauth/authorize?"+q.Encode(), nil))
		assert.Equal(t, http.StatusBadRequest, rec.Code, drop)
		assert.Empty(t, rec.Header().Get("Location"), drop)
	}
}

func TestClaudeAuthorizeToAnUnregisteredRedirectIsAPage(t *testing.T) {
	s := newTestServer(t, 1)
	app := registerApp(t, s, 1, `{"name":"LangWatch","redirectUris":["`+claudeRedirect+`"]}`)
	q := claudeAuthorizeQuery("admin@acme1.test", func(q url.Values) {
		q.Set("client_id", app["clientId"].(string))
		q.Set("redirect_uri", "https://elsewhere.example/cb")
	})
	rec := do(s, httptest.NewRequest(http.MethodGet, claudeBase+"/oauth/authorize?"+q.Encode(), nil))
	assert.Equal(t, http.StatusBadRequest, rec.Code)
	assert.Empty(t, rec.Header().Get("Location"), "never bounced to an address the client did not register")
	assert.Contains(t, rec.Body.String(), "idpsim console", "the refusal is the console's page")
}

// @scenario "The simulator's Claude refuses what Anthropic refuses"
func TestClaudeTokenRefusals(t *testing.T) {
	s := newTestServer(t, 1)
	tests := []struct {
		name       string
		edit       func(url.Values)
		basic      bool
		wantStatus int
		wantError  string
	}{
		{name: "wrong PKCE verifier", edit: func(f url.Values) { f.Set("code_verifier", "not-the-verifier-0123456789-0123456789") }, wantStatus: http.StatusBadRequest, wantError: "invalid_grant"},
		{name: "no PKCE verifier", edit: func(f url.Values) { f.Del("code_verifier") }, wantStatus: http.StatusBadRequest, wantError: "invalid_request"},
		{name: "client_secret_basic", basic: true, wantStatus: http.StatusUnauthorized, wantError: "invalid_client"},
		{name: "no client_id in the body", edit: func(f url.Values) { f.Del("client_id") }, wantStatus: http.StatusUnauthorized, wantError: "invalid_client"},
		{name: "no redirect_uri", edit: func(f url.Values) { f.Del("redirect_uri") }, wantStatus: http.StatusBadRequest, wantError: "invalid_request"},
		{name: "another redirect_uri", edit: func(f url.Values) { f.Set("redirect_uri", "https://elsewhere.example/cb") }, wantStatus: http.StatusBadRequest, wantError: "invalid_grant"},
		{name: "another client", edit: func(f url.Values) { f.Set("client_id", "someone-else") }, wantStatus: http.StatusBadRequest, wantError: "invalid_grant"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			form := claudeTokenForm(claudeCode(t, s, "claude-client"), "claude-client")
			if tc.edit != nil {
				tc.edit(form)
			}
			status, body := claudeToken(s, form, tc.basic)
			assert.Equal(t, tc.wantStatus, status, body)
			assert.Equal(t, tc.wantError, body["error"], body)
			assert.NotContains(t, body, "id_token")
		})
	}
}

// @scenario "The simulator's Claude refuses what Anthropic refuses"
func TestClaudeCodeIsSingleUseAndClaudeOnly(t *testing.T) {
	s := newTestServer(t, 1)
	form := claudeTokenForm(claudeCode(t, s, "claude-client"), "claude-client")
	status, _ := claudeToken(s, form, false)
	require.Equal(t, http.StatusOK, status)
	status, body := claudeToken(s, form, false)
	assert.Equal(t, http.StatusBadRequest, status)
	assert.Equal(t, "invalid_grant", body["error"])

	google := socialCode(t, s, "/t/1/social/google/o/oauth2/v2/auth")
	googleForm := claudeTokenForm(google, "idpsim-social")
	googleForm.Set("redirect_uri", "https://app.example/api/auth/callback/x")
	status, body = claudeToken(s, googleForm, false)
	assert.Equal(t, http.StatusBadRequest, status)
	assert.Equal(t, "invalid_grant", body["error"])
	assert.Equal(t, "the code was not issued by Sign in with Claude", body["error_description"])
}

// @scenario "The simulator's Claude refuses what Anthropic refuses"
func TestClaudeCodeIsRefusedAtOtherTokenEndpoints(t *testing.T) {
	for name, tokenPath := range map[string]string{
		"Google's token endpoint":     "/t/1/social/google/token",
		"the tenant's own OIDC token": "/t/1/oauth/token",
	} {
		t.Run(name, func(t *testing.T) {
			s := newTestServer(t, 1)
			form := claudeTokenForm(claudeCode(t, s, "claude-client"), "claude-client")
			req := httptest.NewRequest(http.MethodPost, testBase+tokenPath, strings.NewReader(form.Encode()))
			req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			rec := do(s, req)
			assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			var body map[string]any
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			assert.Equal(t, "invalid_grant", body["error"])
			assert.NotContains(t, body, "id_token")
			assert.NotContains(t, body, "access_token")
		})
	}
}

// @scenario "The simulator's Claude leaves email_verified out for an unverified address"
func TestClaudeUnverifiedAddressOmitsEmailVerified(t *testing.T) {
	s := newTestServer(t, 1)
	require.Equal(t, http.StatusOK, setClaude(t, s, `{"unverified":["ADMIN@acme1.test"]}`).Code)
	claims := claudeIDToken(t, s, "claude-client")
	_, present := claims["email_verified"]
	assert.False(t, present, "absent, never false")
	ev, ok := findEvent(activityOf(t, s, 1), claudeTokenKind)
	require.True(t, ok)
	assert.Contains(t, ev["detail"], "unverified")
}

// @scenario "The simulator's Claude answers access_denied where Anthropic would"
func TestClaudeRefusesWithAccessDenied(t *testing.T) {
	tests := []struct {
		name, settings, hint string
		wantRefused          bool
	}{
		{name: "testing, listed test user", settings: `{"testing":true,"testUsers":["member@acme1.test"]}`, hint: "member@acme1.test"},
		{name: "testing, not a test user", settings: `{"testing":true,"testUsers":["member@acme1.test"]}`, hint: "admin@acme1.test", wantRefused: true},
		{name: "Enterprise-managed", settings: `{"enterprise":["admin@acme1.test"]}`, hint: "admin@acme1.test", wantRefused: true},
		{name: "Enterprise-managed even as a test user", settings: `{"testing":true,"testUsers":["admin@acme1.test"],"enterprise":["admin@acme1.test"]}`, hint: "admin@acme1.test", wantRefused: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			s := newTestServer(t, 1)
			require.Equal(t, http.StatusOK, setClaude(t, s, tc.settings).Code)
			back := claudeAuthorize(t, s, claudeAuthorizeQuery(tc.hint, nil))
			assert.Equal(t, claudeBase, back.Get("iss"))
			assert.Equal(t, "st-1", back.Get("state"))
			if !tc.wantRefused {
				assert.NotEmpty(t, back.Get("code"))
				return
			}
			assert.Equal(t, "access_denied", back.Get("error"))
			assert.NotEmpty(t, back.Get("error_description"))
			assert.Empty(t, back.Get("code"))
			ev, ok := findEvent(activityOf(t, s, 1), claudeAuthorizeKind)
			require.True(t, ok)
			assert.Equal(t, OutcomeRefused, ev["outcome"])
		})
	}
}

// @scenario "The control API sets a tenant's Sign in with Claude cases"
func TestClaudeSettingsControl(t *testing.T) {
	s := newTestServer(t, 1)
	testers := []string{}
	for i := range claudeTestUsersCap + 1 {
		email := fmt.Sprintf("tester%d@acme1.test", i)
		body := strings.NewReader(`{"email":"` + email + `"}`)
		require.Equal(t, http.StatusCreated, do(s, httptest.NewRequest(http.MethodPost, testBase+"/control/t/1/users", body)).Code)
		testers = append(testers, email)
	}
	tooMany, err := json.Marshal(map[string]any{"testing": true, "testUsers": testers})
	require.NoError(t, err)
	assert.Equal(t, http.StatusBadRequest, setClaude(t, s, string(tooMany)).Code, "at most ten test users")
	justEnough, err := json.Marshal(map[string]any{"testUsers": testers[:claudeTestUsersCap]})
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, setClaude(t, s, string(justEnough)).Code, "ten test users is fine")
	assert.Equal(t, http.StatusBadRequest, setClaude(t, s, `{"unverified":["ghost@acme1.test"]}`).Code, "an unknown person is refused")

	require.Equal(t, http.StatusOK, setClaude(t, s, `{"testing":true,"testUsers":["t1-user-member","Tester1@acme1.test"]}`).Code)
	got := getJSON(t, s, "/control/t/1/social/claude")
	assert.Equal(t, true, got["testing"])
	assert.Equal(t, []any{"member@acme1.test", "tester1@acme1.test"}, got["testUsers"], "a user id resolves to the address")
	assert.Equal(t, []any{}, got["unverified"])

	require.Equal(t, http.StatusOK, setClaude(t, s, `{"unverified":["tester1@acme1.test"]}`).Code)
	require.Equal(t, http.StatusOK, setClaude(t, s, `{"enterprise":["tester0@acme1.test"]}`).Code)
	got = getJSON(t, s, "/control/t/1/social/claude")
	assert.Equal(t, true, got["testing"], "a field left out keeps its value")
	assert.Equal(t, []any{"member@acme1.test", "tester1@acme1.test"}, got["testUsers"], "a field left out keeps its value")
	assert.Equal(t, []any{"tester1@acme1.test"}, got["unverified"])
	assert.Equal(t, []any{"tester0@acme1.test"}, got["enterprise"])

	picker := getJSON(t, s, "/api/t/1/sign-in?"+claudeAuthorizeQuery("", nil).Encode()+"&social=claude")
	assert.Equal(t, "claude", picker["provider"])
	notes := map[string]any{}
	for _, u := range picker["users"].([]any) {
		user := u.(map[string]any)
		notes[user["email"].(string)] = user["note"]
		assert.True(t, strings.HasPrefix(user["href"].(string), "/t/1/social/claude/oauth/authorize?"))
	}
	assert.Equal(t, "test user", notes["member@acme1.test"])
	assert.Contains(t, notes["admin@acme1.test"], "not a test user")
	assert.Equal(t, "Enterprise-managed: refused", notes["tester0@acme1.test"])
	assert.Equal(t, "address unverified: no email_verified claim", notes["tester1@acme1.test"])

	_, ok := findEvent(activityOf(t, s, 1), "config.social.claude")
	assert.True(t, ok)
	s.tenants[0].Reset()
	assert.Equal(t, false, getJSON(t, s, "/control/t/1/social/claude")["testing"], "reset clears it")
}

// @scenario "The simulator's Claude keeps its signing key and settings across a restart"
func TestClaudeKeyAndSettingsSurviveARestart(t *testing.T) {
	dir := t.TempDir()
	first, err := newServer(Config{Addr: ":0", BaseURL: testBase, Tenants: 1, DataDir: dir}, testConsole)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, setClaude(t, first, `{"enterprise":["admin@acme1.test"]}`).Code)
	kid := getJSON(t, first, "/t/1/social/claude/.well-known/jwks.json")["keys"].([]any)[0].(map[string]any)["kid"]

	second, err := newServer(Config{Addr: ":0", BaseURL: testBase, Tenants: 1, DataDir: dir}, testConsole)
	require.NoError(t, err)
	assert.Equal(t, kid, getJSON(t, second, "/t/1/social/claude/.well-known/jwks.json")["keys"].([]any)[0].(map[string]any)["kid"])
	assert.Equal(t, []any{"admin@acme1.test"}, getJSON(t, second, "/control/t/1/social/claude")["enterprise"])
}
