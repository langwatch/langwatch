package idpsim

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// Sign in with Claude: Anthropic's login-only OpenID provider. Unlike the other
// social providers it has no userinfo endpoint, signs ES256, issues pairwise
// subjects, insists on PKCE S256 and client_secret_post, and names itself in
// `iss` on every redirect back (RFC 9207).

const (
	claudeIDTokenTTL    = 10 * time.Minute
	claudeAuthorizeKind = "social.claude.authorize"
	claudeTokenKind     = "social.claude.token"
)

func (s *Server) routeClaude(mux *http.ServeMux) {
	const claude = "/t/{tenant}/social/claude"
	mux.HandleFunc("GET "+claude+"/.well-known/openid-configuration", s.handleClaudeDiscovery)
	mux.HandleFunc("GET "+claude+"/oauth/authorize", s.handleClaudeAuthorize)
	mux.HandleFunc("POST "+claude+"/oauth/token", s.handleClaudeToken)
	mux.HandleFunc("GET "+claude+"/.well-known/jwks.json", s.handleClaudeJWKS)
}

func (s *Server) handleClaudeDiscovery(w http.ResponseWriter, r *http.Request) {
	t, ok := s.tenantFor(r)
	if !ok {
		http.NotFound(w, r)
		return
	}
	base := t.socialBase("claude")
	writeJSON(w, http.StatusOK, map[string]any{
		"issuer":                                base,
		"authorization_endpoint":                base + "/oauth/authorize",
		"token_endpoint":                        base + "/oauth/token",
		"jwks_uri":                              base + "/.well-known/jwks.json",
		"response_types_supported":              []string{"code"},
		"grant_types_supported":                 []string{"authorization_code"},
		"code_challenge_methods_supported":      []string{"S256"},
		"token_endpoint_auth_methods_supported": []string{"client_secret_post", "none"},
		"id_token_signing_alg_values_supported": []string{"ES256"},
		"scopes_supported":                      []string{"openid", "email", "profile"},
		"subject_types_supported":               []string{"pairwise"},
		"claims_supported": []string{
			"iss", "aud", "sub", "iat", "nbf", "exp", "jti", "auth_time", "amr", "nonce",
			"email", "email_verified", "name",
		},
		"authorization_response_iss_parameter_supported": true,
	})
}

// claudeKeyID names the tenant's ES256 key after its public point, so it is stable while the key is.
func (t *Tenant) claudeKeyID() string {
	point, err := t.claudeKey.PublicKey.Bytes()
	if err != nil {
		return fmt.Sprintf("t%d-claude", t.ID)
	}
	sum := sha256.Sum256(point)
	return fmt.Sprintf("t%d-claude-%s", t.ID, hex.EncodeToString(sum[:4]))
}

func (s *Server) handleClaudeJWKS(w http.ResponseWriter, r *http.Request) {
	t, ok := s.tenantFor(r)
	if !ok {
		http.NotFound(w, r)
		return
	}
	// Bytes is the uncompressed point: 0x04, then X and Y at 32 bytes each.
	point, err := t.claudeKey.PublicKey.Bytes()
	if err != nil || len(point) != 65 {
		http.Error(w, "encoding the Claude signing key failed", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"keys": []map[string]any{{
		"kty": "EC", "crv": "P-256", "use": "sig", "alg": "ES256", "kid": t.claudeKeyID(),
		"x": base64.RawURLEncoding.EncodeToString(point[1:33]),
		"y": base64.RawURLEncoding.EncodeToString(point[33:]),
	}}})
}

// claudeBack sends the browser back to the client, always naming the issuer (RFC 9207).
type claudeBack struct {
	req authorizeRequest
	iss string
}

func (b claudeBack) send(w http.ResponseWriter, r *http.Request, params url.Values) {
	dest, err := url.Parse(b.req.RedirectURI)
	if err != nil {
		http.Error(w, "redirect_uri is not a valid URL", http.StatusBadRequest)
		return
	}
	q := dest.Query()
	for k, v := range params {
		q[k] = v
	}
	q.Set("iss", b.iss)
	if b.req.State != "" {
		q.Set("state", b.req.State)
	}
	dest.RawQuery = q.Encode()
	http.Redirect(w, r, dest.String(), http.StatusFound)
}

// claudeError is one OAuth error on its way back to the client.
type claudeError struct{ Code, Description string }

func (b claudeBack) refuse(w http.ResponseWriter, r *http.Request, e claudeError) {
	b.send(w, r, url.Values{"error": {e.Code}, "error_description": {e.Description}})
}

// claudeAuthorizeProblem is what is wrong with a malformed request; a sound one has no Code.
func claudeAuthorizeProblem(req authorizeRequest) claudeError {
	switch {
	case req.ResponseType != "code":
		return claudeError{"unsupported_response_type", "response_type must be code"}
	case !slices.Contains(strings.Fields(req.Scope), "openid"):
		return claudeError{"invalid_scope", "scope must include openid"}
	case req.State == "":
		return claudeError{"invalid_request", "state is required"}
	case req.Challenge == "":
		return claudeError{"invalid_request", "code_challenge is required: Sign in with Claude insists on PKCE"}
	case req.ChallengeMethod != "S256":
		return claudeError{"invalid_request", "code_challenge_method must be S256"}
	}
	return claudeError{}
}

// handleClaudeAuthorize is the authorization endpoint: a missing client or
// redirect address is a page (nowhere safe to send it), a malformed request
// goes back as an error, and a sound one meets the picker or its login_hint.
func (s *Server) handleClaudeAuthorize(w http.ResponseWriter, r *http.Request) {
	t, ok := s.tenantFor(r)
	if !ok {
		http.NotFound(w, r)
		return
	}
	req := parseAuthorizeRequest(r.URL.Query())
	if req.RedirectURI == "" || req.ClientID == "" {
		s.record(t, Event{Kind: claudeAuthorizeKind, Outcome: OutcomeRefused, Client: req.ClientID, Detail: "refused a request with no client_id or redirect_uri"})
		http.Error(w, "client_id and redirect_uri are required", http.StatusBadRequest)
		return
	}
	if s.refuseUnregisteredRedirect(w, r, t, claudeAuthorizeKind) {
		return
	}
	back := claudeBack{req: req, iss: t.socialBase("claude")}
	refuse := func(code, description string) {
		s.record(t, Event{
			Kind: claudeAuthorizeKind, Outcome: OutcomeRefused, Client: req.ClientID, Subject: req.Hint,
			Detail: code + ": " + description,
		})
		back.refuse(w, r, claudeError{code, description})
	}
	if problem := claudeAuthorizeProblem(req); problem.Code != "" {
		refuse(problem.Code, problem.Description)
		return
	}
	if r.URL.Query().Get("cancel") == "1" {
		refuse("access_denied", "the person declined to sign in with Claude")
		return
	}
	if req.Hint == "" {
		s.serveConsolePage(w, r, http.StatusOK)
		return
	}
	user, found := t.FindUser(req.Hint)
	if !found || !user.Active {
		refuse("access_denied", "no active Claude account matches "+req.Hint)
		return
	}
	if reason := t.Claude().claudeRefusal(user); reason != "" {
		refuse("access_denied", reason)
		return
	}
	authCode := req.codeFor(user)
	authCode.Provider, authCode.AuthTime = "claude", s.now()
	code := t.MintCode(authCode, s.now())
	s.record(t, Event{
		Kind: claudeAuthorizeKind, Outcome: OutcomeOK, Client: req.ClientID, Subject: user.Email,
		Detail: "signed in as " + user.Email + ", sending a code and iss back to " + req.RedirectURI,
	})
	back.send(w, r, url.Values{"code": {code}})
}

// claudeTokenProblem refuses what Claude's token endpoint refuses before a code is redeemed.
func claudeTokenProblem(r *http.Request) (status int, code, description string) {
	if strings.HasPrefix(strings.ToLower(r.Header.Get("Authorization")), "basic ") {
		return http.StatusUnauthorized, "invalid_client",
			"client_secret_basic is not supported: send client_id and client_secret in the body (client_secret_post)"
	}
	switch {
	case r.PostForm.Get("client_id") == "":
		return http.StatusUnauthorized, "invalid_client", "client_id is required in the body"
	case r.PostForm.Get("redirect_uri") == "":
		return http.StatusBadRequest, "invalid_request", "redirect_uri is required"
	case r.PostForm.Get("code_verifier") == "":
		return http.StatusBadRequest, "invalid_request", "code_verifier is required"
	}
	return 0, "", ""
}

func (s *Server) handleClaudeToken(w http.ResponseWriter, r *http.Request) {
	t, ok := s.tenantFor(r)
	if !ok {
		http.NotFound(w, r)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := r.ParseForm(); err != nil {
		oauthError(w, "invalid_request", "unparseable form body")
		return
	}
	if status, code, description := claudeTokenProblem(r); code != "" {
		s.record(t, Event{Kind: claudeTokenKind, Outcome: OutcomeRefused, Client: r.PostForm.Get("client_id"), Detail: code + ": " + description})
		writeJSON(w, status, map[string]string{"error": code, "error_description": description})
		return
	}
	user, code, req, ok := s.exchange(w, r, t, claudeTokenKind)
	if !ok {
		return
	}
	if code.Provider != "claude" {
		s.refuseToken(w, t, claudeTokenKind, tokenRefusal{
			ClientID: req.ClientID, Code: "invalid_grant",
			Description: "the code was not issued by Sign in with Claude",
			Detail:      "a code from another sign-in was presented to Sign in with Claude",
		})
		return
	}
	claims := t.claudeIDClaims(user, code, s.now().Add(t.Skew()))
	idToken, err := t.signClaude(claims)
	if err != nil {
		http.Error(w, "signing the ID token failed", http.StatusInternalServerError)
		return
	}
	verified := "verified"
	if _, ok := claims["email_verified"]; !ok {
		verified = "unverified, so no email_verified claim"
	}
	s.record(t, Event{
		Kind: claudeTokenKind, Outcome: OutcomeOK, Client: req.ClientID, Subject: user.Email,
		Detail: "exchanged the code for an ES256 ID token (address " + verified + ")",
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token": t.MintAccessToken(user.ID, code.Scope, s.now()),
		"token_type":   "Bearer",
		"expires_in":   3600,
		"id_token":     idToken,
		"scope":        code.Scope,
	})
}

// claudeSubject is pairwise and opaque: one person reads as a different sub to each client id.
func (t *Tenant) claudeSubject(u *User, clientID string) string {
	sum := sha256.Sum256(fmt.Appendf(nil, "idpsim-social-claude/t%d/%s/%s", t.ID, u.ID, clientID))
	return base64.RawURLEncoding.EncodeToString(sum[:24])
}

// claudeIDClaims are the claims Claude's ID token carries for the client the
// code was issued to; email_verified is true or absent, never false.
func (t *Tenant) claudeIDClaims(u *User, code *authCode, now time.Time) jwt.MapClaims {
	claims := jwt.MapClaims{
		"iss": t.socialBase("claude"), "aud": code.ClientID, "sub": t.claudeSubject(u, code.ClientID),
		"iat": now.Unix(), "nbf": now.Unix(), "exp": now.Add(claudeIDTokenTTL).Unix(),
		"jti": randomToken(), "auth_time": code.AuthTime.Add(t.Skew()).Unix(), "amr": []string{"pwd"},
		"email": u.Email, "name": u.DisplayName(),
	}
	if code.Nonce != "" {
		claims["nonce"] = code.Nonce
	}
	if t.Claude().claudeVerified(u) {
		claims["email_verified"] = true
	}
	return claims
}

func (t *Tenant) signClaude(claims jwt.MapClaims) (string, error) {
	token := jwt.NewWithClaims(jwt.SigningMethodES256, claims)
	token.Header["kid"] = t.claudeKeyID()
	return token.SignedString(t.claudeKey)
}
