package paymentsim

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

const (
	testSecret = "whsec_test"
	catalog    = "../../../enterprise/modules/billing/contract/src/stripe-catalog.json"
	seatPrice  = "price_1SzP11IMsTw08cudRhGETYNa" // GROWTH_SEAT_USD_MONTHLY, 3200 usd
	eventsMtr  = "mtr_test_61UBL0fe0hM4Csg7x41IMsTw08cudQaG"
	storageMtr = "mtr_test_61VjKmnOYgbfwXOun41IMsTw08cudHtw"
	// RETENTION_STORAGE_EUR_MONTHLY, 300 eur per GB-month
	storagePrice = "price_1UZwpSIMsTw08cud1AbkINGw"
	// GROWTH_PII_REDACTION_USD, 100 usd cents per dollar on the PII redaction meter
	piiRedactionPrice = "price_1Uat9tIMsTw08cudpWWrZG4a"
	// GROWTH_INSTANT_EVAL_USD, 100 usd cents per dollar on the Instant Evals meter
	instantEvalPrice = "price_1UHJZnIMsTw08cudkPOesmTR"
)

var epoch = time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)

// receiver verifies each delivery as stripe-node's constructEvent does and
// answers 400 on a bad signature, 200 otherwise.
type receiver struct {
	mu       sync.Mutex
	received []Event
	refused  int
}

func verify(header string, payload []byte, secret string, now time.Time) bool {
	var ts int64
	var sigs []string
	for _, part := range strings.Split(header, ",") {
		k, v, _ := strings.Cut(part, "=")
		switch k {
		case "t":
			ts, _ = strconv.ParseInt(v, 10, 64)
		case "v1":
			sigs = append(sigs, v)
		}
	}
	if ts == 0 || now.Unix()-ts > 300 {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(strconv.FormatInt(ts, 10) + "." + string(payload)))
	want := hex.EncodeToString(mac.Sum(nil))
	for _, s := range sigs {
		if hmac.Equal([]byte(s), []byte(want)) {
			return true
		}
	}
	return false
}

func (rc *receiver) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	payload, _ := io.ReadAll(r.Body)
	rc.mu.Lock()
	defer rc.mu.Unlock()
	if !verify(r.Header.Get("Stripe-Signature"), payload, testSecret, epoch) {
		rc.refused++
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	var evt Event
	_ = json.Unmarshal(payload, &evt)
	rc.received = append(rc.received, evt)
}

type rig struct {
	t   *testing.T
	s   *Server
	url string
	rc  *receiver
}

func newRig(t *testing.T) *rig {
	t.Helper()
	rc := &receiver{}
	hook := httptest.NewServer(rc)
	t.Cleanup(hook.Close)
	s, err := NewServer(Config{WebhookURL: hook.URL, WebhookSecret: testSecret, CatalogPath: catalog})
	if err != nil {
		t.Fatal(err)
	}
	s.real = func() time.Time { return epoch }
	srv := httptest.NewServer(s.Handler())
	t.Cleanup(srv.Close)
	return &rig{t: t, s: s, url: srv.URL, rc: rc}
}

// stripe calls the API as the SDK does: bearer key, form body or query.
func (g *rig) stripe(method, path, form string, header ...string) (int, map[string]any) {
	g.t.Helper()
	target, body := g.url+path, strings.NewReader(form)
	if method == http.MethodGet || method == http.MethodDelete {
		target, body = target+"?"+form, strings.NewReader("")
	}
	req, _ := http.NewRequestWithContext(g.t.Context(), method, target, body)
	req.Header.Set("Authorization", "Bearer sk_test_paymentsim")
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	for i := 0; i+1 < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	return g.do(req)
}

func (g *rig) control(method, path, body string) (int, map[string]any) {
	g.t.Helper()
	req, _ := http.NewRequestWithContext(g.t.Context(), method, g.url+path, strings.NewReader(body))
	return g.do(req)
}

func (g *rig) do(req *http.Request) (int, map[string]any) {
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		g.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func (g *rig) eventTypes() []string {
	events, _, _ := g.s.hook.snapshot()
	var out []string
	for i := range events {
		out = append(out, events[i].Event.Type)
	}
	return out
}

func (g *rig) eventIDs(typ string) []string {
	events, _, _ := g.s.hook.snapshot()
	var out []string
	for i := range events {
		if typ == "" || events[i].Event.Type == typ {
			out = append(out, events[i].Event.ID)
		}
	}
	return out
}

func (g *rig) deliver(ids []string, secret string) []any {
	body, _ := json.Marshal(map[string]any{"ids": ids, "signingSecret": secret})
	status, out := g.control(http.MethodPost, "/_sim/api/events/deliver", string(body))
	if status != http.StatusOK {
		g.t.Fatalf("deliver: %d %v", status, out)
	}
	return out["attempts"].([]any)
}

// subscribe checks out seats and returns the customer and subscription ids.
func (g *rig) subscribe(seats int) (string, string) {
	g.t.Helper()
	_, cus := g.stripe(http.MethodPost, "/v1/customers", "email=a%40b.c&name=Acme")
	form := url.Values{
		"mode": {"subscription"}, "customer": {cus["id"].(string)}, "success_url": {"http://app/ok?s={CHECKOUT_SESSION_ID}"},
		"line_items[0][price]": {seatPrice}, "line_items[0][quantity]": {strconv.Itoa(seats)},
		"line_items[1][price]": {"price_1T8nfzIMsTw08cudahMR8H7U"}, "client_reference_id": {"org_1"},
		"subscription_data[metadata][organizationId]": {"org_1"},
	}
	status, sess := g.stripe(http.MethodPost, "/v1/checkout/sessions", form.Encode())
	if status != http.StatusOK {
		g.t.Fatalf("checkout: %d %v", status, sess)
	}
	status, done := g.control(http.MethodPost, "/_sim/api/checkout/"+sess["id"].(string)+"/complete", "")
	if status != http.StatusOK {
		g.t.Fatalf("complete: %d %v", status, done)
	}
	return cus["id"].(string), done["subscription"].(string)
}

// @scenario "A call without an API key is refused as Stripe refuses it"
func TestRefusesCallWithoutKey(t *testing.T) {
	g := newRig(t)
	resp, err := http.Get(g.url + "/v1/prices")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status %d, want 401", resp.StatusCode)
	}
}

// A unit amount keeps a price off the BILLABLE_EVENTS fallback, so only catalogMetered meters it.
// @scenario "Each dollar usage price is metered on its own meter"
func TestCatalogMetersEachUsagePriceOnItsOwnMeter(t *testing.T) {
	raw := []byte(`{
		"mapping": {
			"GROWTH_INSTANT_EVAL_USD": {"test": "price_instant"},
			"GROWTH_PII_REDACTION_USD": {"test": "price_pii"},
			"GROWTH_INSTANT_EVAL_USD_ANNUAL": {"test": "price_instant_annual"},
			"GROWTH_PII_REDACTION_USD_ANNUAL": {"test": "price_pii_annual"}
		},
		"meters": {
			"INSTANT_EVAL_USD": {"test": "mtr_instant"},
			"PII_REDACTION_USD": {"test": "mtr_pii"}
		},
		"prices": {
			"price_instant": {"id": "price_instant", "unitAmount": 100, "currency": "usd", "recurring": {"interval": "month", "intervalCount": 1}},
			"price_pii": {"id": "price_pii", "unitAmount": 100, "currency": "usd", "recurring": {"interval": "month", "intervalCount": 1}},
			"price_instant_annual": {"id": "price_instant_annual", "unitAmount": 100, "currency": "usd", "recurring": {"interval": "year", "intervalCount": 1}},
			"price_pii_annual": {"id": "price_pii_annual", "unitAmount": 100, "currency": "usd", "recurring": {"interval": "year", "intervalCount": 1}}
		}
	}`)
	st := newState()
	if err := st.seedCatalog(raw, "test", epoch); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"price_instant": "mtr_instant", "price_pii": "mtr_pii",
		"price_instant_annual": "mtr_instant", "price_pii_annual": "mtr_pii",
	}
	for _, p := range st.prices {
		meter, ok := want[p.ID]
		if !ok {
			continue
		}
		if !isMetered(p) || p.Recurring.Meter == nil || *p.Recurring.Meter != meter {
			t.Errorf("%s: recurring %+v, want metered on %s", p.ID, p.Recurring, meter)
		}
		delete(want, p.ID)
	}
	if len(want) != 0 {
		t.Fatalf("prices not seeded: %v", want)
	}
}

// A euro usage price bills the dollar meter its dollar price bills: one meter, two currencies.
// @scenario "A euro usage price is metered on its dollar meter in the payment simulator"
func TestCatalogMetersEuroUsagePriceOnTheDollarMeter(t *testing.T) {
	raw := []byte(`{
		"mapping": {
			"GROWTH_INSTANT_EVAL_EUR": {"test": "price_instant_eur"},
			"GROWTH_PII_REDACTION_EUR": {"test": "price_pii_eur"},
			"GROWTH_INSTANT_EVAL_EUR_ANNUAL": {"test": "price_instant_eur_annual"},
			"GROWTH_PII_REDACTION_EUR_ANNUAL": {"test": "price_pii_eur_annual"}
		},
		"meters": {
			"INSTANT_EVAL_USD": {"test": "mtr_instant"},
			"PII_REDACTION_USD": {"test": "mtr_pii"}
		},
		"prices": {
			"price_instant_eur": {"id": "price_instant_eur", "unitAmount": 85, "currency": "eur", "recurring": {"interval": "month", "intervalCount": 1}},
			"price_pii_eur": {"id": "price_pii_eur", "unitAmount": 85, "currency": "eur", "recurring": {"interval": "month", "intervalCount": 1}},
			"price_instant_eur_annual": {"id": "price_instant_eur_annual", "unitAmount": 85, "currency": "eur", "recurring": {"interval": "year", "intervalCount": 1}},
			"price_pii_eur_annual": {"id": "price_pii_eur_annual", "unitAmount": 85, "currency": "eur", "recurring": {"interval": "year", "intervalCount": 1}}
		}
	}`)
	st := newState()
	if err := st.seedCatalog(raw, "test", epoch); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"price_instant_eur": "mtr_instant", "price_pii_eur": "mtr_pii",
		"price_instant_eur_annual": "mtr_instant", "price_pii_eur_annual": "mtr_pii",
	}
	for _, p := range st.prices {
		meter, ok := want[p.ID]
		if !ok {
			continue
		}
		if !isMetered(p) || p.Recurring.Meter == nil || *p.Recurring.Meter != meter {
			t.Errorf("%s: recurring %+v, want metered on %s", p.ID, p.Recurring, meter)
		}
		delete(want, p.ID)
	}
	if len(want) != 0 {
		t.Fatalf("prices not seeded: %v", want)
	}
}

// @scenario "The catalog seeds the product's own price ids"
func TestCatalogSeedsRealPriceIDs(t *testing.T) {
	g := newRig(t)
	_, page := g.stripe(http.MethodGet, "/v1/prices", "limit=100&expand[0]=data.product")
	found := map[string]map[string]any{}
	for _, p := range page["data"].([]any) {
		found[p.(map[string]any)["id"].(string)] = p.(map[string]any)
	}
	seat := found[seatPrice]
	if seat == nil || seat["unit_amount"].(float64) != 3200 || seat["currency"] != "usd" {
		t.Fatalf("seat price %v", seat)
	}
	if product, ok := seat["product"].(map[string]any); !ok || product["object"] != "product" {
		t.Fatalf("product not expanded: %v", seat["product"])
	}
	_, meters := g.stripe(http.MethodGet, "/v1/billing/meters", "limit=10")
	// Meters are seeded from a map, so listing order is not fixed.
	events := map[string]any{}
	for _, m := range meters["data"].([]any) {
		events[m.(map[string]any)["id"].(string)] = m.(map[string]any)["event_name"]
	}
	if events[eventsMtr] != "langwatch_billable_events" || events[storageMtr] != "langwatch_retention_storage_gb" {
		t.Fatalf("meters %v", events)
	}
	storage, _ := found[storagePrice]["recurring"].(map[string]any)
	if storage == nil || storage["usage_type"] != "metered" || storage["meter"] != storageMtr {
		t.Fatalf("storage price %v", found[storagePrice])
	}
}

// @scenario "An unknown id answers Stripe's resource_missing error"
func TestUnknownIDIsResourceMissing(t *testing.T) {
	g := newRig(t)
	status, out := g.stripe(http.MethodGet, "/v1/subscriptions/sub_nope", "")
	e := out["error"].(map[string]any)
	if status != http.StatusNotFound || e["code"] != "resource_missing" || e["type"] != "invalid_request_error" {
		t.Fatalf("%d %v", status, out)
	}
}

// @scenario "An idempotent retry replays the first answer"
// @scenario "Reusing an idempotency key with other parameters is refused"
func TestIdempotencyKeys(t *testing.T) {
	g := newRig(t)
	_, first := g.stripe(http.MethodPost, "/v1/customers", "name=A", "Idempotency-Key", "k1")
	_, again := g.stripe(http.MethodPost, "/v1/customers", "name=A", "Idempotency-Key", "k1")
	if first["id"] != again["id"] {
		t.Fatalf("replay made a new customer: %v vs %v", first["id"], again["id"])
	}
	status, out := g.stripe(http.MethodPost, "/v1/customers", "name=B", "Idempotency-Key", "k1")
	if status != http.StatusBadRequest || out["error"].(map[string]any)["type"] != "idempotency_error" {
		t.Fatalf("%d %v", status, out)
	}
}

// @scenario "A checkout session completes into an active subscription"
func TestCheckoutCompletes(t *testing.T) {
	g := newRig(t)
	_, subID := g.subscribe(3)
	status, sub := g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if status != http.StatusOK || sub["status"] != "active" || sub["metadata"].(map[string]any)["organizationId"] != "org_1" {
		t.Fatalf("%d %v", status, sub)
	}
	items := sub["items"].(map[string]any)["data"].([]any)
	if len(items) != 2 || items[0].(map[string]any)["quantity"].(float64) != 3 {
		t.Fatalf("items %v", items)
	}
	if _, has := items[1].(map[string]any)["quantity"]; has {
		t.Fatal("a metered item carries no quantity")
	}
	want := "checkout.session.completed,customer.subscription.created,invoice.finalized,invoice.paid,invoice.payment_succeeded"
	if got := strings.Join(g.eventTypes(), ","); got != want {
		t.Fatalf("events %s", got)
	}
	_, lines := g.stripe(http.MethodGet, "/v1/checkout/sessions/cs_test_sim000001/line_items", "")
	if len(lines["data"].([]any)) != 2 {
		t.Fatalf("line items %v", lines)
	}
}

// @scenario "Every event is delivered signed in Stripe's format"
func TestDeliveriesAreSigned(t *testing.T) {
	g := newRig(t)
	g.subscribe(1)
	for _, a := range g.deliver(g.eventIDs(""), "") {
		if a.(map[string]any)["status"].(float64) != 200 {
			t.Fatalf("attempt %v", a)
		}
	}
	if len(g.rc.received) != 5 || g.rc.received[0].APIVersion != apiVersion {
		t.Fatalf("received %d", len(g.rc.received))
	}
}

// @scenario "A delivery signed with the wrong secret is refused by Stripe's verification"
func TestWrongSecretIsRefused(t *testing.T) {
	g := newRig(t)
	g.subscribe(1)
	a := g.deliver(g.eventIDs("checkout.session.completed"), "whsec_wrong")[0].(map[string]any)
	if a["status"].(float64) != 400 || a["signed"] != "other" || g.rc.refused != 1 {
		t.Fatalf("attempt %v refused %d", a, g.rc.refused)
	}
}

// @scenario "A duplicate delivery carries the identical event"
func TestDuplicateDelivery(t *testing.T) {
	g := newRig(t)
	g.subscribe(1)
	id := g.eventIDs("checkout.session.completed")[0]
	g.deliver([]string{id, id}, "")
	if len(g.rc.received) != 2 || g.rc.received[0].ID != g.rc.received[1].ID || string(g.rc.received[0].Data.Object) != string(g.rc.received[1].Data.Object) {
		t.Fatalf("received %v", g.rc.received)
	}
}

// @scenario "Held events are delivered out of order on request"
func TestOutOfOrderDelivery(t *testing.T) {
	g := newRig(t)
	g.control(http.MethodPost, "/_sim/api/webhooks/hold", `{"held":true}`)
	g.subscribe(1)
	ids := g.eventIDs("")
	reversed := make([]string, len(ids))
	for i, id := range ids {
		reversed[len(ids)-1-i] = id
	}
	g.deliver(reversed, "")
	if g.rc.received[0].Type != "invoice.payment_succeeded" || g.rc.received[4].Type != "checkout.session.completed" {
		t.Fatalf("order %v", g.rc.received)
	}
	if _, pending, _ := g.s.hook.snapshot(); len(pending) != 0 {
		t.Fatalf("delivered events stay queued: %v", pending)
	}
}

// @scenario "Advancing the clock renews a subscription and bills its metered usage"
// @scenario "Meter events total exactly per customer"
func TestRenewalBillsUsage(t *testing.T) {
	g := newRig(t)
	g.control(http.MethodPost, "/_sim/api/prices", `{"id":"price_1T8nfzIMsTw08cudahMR8H7U","product":"prod_U09JyXm95Yad65","currency":"usd","interval":"month","usage_type":"metered","meter":"`+eventsMtr+`","tiers":[{"up_to":1000,"unit_amount":0},{"up_to":null,"unit_amount":2}]}`)
	cus, subID := g.subscribe(2)
	for i, v := range []string{"700", "800"} {
		status, out := g.stripe(http.MethodPost, "/v1/billing/meter_events", "event_name=langwatch_billable_events&payload[stripe_customer_id]="+cus+"&payload[value]="+v+"&identifier=u"+strconv.Itoa(i))
		if status != http.StatusOK {
			t.Fatalf("%d %v", status, out)
		}
	}
	_, usage := g.control(http.MethodGet, "/_sim/api/usage?customer="+cus, "")
	total := usage["totals"].([]any)[0].(map[string]any)
	if total["value"].(float64) != 1500 || total["events"].(float64) != 2 {
		t.Fatalf("usage %v", total)
	}
	g.control(http.MethodPost, "/_sim/api/clock/advance", `{"seconds":2764800}`)
	_, list := g.stripe(http.MethodGet, "/v1/invoices", "subscription="+subID+"&limit=1")
	inv := list["data"].([]any)[0].(map[string]any)
	// 2 seats x 3200 + (1500-1000) events x 2
	if inv["billing_reason"] != "subscription_cycle" || inv["total"].(float64) != 7400 || inv["status"] != "paid" {
		t.Fatalf("renewal invoice %v", inv)
	}
}

// The catalog's own Instant Evals price, not a hand-seeded one: proves the mapping and the meter together.
// @scenario "A renewal bills the dollars judged on the catalog's Instant Evals price"
func TestRenewalBillsInstantEvalUsage(t *testing.T) {
	g := newRig(t)
	_, cus := g.stripe(http.MethodPost, "/v1/customers", "name=Acme")
	customer := cus["id"].(string)
	form := url.Values{
		"mode": {"subscription"}, "customer": {customer}, "success_url": {"http://app/ok"},
		"line_items[0][price]": {seatPrice}, "line_items[0][quantity]": {"2"},
		"line_items[1][price]": {instantEvalPrice},
	}
	status, sess := g.stripe(http.MethodPost, "/v1/checkout/sessions", form.Encode())
	if status != http.StatusOK {
		t.Fatalf("checkout with the catalog's Instant Evals price: %d %v", status, sess)
	}
	_, done := g.control(http.MethodPost, "/_sim/api/checkout/"+sess["id"].(string)+"/complete", "")
	subID := done["subscription"].(string)

	status, out := g.stripe(http.MethodPost, "/v1/billing/meter_events", "event_name=langwatch_instant_eval_usd&payload[stripe_customer_id]="+customer+"&payload[value]=1.2345&identifier=ie1")
	if status != http.StatusOK {
		t.Fatalf("%d %v", status, out)
	}
	g.control(http.MethodPost, "/_sim/api/clock/advance", `{"seconds":2764800}`)
	_, invoices := g.stripe(http.MethodGet, "/v1/invoices", "subscription="+subID+"&limit=1")
	inv := invoices["data"].([]any)[0].(map[string]any)
	// 2 seats x 3200 + 1.2345 dollars x 100 cents, to the cent
	if inv["billing_reason"] != "subscription_cycle" || inv["total"].(float64) != 6523 {
		t.Fatalf("renewal invoice %v", inv)
	}
}

// The catalog's PII redaction price is metered on the PII redaction meter, so a renewal
// bills the dollars that meter summed, and a customer's subscriptions list shows the line.
func TestRenewalBillsPiiRedactionUsage(t *testing.T) {
	g := newRig(t)
	_, cus := g.stripe(http.MethodPost, "/v1/customers", "name=Acme")
	customer := cus["id"].(string)
	form := url.Values{
		"mode": {"subscription"}, "customer": {customer}, "success_url": {"http://app/ok"},
		"line_items[0][price]": {seatPrice}, "line_items[0][quantity]": {"2"},
		"line_items[1][price]": {piiRedactionPrice},
	}
	_, sess := g.stripe(http.MethodPost, "/v1/checkout/sessions", form.Encode())
	_, done := g.control(http.MethodPost, "/_sim/api/checkout/"+sess["id"].(string)+"/complete", "")
	subID := done["subscription"].(string)

	status, list := g.stripe(http.MethodGet, "/v1/subscriptions", "customer="+customer+"&status=all&limit=100")
	if status != http.StatusOK {
		t.Fatalf("list subscriptions: %d %v", status, list)
	}
	subs := list["data"].([]any)
	if len(subs) != 1 || subs[0].(map[string]any)["id"] != subID {
		t.Fatalf("subscriptions %v", subs)
	}
	var prices []string
	for _, it := range subs[0].(map[string]any)["items"].(map[string]any)["data"].([]any) {
		prices = append(prices, it.(map[string]any)["price"].(map[string]any)["id"].(string))
	}
	if !slices.Contains(prices, piiRedactionPrice) {
		t.Fatalf("subscription prices %v", prices)
	}
	_, other := g.stripe(http.MethodGet, "/v1/subscriptions", "customer=cus_nobody&status=all")
	if len(other["data"].([]any)) != 0 {
		t.Fatalf("another customer's subscriptions %v", other)
	}

	status, out := g.stripe(http.MethodPost, "/v1/billing/meter_events", "event_name=langwatch_pii_redaction_usd&payload[stripe_customer_id]="+customer+"&payload[value]=1.2345&identifier=pii1")
	if status != http.StatusOK {
		t.Fatalf("%d %v", status, out)
	}
	g.control(http.MethodPost, "/_sim/api/clock/advance", `{"seconds":2764800}`)
	_, invoices := g.stripe(http.MethodGet, "/v1/invoices", "subscription="+subID+"&limit=1")
	inv := invoices["data"].([]any)[0].(map[string]any)
	// 2 seats x 3200 + 1.2345 dollars x 100 cents, to the cent
	if inv["billing_reason"] != "subscription_cycle" || inv["total"].(float64) != 6523 {
		t.Fatalf("renewal invoice %v", inv)
	}
}

// @scenario "A forced payment failure fires invoice.payment_failed and marks the subscription past due"
// @scenario "A retried invoice pays and restores the subscription"
func TestPaymentFailureAndRetry(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(1)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	g.control(http.MethodPost, "/_sim/api/clock/advance", `{"seconds":2764800}`)
	if len(g.eventIDs("invoice.payment_failed")) != 1 {
		t.Fatalf("events %v", g.eventTypes())
	}
	_, sub := g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if sub["status"] != "past_due" {
		t.Fatalf("status %v", sub["status"])
	}
	status, inv := g.control(http.MethodPost, "/_sim/api/invoices/"+sub["latest_invoice"].(string)+"/retry", "")
	if status != http.StatusOK || inv["status"] != "paid" || inv["attempt_count"].(float64) != 2 {
		t.Fatalf("%d %v", status, inv)
	}
	_, sub = g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if sub["status"] != "active" {
		t.Fatalf("status %v", sub["status"])
	}
}

// @scenario "Cancel at period end ends the subscription when the clock passes it"
func TestCancelAtPeriodEnd(t *testing.T) {
	g := newRig(t)
	_, subID := g.subscribe(1)
	_, sub := g.stripe(http.MethodPost, "/v1/subscriptions/"+subID, "cancel_at_period_end=true")
	if sub["cancel_at_period_end"] != true || sub["status"] != "active" {
		t.Fatalf("%v", sub)
	}
	g.control(http.MethodPost, "/_sim/api/clock/advance", `{"seconds":2764800}`)
	_, sub = g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if sub["status"] != "canceled" || len(g.eventIDs("customer.subscription.deleted")) != 1 {
		t.Fatalf("%v %v", sub["status"], g.eventTypes())
	}
}

// @scenario "A meter event value may be a decimal, as in Stripe"
// @scenario "A meter event value that is not a number is refused"
func TestMeterDecimalValues(t *testing.T) {
	g := newRig(t)
	for i, v := range []string{"0.0001", "1.1233"} {
		status, out := g.stripe(http.MethodPost, "/v1/billing/meter_events", "event_name=langwatch_billable_events&payload[stripe_customer_id]=cus_d&payload[value]="+v+"&identifier=d"+strconv.Itoa(i))
		if status != http.StatusOK {
			t.Fatalf("value %s: %d %v", v, status, out)
		}
	}
	_, usage := g.control(http.MethodGet, "/_sim/api/usage?customer=cus_d", "")
	if v := usage["totals"].([]any)[0].(map[string]any)["value"].(float64); v != 1.1234 {
		t.Fatalf("usage total %v", v)
	}
	start := epoch.Unix() - 3600
	_, sums := g.stripe(http.MethodGet, "/v1/billing/meters/"+eventsMtr+"/event_summaries", "customer=cus_d&start_time="+strconv.FormatInt(start, 10)+"&end_time="+strconv.FormatInt(start+7200, 10))
	if v := sums["data"].([]any)[0].(map[string]any)["aggregated_value"].(float64); v != 1.1234 {
		t.Fatalf("aggregated %v", v)
	}
	status, out := g.stripe(http.MethodPost, "/v1/billing/meter_events", "event_name=langwatch_billable_events&payload[stripe_customer_id]=cus_d&payload[value]=0,0001&identifier=comma")
	if status != http.StatusBadRequest || !strings.Contains(out["error"].(map[string]any)["message"].(string), "must be a number") {
		t.Fatalf("comma value answered %d %v", status, out)
	}
}

// @scenario "Decimal usage on a per-unit price bills to the cent"
func TestDecimalUsageBillsToTheCent(t *testing.T) {
	g := newRig(t)
	g.control(http.MethodPost, "/_sim/api/prices", `{"id":"price_1T8nfzIMsTw08cudahMR8H7U","product":"prod_U09JyXm95Yad65","currency":"usd","interval":"month","usage_type":"metered","meter":"`+eventsMtr+`","unit_amount":100}`)
	cus, subID := g.subscribe(2)
	for i, v := range []string{"0.0001", "1.1233"} {
		if status, out := g.stripe(http.MethodPost, "/v1/billing/meter_events", "event_name=langwatch_billable_events&payload[stripe_customer_id]="+cus+"&payload[value]="+v+"&identifier=c"+strconv.Itoa(i)); status != http.StatusOK {
			t.Fatalf("%d %v", status, out)
		}
	}
	g.control(http.MethodPost, "/_sim/api/clock/advance", `{"seconds":2764800}`)
	_, list := g.stripe(http.MethodGet, "/v1/invoices", "subscription="+subID+"&limit=1")
	inv := list["data"].([]any)[0].(map[string]any)
	// 2 seats x 3200 + 1.1234 units x 100, to the cent
	if inv["billing_reason"] != "subscription_cycle" || inv["total"].(float64) != 6400+112 {
		t.Fatalf("renewal invoice %v", inv)
	}
	metered := 0
	for _, l := range inv["lines"].(map[string]any)["data"].([]any) {
		line := l.(map[string]any)
		if line["price"].(map[string]any)["id"] == "price_1T8nfzIMsTw08cudahMR8H7U" {
			metered++
			if line["amount"].(float64) != 112 {
				t.Fatalf("metered line %v", line)
			}
		}
	}
	if metered != 1 {
		t.Fatalf("want one metered line, got %d in %v", metered, inv["lines"])
	}
}

// @scenario "Half a cent of decimal usage rounds up"
func TestMeteredAmountRoundsHalfCentUp(t *testing.T) {
	cents := func(n int64) *Price { return &Price{BillingScheme: "per_unit", UnitAmount: &n} }
	for _, c := range []struct {
		unit int64
		used float64
		want int64
	}{
		{100, 0.005, 1}, {100, 1.005, 101}, {100, 1.125, 113}, {100, 0.285, 29}, {100, 2.675, 268},
		{100, 1.1234, 112}, {100, 0.0049, 0}, {3200, 2, 6400}, {1, 9007199254740991, 9007199254740991},
	} {
		if got := meteredAmount(cents(c.unit), c.used); got != c.want {
			t.Errorf("%d cents x %v units = %d, want %d", c.unit, c.used, got, c.want)
		}
	}
}

// @scenario "A repeated meter event identifier is refused"
// @scenario "Event summaries need minute-aligned windows"
func TestMeterRules(t *testing.T) {
	g := newRig(t)
	form := "event_name=langwatch_billable_events&payload[stripe_customer_id]=cus_x&payload[value]=5&identifier=same"
	g.stripe(http.MethodPost, "/v1/billing/meter_events", form)
	status, out := g.stripe(http.MethodPost, "/v1/billing/meter_events", form)
	refusal := out["error"].(map[string]any)
	if _, coded := refusal["code"]; status != http.StatusBadRequest || coded || refusal["message"] != "An event already exists with identifier same." {
		t.Fatalf("%d %v", status, out)
	}
	start := epoch.Unix() - 3600
	status, _ = g.stripe(http.MethodGet, "/v1/billing/meters/"+eventsMtr+"/event_summaries", "customer=cus_x&start_time="+strconv.FormatInt(start+1, 10)+"&end_time="+strconv.FormatInt(start+7200, 10))
	if status != http.StatusBadRequest {
		t.Fatalf("unaligned window answered %d", status)
	}
	_, sums := g.stripe(http.MethodGet, "/v1/billing/meters/"+eventsMtr+"/event_summaries", "customer=cus_x&start_time="+strconv.FormatInt(start, 10)+"&end_time="+strconv.FormatInt(start+7200, 10))
	if v := sums["data"].([]any)[0].(map[string]any)["aggregated_value"].(float64); v != 5 {
		t.Fatalf("aggregated %v", v)
	}
}

// @scenario "Tiered prices bill graduated and volume tiers"
func TestTieredAmounts(t *testing.T) {
	up := func(n int64) *int64 { return &n }
	tiers := []Tier{{UpTo: up(10), UnitAmount: up(100)}, {UpTo: nil, UnitAmount: up(50), FlatAmount: up(7)}}
	graduated := &Price{BillingScheme: "tiered", TiersMode: ptr("graduated"), tiers: tiers}
	volume := &Price{BillingScheme: "tiered", TiersMode: ptr("volume"), tiers: tiers}
	if got := amountFor(graduated, 15); got != 10*100+5*50+7 {
		t.Fatalf("graduated %d", got)
	}
	if got := amountFor(volume, 15); got != 15*50+7 {
		t.Fatalf("volume %d", got)
	}
	if got := amountFor(volume, 4); got != 400 {
		t.Fatalf("volume low %d", got)
	}
}

func TestFormDecodesBrackets(t *testing.T) {
	p := params{}
	p.put(splitKey("items[1][price]"), "b")
	p.put(splitKey("items[0][price]"), "a")
	p.put(splitKey("expand[]"), "x")
	p.put(splitKey("expand[]"), "y")
	if items := p.objects("items"); len(items) != 2 || items[0].str("price") != "a" {
		t.Fatalf("items %v", items)
	}
	if e := p.strings("expand"); strings.Join(e, ",") != "x,y" {
		t.Fatalf("expand %v", e)
	}
}

// @scenario "The control API lists what paymentsim holds"
func TestControlAPIListsWhatItHolds(t *testing.T) {
	g := newRig(t)
	cusID, subID := g.subscribe(2)
	for _, c := range []struct{ path, key, id string }{
		{"/_sim/api/customers", "customers", cusID},
		{"/_sim/api/subscriptions", "subscriptions", subID},
		{"/_sim/api/checkout", "sessions", "cs_test_sim000001"},
	} {
		status, out := g.control(http.MethodGet, c.path, "")
		items, _ := out[c.key].([]any)
		if status != http.StatusOK || len(items) != 1 || items[0].(map[string]any)["id"] != c.id {
			t.Fatalf("%s: %d %v", c.path, status, out)
		}
	}
	if _, out := g.control(http.MethodGet, "/_sim/api/invoices", ""); len(out["invoices"].([]any)) != 1 {
		t.Fatalf("invoices %v", out)
	}
	if status, _ := g.control(http.MethodGet, "/_sim/api/nope", ""); status != http.StatusNotFound {
		t.Fatalf("an unknown control path answered %d", status)
	}
	if status, _ := g.stripe(http.MethodGet, "/v1/customers/"+cusID, ""); status != http.StatusOK {
		t.Fatalf("the Stripe API answered %d", status)
	}
}

// @scenario "The console is served at the root"
func TestConsoleIsServedAtTheRoot(t *testing.T) {
	get := func(bundle fstest.MapFS, path string) (int, string) {
		s, err := newServer(Config{}, bundle)
		if err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil))
		return rec.Code, rec.Body.String()
	}
	built := fstest.MapFS{"index.html": {Data: []byte("<div id=\"root\"></div>")}, "assets/app.js": {Data: []byte("x")}}
	if code, body := get(built, "/"); code != http.StatusOK || !strings.Contains(body, `id="root"`) {
		t.Fatalf("root: %d %s", code, body)
	}
	if code, _ := get(built, "/assets/app.js"); code != http.StatusOK {
		t.Fatalf("asset: %d", code)
	}
	if code, body := get(fstest.MapFS{}, "/"); code == http.StatusOK || !strings.Contains(body, "@langwatch/sims") {
		t.Fatalf("not built: %d %s", code, body)
	}
	if code, _ := get(built, "/checkout"); code != http.StatusNotFound {
		t.Fatalf("a path the console does not own answered %d", code)
	}
}

func TestIDsDoNotRepeatAcrossRestarts(t *testing.T) {
	create := func(base int) string {
		s, err := NewServer(Config{CatalogPath: catalog, IDBase: base})
		if err != nil {
			t.Fatal(err)
		}
		srv := httptest.NewServer(s.Handler())
		t.Cleanup(srv.Close)
		req, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, srv.URL+"/v1/customers", strings.NewReader("email=a@b.test"))
		req.Header.Set("Authorization", "Bearer sk_test_paymentsim")
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(res.Body).Decode(&out)
		return out["id"].(string)
	}
	first, restarted := create(1000), create(2000)
	if first == restarted {
		t.Fatalf("a restarted sim reused %s", first)
	}
	if got := create(0); got != "cus_sim000001" {
		t.Fatalf("a zero base keeps ids deterministic, got %s", got)
	}
}

func TestLoadConfigStartsIDsPastEarlierRuns(t *testing.T) {
	t.Setenv("PAYMENTSIM_ID_BASE", "")
	if LoadConfig().IDBase <= 0 {
		t.Fatal("the default id base is the start time")
	}
	t.Setenv("PAYMENTSIM_ID_BASE", "7")
	if got := LoadConfig().IDBase; got != 7 {
		t.Fatalf("id base %d", got)
	}
}

// @scenario "A payment-link checkout carries the link and the buyer's details"
func TestPaymentLinkCheckoutCarriesBuyer(t *testing.T) {
	g := newRig(t)
	form := url.Values{
		"mode": {"subscription"}, "success_url": {"http://app/ok"}, "payment_link": {"plink_sim_license"},
		"customer_email": {"buyer@acme.test"}, "line_items[0][price]": {seatPrice}, "line_items[0][quantity]": {"4"},
	}
	status, sess := g.stripe(http.MethodPost, "/v1/checkout/sessions", form.Encode())
	if status != http.StatusOK || sess["payment_link"] != "plink_sim_license" || sess["customer_details"] != nil {
		t.Fatalf("create: %d %v", status, sess)
	}
	status, done := g.control(http.MethodPost, "/_sim/api/checkout/"+sess["id"].(string)+"/complete", `{"name":"Acme Ltd"}`)
	if status != http.StatusOK {
		t.Fatalf("complete: %d %v", status, done)
	}
	g.deliver(g.eventIDs("checkout.session.completed"), "")
	ev := g.rc.received[0]
	var obj map[string]any
	if err := json.Unmarshal(ev.Data.Object, &obj); err != nil {
		t.Fatal(err)
	}
	details, _ := obj["customer_details"].(map[string]any)
	if ev.Type != "checkout.session.completed" || obj["payment_link"] != "plink_sim_license" ||
		details["email"] != "buyer@acme.test" || details["name"] != "Acme Ltd" {
		t.Fatalf("event %s %v", ev.Type, obj)
	}
}

// seatChange asks for qty seats with always_invoice and expand[]=latest_invoice,
// plus payment_behavior when one is given.
func (g *rig) seatChange(subID string, qty int, behavior string) (int, map[string]any) {
	g.t.Helper()
	_, sub := g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	var seat string
	for _, it := range sub["items"].(map[string]any)["data"].([]any) {
		if item := it.(map[string]any); item["price"].(map[string]any)["id"] == seatPrice {
			seat = item["id"].(string)
		}
	}
	form := url.Values{
		"items[0][id]": {seat}, "items[0][quantity]": {strconv.Itoa(qty)},
		"proration_behavior": {"always_invoice"}, "expand[0]": {"latest_invoice"},
	}
	if behavior != "" {
		form.Set("payment_behavior", behavior)
	}
	return g.stripe(http.MethodPost, "/v1/subscriptions/"+subID, form.Encode())
}

func seatQuantity(t *testing.T, items []any) float64 {
	t.Helper()
	for _, it := range items {
		if item := it.(map[string]any); item["price"].(map[string]any)["id"] == seatPrice {
			return item["quantity"].(float64)
		}
	}
	t.Fatalf("no seat item in %v", items)
	return 0
}

func subItems(sub map[string]any) []any {
	return sub["items"].(map[string]any)["data"].([]any)
}

// typesSince is the event types fired after the first n.
func (g *rig) typesSince(n int) []string {
	return g.eventTypes()[n:]
}

// @scenario "A pending_if_incomplete seat change that pays applies at once"
func TestPendingIfIncompletePaidAppliesAtOnce(t *testing.T) {
	g := newRig(t)
	_, subID := g.subscribe(2)
	status, sub := g.seatChange(subID, 3, "pending_if_incomplete")
	if status != http.StatusOK || seatQuantity(t, subItems(sub)) != 3 || sub["pending_update"] != nil {
		t.Fatalf("%d %v", status, sub)
	}
	inv, ok := sub["latest_invoice"].(map[string]any)
	if !ok || inv["status"] != "paid" || inv["billing_reason"] != "subscription_update" ||
		inv["hosted_invoice_url"] != g.s.cfg.PublicURL+"/invoice/"+inv["id"].(string) {
		t.Fatalf("latest_invoice %v", sub["latest_invoice"])
	}
	_, plain := g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if plain["latest_invoice"] != inv["id"] {
		t.Fatalf("unexpanded latest_invoice %v, want the id %v", plain["latest_invoice"], inv["id"])
	}
}

// @scenario "The default payment_behavior applies a declined seat change as before"
func TestDefaultPaymentBehaviorAppliesDeclinedChange(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(2)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	_, sub := g.seatChange(subID, 3, "")
	if seatQuantity(t, subItems(sub)) != 3 || sub["pending_update"] != nil || sub["status"] != "past_due" {
		t.Fatalf("%v", sub)
	}
}

// @scenario "A declined pending_if_incomplete change keeps the items and holds a pending update"
// @scenario "Paying the held invoice applies the pending update once"
func TestPendingUpdateDeclinedThenPaidOnce(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(2)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	seen := len(g.eventTypes())
	status, sub := g.seatChange(subID, 3, "pending_if_incomplete")
	if status != http.StatusOK || seatQuantity(t, subItems(sub)) != 2 || sub["status"] != "active" {
		t.Fatalf("%d %v", status, sub)
	}
	pending, _ := sub["pending_update"].(map[string]any)
	if pending == nil || pending["expires_at"].(float64) != float64(epoch.Add(23*time.Hour).Unix()) ||
		seatQuantity(t, pending["subscription_items"].([]any)) != 3 {
		t.Fatalf("pending_update %v", sub["pending_update"])
	}
	inv := sub["latest_invoice"].(map[string]any)
	invoiceID := inv["id"].(string)
	if inv["status"] != "open" || inv["attempted"] != true || inv["hosted_invoice_url"] != g.s.cfg.PublicURL+"/invoice/"+invoiceID {
		t.Fatalf("latest_invoice %v", inv)
	}
	want := []string{"invoice.finalized", "invoice.payment_failed", "customer.subscription.updated"}
	if got := g.typesSince(seen); !slices.Equal(got, want) {
		t.Fatalf("events %v, want %v", got, want)
	}

	seen = len(g.eventTypes())
	status, paid := g.stripe(http.MethodPost, "/v1/invoices/"+invoiceID+"/pay", "")
	if status != http.StatusOK || paid["status"] != "paid" {
		t.Fatalf("pay: %d %v", status, paid)
	}
	want = []string{"customer.subscription.updated", "invoice.paid", "invoice.payment_succeeded"}
	if got := g.typesSince(seen); !slices.Equal(got, want) {
		t.Fatalf("events %v, want %v", got, want)
	}
	_, sub = g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if seatQuantity(t, subItems(sub)) != 3 || sub["pending_update"] != nil {
		t.Fatalf("after pay %v", sub)
	}

	seen = len(g.eventTypes())
	status, again := g.stripe(http.MethodPost, "/v1/invoices/"+invoiceID+"/pay", "")
	if status != http.StatusBadRequest || again["error"].(map[string]any)["code"] != "invoice_already_paid" || len(g.typesSince(seen)) != 0 {
		t.Fatalf("second pay: %d %v %v", status, again, g.typesSince(seen))
	}
}

// @scenario "A charge needing customer action fires invoice.payment_action_required"
// @scenario "The hosted invoice page pays an open invoice"
func TestRequiresActionPaidOnHostedPage(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(2)
	if status, out := g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`","kind":"bogus"}`); status != http.StatusBadRequest {
		t.Fatalf("unknown kind: %d %v", status, out)
	}
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`","kind":"requires_action"}`)
	seen := len(g.eventTypes())
	_, sub := g.seatChange(subID, 3, "pending_if_incomplete")
	want := []string{"invoice.finalized", "invoice.payment_failed", "invoice.payment_action_required", "customer.subscription.updated"}
	if got := g.typesSince(seen); !slices.Equal(got, want) || sub["pending_update"] == nil {
		t.Fatalf("events %v, want %v; %v", got, want, sub)
	}
	hosted := sub["latest_invoice"].(map[string]any)["hosted_invoice_url"].(string)
	page := g.page(http.MethodGet, strings.Replace(hosted, g.s.cfg.PublicURL, g.url, 1))
	if !strings.Contains(page, "Pay") || !strings.Contains(page, "32.00 USD") {
		t.Fatalf("hosted page %s", page)
	}
	page = g.page(http.MethodPost, strings.Replace(hosted, g.s.cfg.PublicURL, g.url, 1))
	if !strings.Contains(page, "Paid") {
		t.Fatalf("after paying %s", page)
	}
	_, sub = g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if seatQuantity(t, subItems(sub)) != 3 || sub["pending_update"] != nil {
		t.Fatalf("after hosted pay %v", sub)
	}
}

// @scenario "A control retry of the held invoice applies the pending update"
func TestRetryAppliesPendingUpdate(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(2)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	_, sub := g.seatChange(subID, 4, "pending_if_incomplete")
	status, inv := g.control(http.MethodPost, "/_sim/api/invoices/"+sub["latest_invoice"].(map[string]any)["id"].(string)+"/retry", "")
	if status != http.StatusOK || inv["status"] != "paid" {
		t.Fatalf("retry: %d %v", status, inv)
	}
	_, sub = g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if seatQuantity(t, subItems(sub)) != 4 || sub["pending_update"] != nil {
		t.Fatalf("after retry %v", sub)
	}
}

// @scenario "An expired pending update is discarded and its invoice voided"
func TestPendingUpdateExpires(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(2)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	_, sub := g.seatChange(subID, 3, "pending_if_incomplete")
	invoiceID := sub["latest_invoice"].(map[string]any)["id"].(string)
	seen := len(g.eventTypes())
	g.control(http.MethodPost, "/_sim/api/clock/advance", `{"seconds":86400}`)
	want := []string{"customer.subscription.updated", "invoice.voided"}
	if got := g.typesSince(seen); !slices.Equal(got, want) {
		t.Fatalf("events %v, want %v", got, want)
	}
	_, sub = g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if seatQuantity(t, subItems(sub)) != 2 || sub["pending_update"] != nil {
		t.Fatalf("after expiry %v", sub)
	}
	_, inv := g.stripe(http.MethodGet, "/v1/invoices/"+invoiceID, "")
	if inv["status"] != "void" {
		t.Fatalf("invoice %v", inv)
	}
	if status, out := g.stripe(http.MethodPost, "/v1/invoices/"+invoiceID+"/pay", ""); status != http.StatusBadRequest {
		t.Fatalf("paying a void invoice: %d %v", status, out)
	}
}

func TestPendingUpdateExpiredBeforeAdvanceIsNotPaid(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(2)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	_, sub := g.seatChange(subID, 3, "pending_if_incomplete")
	invoiceID := sub["latest_invoice"].(map[string]any)["id"].(string)
	g.s.mu.Lock()
	g.s.real = func() time.Time { return epoch.Add(24 * time.Hour) }
	g.s.mu.Unlock()
	if status, out := g.stripe(http.MethodPost, "/v1/invoices/"+invoiceID+"/pay", ""); status != http.StatusBadRequest {
		t.Fatalf("paying an expired held invoice: %d %v", status, out)
	}
	_, sub = g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if seatQuantity(t, subItems(sub)) != 2 || sub["pending_update"] != nil {
		t.Fatalf("after expiry %v", sub)
	}
}

func TestPendingUpdateExpiresAtPeriodEndWhenSooner(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(2)
	g.s.mu.Lock()
	end := g.s.st.subscriptions[subID].CurrentPeriodEnd
	g.s.real = func() time.Time { return time.Unix(end, 0).Add(-time.Hour) }
	g.s.mu.Unlock()
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	_, sub := g.seatChange(subID, 3, "pending_if_incomplete")
	pending, _ := sub["pending_update"].(map[string]any)
	if pending == nil || pending["expires_at"].(float64) != float64(end) {
		t.Fatalf("pending_update %v, want expires_at %d", sub["pending_update"], end)
	}
}

func TestNewItemChangeSupersedesHeldUpdate(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(2)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`","times":1}`)
	_, sub := g.seatChange(subID, 3, "pending_if_incomplete")
	heldID := sub["latest_invoice"].(map[string]any)["id"].(string)
	_, sub = g.seatChange(subID, 4, "pending_if_incomplete")
	if seatQuantity(t, subItems(sub)) != 4 || sub["pending_update"] != nil {
		t.Fatalf("after second change %v", sub)
	}
	_, inv := g.stripe(http.MethodGet, "/v1/invoices/"+heldID, "")
	if inv["status"] != "void" {
		t.Fatalf("superseded invoice %v", inv)
	}
	if status, out := g.stripe(http.MethodPost, "/v1/invoices/"+heldID+"/pay", ""); status != http.StatusBadRequest {
		t.Fatalf("paying a superseded invoice: %d %v", status, out)
	}
	_, sub = g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if seatQuantity(t, subItems(sub)) != 4 {
		t.Fatalf("seats %v", sub)
	}
}

// @scenario "Voiding the held invoice discards its pending update"
func TestVoidingHeldInvoiceDiscardsPendingUpdate(t *testing.T) {
	g := newRig(t)
	cus, subID := g.subscribe(2)
	g.control(http.MethodPost, "/_sim/api/payment-failures", `{"customer":"`+cus+`"}`)
	_, sub := g.seatChange(subID, 3, "pending_if_incomplete")
	invoiceID := sub["latest_invoice"].(map[string]any)["id"].(string)
	if status, out := g.stripe(http.MethodPost, "/v1/invoices/"+invoiceID+"/void", ""); status != http.StatusOK {
		t.Fatalf("voiding: %d %v", status, out)
	}
	_, sub = g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "")
	if seatQuantity(t, subItems(sub)) != 2 || sub["pending_update"] != nil {
		t.Fatalf("after void %v", sub)
	}
	_, inv := g.stripe(http.MethodGet, "/v1/invoices/"+invoiceID, "")
	if inv["status"] != "void" {
		t.Fatalf("invoice %v", inv)
	}
	if status, out := g.stripe(http.MethodPost, "/v1/invoices/"+invoiceID+"/pay", ""); status != http.StatusBadRequest {
		t.Fatalf("paying a void invoice: %d %v", status, out)
	}
}

// page fetches a hosted page as a browser does, following its redirect.
func (g *rig) page(method, target string) string {
	g.t.Helper()
	req, _ := http.NewRequestWithContext(g.t.Context(), method, target, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		g.t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return string(body)
}

// @scenario "An open checkout session is listed and expired as Stripe does"
func TestCheckoutSessionListAndExpire(t *testing.T) {
	g := newRig(t)
	_, cus := g.stripe(http.MethodPost, "/v1/customers", "email=a%40b.c&name=Acme")
	cusID := cus["id"].(string)
	open := func(ref string) string {
		form := url.Values{
			"mode": {"subscription"}, "customer": {cusID}, "success_url": {"http://app/ok"},
			"line_items[0][price]": {seatPrice}, "line_items[0][quantity]": {"1"}, "client_reference_id": {ref},
		}
		status, sess := g.stripe(http.MethodPost, "/v1/checkout/sessions", form.Encode())
		if status != http.StatusOK {
			t.Fatalf("checkout: %d %v", status, sess)
		}
		return sess["id"].(string)
	}
	first, second := open("subscription_setup_a"), open("subscription_setup_b")

	_, list := g.stripe(http.MethodGet, "/v1/checkout/sessions", "customer="+cusID+"&status=open")
	data := list["data"].([]any)
	if len(data) != 2 || data[0].(map[string]any)["id"] != second {
		t.Fatalf("list %v", list)
	}

	status, expired := g.stripe(http.MethodPost, "/v1/checkout/sessions/"+first+"/expire", "")
	if status != http.StatusOK || expired["status"] != "expired" {
		t.Fatalf("expire: %d %v", status, expired)
	}
	if ids := g.eventIDs("checkout.session.expired"); len(ids) != 1 {
		t.Fatalf("checkout.session.expired events: %v", ids)
	}
	_, list = g.stripe(http.MethodGet, "/v1/checkout/sessions", "customer="+cusID+"&status=open")
	if data = list["data"].([]any); len(data) != 1 || data[0].(map[string]any)["id"] != second {
		t.Fatalf("open after expiry %v", list)
	}
	if status, _ = g.stripe(http.MethodPost, "/v1/checkout/sessions/"+first+"/expire", ""); status != http.StatusBadRequest {
		t.Fatalf("second expire: %d", status)
	}
	if status, _ = g.control(http.MethodPost, "/_sim/api/checkout/"+first+"/complete", ""); status == http.StatusOK {
		t.Fatal("an expired session completed")
	}
}

// @scenario "A paid invoice's payment is refunded as Stripe refunds it"
func TestRefundGivesBackAPaidInvoice(t *testing.T) {
	g := newRig(t)
	_, subID := g.subscribe(3)
	_, sub := g.stripe(http.MethodGet, "/v1/subscriptions/"+subID, "expand[0]=latest_invoice")
	inv := sub["latest_invoice"].(map[string]any)
	intent, _ := inv["payment_intent"].(string)
	if inv["status"] != "paid" || !strings.HasPrefix(intent, "pi_") {
		t.Fatalf("paid invoice %v", inv)
	}

	for _, bad := range []string{"abc", "99999999999999999999"} {
		status, refused := g.stripe(http.MethodPost, "/v1/refunds", "payment_intent="+intent+"&amount="+bad)
		if status != http.StatusBadRequest || refused["error"].(map[string]any)["code"] != "parameter_invalid" {
			t.Fatalf("malformed amount %q: %d %v", bad, status, refused)
		}
	}
	status, refund := g.stripe(http.MethodPost, "/v1/refunds", "payment_intent="+intent)
	if status != http.StatusOK || refund["status"] != "succeeded" || refund["amount"] != inv["amount_paid"] {
		t.Fatalf("refund: %d %v", status, refund)
	}
	if !slices.Contains(g.eventTypes(), "refund.created") {
		t.Fatalf("events %v", g.eventTypes())
	}
	_, listed := g.control(http.MethodGet, "/_sim/api/refunds", "")
	refunds := listed["refunds"].([]any)
	if len(refunds) != 1 || refunds[0].(map[string]any)["invoice"] != inv["id"] {
		t.Fatalf("listed %v", listed)
	}

	charge := "ch_" + strings.TrimPrefix(intent, "pi_")
	status, again := g.stripe(http.MethodPost, "/v1/refunds", "charge="+charge)
	if status != http.StatusBadRequest || again["error"].(map[string]any)["code"] != "charge_already_refunded" {
		t.Fatalf("second refund: %d %v", status, again)
	}
	if status, _ = g.stripe(http.MethodPost, "/v1/refunds", "payment_intent=pi_unknown"); status != http.StatusNotFound {
		t.Fatalf("unknown intent: %d", status)
	}
}
