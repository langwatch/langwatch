package paymentsim

import (
	"encoding/json"
	"fmt"
	"maps"
	"sort"
	"time"
)

// Product is Stripe's product object.
type Product struct {
	ID       string            `json:"id"`
	Object   string            `json:"object"`
	Active   bool              `json:"active"`
	Created  int64             `json:"created"`
	Livemode bool              `json:"livemode"`
	Metadata map[string]string `json:"metadata"`
	Name     string            `json:"name"`
}

// Recurring is a price's billing interval and, for metered prices, its meter.
type Recurring struct {
	AggregateUsage *string `json:"aggregate_usage"`
	Interval       string  `json:"interval"`
	IntervalCount  int     `json:"interval_count"`
	Meter          *string `json:"meter"`
	UsageType      string  `json:"usage_type"`
}

// Tier is one band of a tiered price; a nil UpTo is "inf".
type Tier struct {
	FlatAmount *int64 `json:"flat_amount"`
	UnitAmount *int64 `json:"unit_amount"`
	UpTo       *int64 `json:"up_to"`
}

// Price is Stripe's price object. Product is an id, or the product when expanded;
// Tiers is present only when expanded, as Stripe answers.
type Price struct {
	ID            string            `json:"id"`
	Object        string            `json:"object"`
	Active        bool              `json:"active"`
	BillingScheme string            `json:"billing_scheme"`
	Created       int64             `json:"created"`
	Currency      string            `json:"currency"`
	Livemode      bool              `json:"livemode"`
	LookupKey     *string           `json:"lookup_key"`
	Metadata      map[string]string `json:"metadata"`
	Nickname      *string           `json:"nickname"`
	Product       any               `json:"product"`
	Recurring     *Recurring        `json:"recurring"`
	Tiers         []Tier            `json:"tiers,omitempty"`
	TiersMode     *string           `json:"tiers_mode"`
	Type          string            `json:"type"`
	UnitAmount    *int64            `json:"unit_amount"`

	productID string
	tiers     []Tier
}

// Customer is Stripe's customer object.
type Customer struct {
	ID       string            `json:"id"`
	Object   string            `json:"object"`
	Created  int64             `json:"created"`
	Email    *string           `json:"email"`
	Livemode bool              `json:"livemode"`
	Metadata map[string]string `json:"metadata"`
	Name     *string           `json:"name"`
	Address  *Address          `json:"address"`
	// Balance is what the customer owes (positive) and goes on its next invoice; credits
	// (negative) are not kept.
	Balance int64 `json:"balance"`

	deleted bool
}

// Address is the part of a postal address paymentsim keeps: the country tax is worked out from.
type Address struct {
	Country string `json:"country"`
}

// PaymentMethod is a saved card: attached to a customer until it is detached.
type PaymentMethod struct {
	ID       string            `json:"id"`
	Object   string            `json:"object"`
	Card     *Card             `json:"card"`
	Created  int64             `json:"created"`
	Customer *string           `json:"customer"`
	Livemode bool              `json:"livemode"`
	Metadata map[string]string `json:"metadata"`
	Type     string            `json:"type"`
}

// Card is the card paymentsim always saves: a Visa 4242 that expires in three years.
type Card struct {
	Brand    string `json:"brand"`
	ExpMonth int    `json:"exp_month"`
	ExpYear  int    `json:"exp_year"`
	Last4    string `json:"last4"`
}

// Item is a subscription item; a metered item carries no quantity.
type Item struct {
	ID           string            `json:"id"`
	Object       string            `json:"object"`
	Created      int64             `json:"created"`
	Metadata     map[string]string `json:"metadata"`
	Price        *Price            `json:"price"`
	Quantity     *int64            `json:"quantity,omitempty"`
	Subscription string            `json:"subscription"`
}

// List is Stripe's list envelope.
type List[T any] struct {
	Object  string `json:"object"`
	Data    []T    `json:"data"`
	HasMore bool   `json:"has_more"`
	URL     string `json:"url"`
}

func listOf[T any](data []T, hasMore bool, url string) List[T] {
	if data == nil {
		data = []T{}
	}
	return List[T]{Object: "list", Data: data, HasMore: hasMore, URL: url}
}

// Thresholds is a subscription's billing threshold.
type Thresholds struct {
	AmountGte               int64 `json:"amount_gte"`
	ResetBillingCycleAnchor bool  `json:"reset_billing_cycle_anchor"`
}

// Subscription is Stripe's subscription object.
type Subscription struct {
	ID                 string            `json:"id"`
	Object             string            `json:"object"`
	BillingCycleAnchor int64             `json:"billing_cycle_anchor"`
	BillingThresholds  *Thresholds       `json:"billing_thresholds"`
	CancelAt           *int64            `json:"cancel_at"`
	CancelAtPeriodEnd  bool              `json:"cancel_at_period_end"`
	CanceledAt         *int64            `json:"canceled_at"`
	CollectionMethod   string            `json:"collection_method"`
	Created            int64             `json:"created"`
	Currency           string            `json:"currency"`
	CurrentPeriodEnd   int64             `json:"current_period_end"`
	CurrentPeriodStart int64             `json:"current_period_start"`
	Customer           string            `json:"customer"`
	DaysUntilDue       *int64            `json:"days_until_due"`
	EndedAt            *int64            `json:"ended_at"`
	Items              List[*Item]       `json:"items"`
	LatestInvoice      *string           `json:"latest_invoice"`
	Livemode           bool              `json:"livemode"`
	Metadata           map[string]string `json:"metadata"`
	StartDate          int64             `json:"start_date"`
	Status             string            `json:"status"`
	PendingUpdate      *PendingUpdate    `json:"pending_update"`

	pendingInvoice string
	// usageFrom is where the next invoice's metered usage starts when it is later
	// than the period start: a pending update invoice took the usage before it.
	usageFrom int64
}

// PendingUpdate is Stripe's pending_update: item changes that wait for their
// proration invoice to be paid, and lapse at expires_at.
type PendingUpdate struct {
	BillingCycleAnchor *int64  `json:"billing_cycle_anchor"`
	ExpiresAt          int64   `json:"expires_at"`
	SubscriptionItems  []*Item `json:"subscription_items"`
	TrialEnd           *int64  `json:"trial_end"`
	TrialFromPlan      *bool   `json:"trial_from_plan"`
}

// Line is one invoice line.
type Line struct {
	ID           string            `json:"id"`
	Object       string            `json:"object"`
	Amount       int64             `json:"amount"`
	Currency     string            `json:"currency"`
	Description  *string           `json:"description"`
	Metadata     map[string]string `json:"metadata"`
	Period       Period            `json:"period"`
	Price        *Price            `json:"price"`
	Proration    bool              `json:"proration"`
	Quantity     *int64            `json:"quantity"`
	Subscription *string           `json:"subscription"`
	Type         string            `json:"type"`
}

// Period is a span in Unix seconds.
type Period struct {
	End   int64 `json:"end"`
	Start int64 `json:"start"`
}

// Transitions are the moments an invoice changed status.
type Transitions struct {
	FinalizedAt *int64 `json:"finalized_at"`
	PaidAt      *int64 `json:"paid_at"`
	VoidedAt    *int64 `json:"voided_at"`
}

// Invoice is Stripe's invoice object.
type Invoice struct {
	ID                   string            `json:"id"`
	Object               string            `json:"object"`
	AmountDue            int64             `json:"amount_due"`
	AmountPaid           int64             `json:"amount_paid"`
	AmountRemaining      int64             `json:"amount_remaining"`
	AttemptCount         int64             `json:"attempt_count"`
	Attempted            bool              `json:"attempted"`
	AutoAdvance          bool              `json:"auto_advance"`
	AutomaticTax         AutomaticTax      `json:"automatic_tax"`
	BillingReason        string            `json:"billing_reason"`
	CollectionMethod     string            `json:"collection_method"`
	Created              int64             `json:"created"`
	Currency             string            `json:"currency"`
	Customer             string            `json:"customer"`
	DefaultPaymentMethod *string           `json:"default_payment_method"`
	DueDate              *int64            `json:"due_date"`
	HostedInvoiceURL     *string           `json:"hosted_invoice_url"`
	InvoicePDF           *string           `json:"invoice_pdf"`
	Lines                List[*Line]       `json:"lines"`
	Livemode             bool              `json:"livemode"`
	Metadata             map[string]string `json:"metadata"`
	Number               *string           `json:"number"`
	Paid                 bool              `json:"paid"`
	PaidOutOfBand        bool              `json:"paid_out_of_band"`
	PaymentIntent        *string           `json:"payment_intent"`
	PaymentSettings      PaymentSettings   `json:"payment_settings"`
	PeriodEnd            int64             `json:"period_end"`
	PeriodStart          int64             `json:"period_start"`
	Status               *string           `json:"status"`
	StatusTransitions    Transitions       `json:"status_transitions"`
	Subscription         *string           `json:"subscription"`
	Subtotal             int64             `json:"subtotal"`
	Tax                  *int64            `json:"tax"`
	Total                int64             `json:"total"`
	TotalExcludingTax    int64             `json:"total_excluding_tax"`
	StartingBalance      int64             `json:"starting_balance"`
	EndingBalance        *int64            `json:"ending_balance"`

	method       *PaymentMethod
	intentStatus string
	intentError  *PaymentError
}

// PaymentSettings is the part of an invoice's payment_settings paymentsim keeps.
type PaymentSettings struct {
	PaymentMethodTypes []string `json:"payment_method_types"`
}

// retotal brings the totals in line with the lines and the tax: tax is added on top.
func (inv *Invoice) retotal() {
	inv.TotalExcludingTax = inv.Subtotal
	inv.Total = inv.Subtotal + orZero(inv.Tax)
	inv.AmountDue, inv.AmountRemaining = inv.Total, inv.Total
}

// Refund gives back what a paid invoice's payment intent took; its charge is ch_ for the pi_.
type Refund struct {
	ID            string  `json:"id"`
	Object        string  `json:"object"`
	Amount        int64   `json:"amount"`
	Charge        string  `json:"charge"`
	Created       int64   `json:"created"`
	Currency      string  `json:"currency"`
	PaymentIntent string  `json:"payment_intent"`
	Status        string  `json:"status"`
	Invoice       *string `json:"-"`
}

// Session is a checkout session; its line items are read through their own list.
type Session struct {
	ID                string            `json:"id"`
	Object            string            `json:"object"`
	AmountSubtotal    int64             `json:"amount_subtotal"`
	AmountTotal       int64             `json:"amount_total"`
	AutomaticTax      *AutomaticTax     `json:"automatic_tax,omitempty"`
	CancelURL         string            `json:"cancel_url"`
	ClientReferenceID *string           `json:"client_reference_id"`
	Created           int64             `json:"created"`
	Currency          *string           `json:"currency"`
	CustomText        *CustomText       `json:"custom_text,omitempty"`
	Customer          *string           `json:"customer"`
	CustomerDetails   *CustomerDetails  `json:"customer_details"`
	Invoice           *string           `json:"invoice"`
	InvoiceCreation   *InvoiceCreation  `json:"invoice_creation,omitempty"`
	Livemode          bool              `json:"livemode"`
	Metadata          map[string]string `json:"metadata"`
	Mode              string            `json:"mode"`
	PaymentIntent     *string           `json:"payment_intent"`
	PaymentLink       *string           `json:"payment_link"`
	PaymentStatus     string            `json:"payment_status"`
	Status            string            `json:"status"`
	Subscription      *string           `json:"subscription"`
	SuccessURL        string            `json:"success_url"`
	TotalDetails      *TotalDetails     `json:"total_details,omitempty"`
	URL               *string           `json:"url"`

	buyerCountry  string
	setupUsage    string
	submitText    string
	updateAddress bool
	lines         []sessionLine
	subMeta       map[string]string
	anchor        int64
	customerEmail string
	invoiceMeta   map[string]string
	intentMeta    map[string]string
}

// AutomaticTax is the tax setting of a payment session or an invoice; its status is
// "complete" once the tax is worked out.
type AutomaticTax struct {
	Enabled bool    `json:"enabled"`
	Status  *string `json:"status"`
}

// CustomText is the wording a checkout showed; Stripe keeps it on the session.
type CustomText struct {
	Submit *CustomTextMessage `json:"submit"`
}

// CustomTextMessage is one piece of a checkout's custom text.
type CustomTextMessage struct {
	Message string `json:"message"`
}

// TotalDetails is what makes up a payment session's total beyond its lines.
type TotalDetails struct {
	AmountDiscount int64 `json:"amount_discount"`
	AmountShipping int64 `json:"amount_shipping"`
	AmountTax      int64 `json:"amount_tax"`
}

// InvoiceCreation says whether a payment session leaves a paid invoice behind.
type InvoiceCreation struct {
	Enabled bool `json:"enabled"`
}

// CustomerDetails is what the buyer typed on the payment page; null until the session completes.
type CustomerDetails struct {
	Address *Address `json:"address"`
	Email   *string  `json:"email"`
	Name    *string  `json:"name"`
}

type sessionLine struct {
	ID          string `json:"id"`
	Object      string `json:"object"`
	AmountTotal int64  `json:"amount_total,omitempty"`
	Currency    string `json:"currency,omitempty"`
	Description string `json:"description,omitempty"`
	Price       *Price `json:"price"`
	Quantity    *int64 `json:"quantity"`
}

// Meter is a billing meter.
type Meter struct {
	ID                 string         `json:"id"`
	Object             string         `json:"object"`
	Created            int64          `json:"created"`
	CustomerMapping    map[string]any `json:"customer_mapping"`
	DefaultAggregation map[string]any `json:"default_aggregation"`
	DisplayName        string         `json:"display_name"`
	EventName          string         `json:"event_name"`
	Livemode           bool           `json:"livemode"`
	Status             string         `json:"status"`
	ValueSettings      map[string]any `json:"value_settings"`
}

// meterEvent is one accepted meter event.
type meterEvent struct {
	EventName  string  `json:"event_name"`
	Identifier string  `json:"identifier"`
	Customer   string  `json:"customer"`
	Value      float64 `json:"value"`
	Timestamp  int64   `json:"timestamp"`
}

// idem is one remembered idempotent answer.
type idem struct {
	fingerprint string
	status      int
	body        []byte
}

type state struct {
	counters      map[string]int
	idBase        int
	offset        time.Duration
	products      map[string]*Product
	prices        []*Price
	customers     map[string]*Customer
	subscriptions map[string]*Subscription
	invoices      []*Invoice
	sessions      map[string]*Session
	refunds       []*Refund
	payments      []*Payment
	disputes      []*Dispute
	portals       map[string]map[string]any
	meters        []*Meter
	meterEvents   []meterEvent
	grants        []map[string]any
	idempotent    map[string]idem
	failPayments  map[string]int
	failKinds     map[string]string
	methods       []*PaymentMethod
	taxRates      map[string]float64
}

func newState() *state {
	return &state{
		counters: map[string]int{}, products: map[string]*Product{}, customers: map[string]*Customer{},
		subscriptions: map[string]*Subscription{}, sessions: map[string]*Session{}, portals: map[string]map[string]any{},
		idempotent: map[string]idem{}, failPayments: map[string]int{}, failKinds: map[string]string{},
		taxRates: maps.Clone(builtInTaxRates),
	}
}

// reset forgets everything but the catalog (products, prices, meters) and the clock; tax
// rates go back to the built-in table.
func (st *state) reset() {
	fresh := newState()
	fresh.products, fresh.prices, fresh.meters, fresh.offset = st.products, st.prices, st.meters, st.offset
	fresh.counters, fresh.idBase = st.counters, st.idBase
	*st = *fresh
}

// id is the next id for prefix: cus_sim000001, sub_sim000001, ... counted from idBase.
func (st *state) id(prefix string) string {
	st.counters[prefix]++
	return st.idAt(prefix, st.counters[prefix])
}

// nextID is the id the next call to id(prefix) returns.
func (st *state) nextID(prefix string) string { return st.idAt(prefix, st.counters[prefix]+1) }

func (st *state) idAt(prefix string, n int) string {
	return fmt.Sprintf("%s_sim%06d", prefix, st.idBase+n)
}

func (st *state) price(id string) *Price {
	for _, p := range st.prices {
		if p.ID == id {
			return p
		}
	}
	return nil
}

func (st *state) invoice(id string) *Invoice {
	for _, inv := range st.invoices {
		if inv.ID == id {
			return inv
		}
	}
	return nil
}

func (st *state) method(id string) *PaymentMethod {
	for _, m := range st.methods {
		if m.ID == id {
			return m
		}
	}
	return nil
}

func (st *state) meterByID(id string) *Meter {
	for _, m := range st.meters {
		if m.ID == id {
			return m
		}
	}
	return nil
}

// render is the price as the API answers it: product id or object, tiers when expanded.
func (st *state) render(p *Price, expandProduct, expandTiers bool) *Price {
	out := *p
	out.Product = p.productID
	if expandProduct && st.products[p.productID] != nil {
		out.Product = st.products[p.productID]
	}
	out.Tiers = nil
	if expandTiers {
		out.Tiers = p.tiers
	}
	return &out
}

// PriceSeed is one price the control API or the catalog file puts in the account.
type PriceSeed struct {
	ID            string            `json:"id"`
	Product       string            `json:"product"`
	ProductName   string            `json:"product_name"`
	Currency      string            `json:"currency"`
	UnitAmount    *int64            `json:"unit_amount"`
	Interval      string            `json:"interval"`
	IntervalCount int               `json:"interval_count"`
	UsageType     string            `json:"usage_type"`
	Meter         string            `json:"meter"`
	TiersMode     string            `json:"tiers_mode"`
	Tiers         []Tier            `json:"tiers"`
	LookupKey     string            `json:"lookup_key"`
	Nickname      string            `json:"nickname"`
	Metadata      map[string]string `json:"metadata"`
}

func (st *state) seedPrice(in PriceSeed, now int64) (*Price, error) {
	if in.Currency == "" {
		return nil, fmt.Errorf("price %q needs a currency", in.ID)
	}
	if in.ID == "" {
		in.ID = st.id("price")
	}
	if in.Product == "" {
		in.Product = st.id("prod")
	}
	if st.products[in.Product] == nil {
		name := in.ProductName
		if name == "" {
			name = in.Product
		}
		st.products[in.Product] = &Product{ID: in.Product, Object: "product", Active: true, Created: now, Metadata: map[string]string{}, Name: name}
	}
	p := &Price{
		ID: in.ID, Object: "price", Active: true, BillingScheme: "per_unit", Created: now, Currency: in.Currency,
		Metadata: orEmpty(in.Metadata), Type: "one_time", UnitAmount: in.UnitAmount, productID: in.Product,
		LookupKey: optional(in.LookupKey), Nickname: optional(in.Nickname),
	}
	if in.Interval != "" {
		count, usage := in.IntervalCount, in.UsageType
		if count == 0 {
			count = 1
		}
		if usage == "" {
			usage = "licensed"
		}
		p.Type = "recurring"
		p.Recurring = &Recurring{Interval: in.Interval, IntervalCount: count, UsageType: usage, Meter: optional(in.Meter)}
	}
	if len(in.Tiers) > 0 {
		mode := in.TiersMode
		if mode == "" {
			mode = "graduated"
		}
		p.BillingScheme, p.TiersMode, p.tiers, p.UnitAmount = "tiered", &mode, in.Tiers, nil
	}
	if old := st.price(in.ID); old != nil {
		*old = *p
		return old, nil
	}
	st.prices = append(st.prices, p)
	sort.SliceStable(st.prices, func(i, j int) bool { return st.prices[i].ID < st.prices[j].ID })
	return p, nil
}

// MeterSeed is one meter the control API or the catalog file puts in the account.
type MeterSeed struct {
	ID          string `json:"id"`
	EventName   string `json:"event_name"`
	DisplayName string `json:"display_name"`
}

func (st *state) seedMeter(in MeterSeed, now int64) (*Meter, error) {
	if in.EventName == "" {
		return nil, fmt.Errorf("meter %q needs an event_name", in.ID)
	}
	if in.ID == "" {
		in.ID = st.id("mtr")
	}
	m := &Meter{
		ID: in.ID, Object: "billing.meter", Created: now, DisplayName: in.DisplayName, EventName: in.EventName, Status: "active",
		CustomerMapping:    map[string]any{"event_payload_key": "stripe_customer_id", "type": "by_id"},
		DefaultAggregation: map[string]any{"formula": "sum"},
		ValueSettings:      map[string]any{"event_payload_key": "value"},
	}
	if old := st.meterByID(in.ID); old != nil {
		*old = *m
		return old, nil
	}
	st.meters = append(st.meters, m)
	return m, nil
}

// catalogFile is the billing contract's stripe-catalog.json, read for one mode.
type catalogFile struct {
	Mapping map[string]map[string]string `json:"mapping"`
	Meters  map[string]map[string]string `json:"meters"`
	Prices  map[string]struct {
		ID         string  `json:"id"`
		Product    *string `json:"product"`
		UnitAmount *int64  `json:"unitAmount"`
		Currency   string  `json:"currency"`
		Recurring  *struct {
			Interval      string `json:"interval"`
			IntervalCount int    `json:"intervalCount"`
		} `json:"recurring"`
		Nickname  *string           `json:"nickname"`
		LookupKey *string           `json:"lookupKey"`
		Metadata  map[string]string `json:"metadata"`
	} `json:"prices"`
}

// catalogMeterEvents names the event each catalog meter counts; the file holds ids only.
var catalogMeterEvents = map[string]string{
	"BILLABLE_EVENTS":      "langwatch_billable_events",
	"INSTANT_EVAL_USD":     "langwatch_instant_eval_usd",
	"PII_REDACTION_USD":    "langwatch_pii_redaction_usd",
	"RETENTION_STORAGE_GB": "langwatch_retention_storage_gb",
}

// catalogMetered are priced per unit yet metered, on the named meter; the file does not say so.
var catalogMetered = map[string]string{
	"CONNECTED_HOSTED_USAGE_QUARTERLY": "BILLABLE_EVENTS",
	"GROWTH_INSTANT_EVAL_USD":          "INSTANT_EVAL_USD",
	"GROWTH_INSTANT_EVAL_EUR":          "INSTANT_EVAL_USD",
	"GROWTH_INSTANT_EVAL_USD_ANNUAL":   "INSTANT_EVAL_USD",
	"GROWTH_INSTANT_EVAL_EUR_ANNUAL":   "INSTANT_EVAL_USD",
	"GROWTH_PII_REDACTION_USD":         "PII_REDACTION_USD",
	"GROWTH_PII_REDACTION_EUR":         "PII_REDACTION_USD",
	"GROWTH_PII_REDACTION_USD_ANNUAL":  "PII_REDACTION_USD",
	"GROWTH_PII_REDACTION_EUR_ANNUAL":  "PII_REDACTION_USD",
	"RETENTION_STORAGE_EUR_MONTHLY":    "RETENTION_STORAGE_GB",
	"RETENTION_STORAGE_EUR_ANNUAL":     "RETENTION_STORAGE_GB",
	"RETENTION_STORAGE_USD_MONTHLY":    "RETENTION_STORAGE_GB",
	"RETENTION_STORAGE_USD_ANNUAL":     "RETENTION_STORAGE_GB",
}

// seedCatalog puts every mapped price and meter of mode in the account under its
// real id, so the product's price catalog resolves against paymentsim unchanged.
// A recurring price with no unit amount is metered on BILLABLE_EVENTS and bills
// nothing until the control API reseeds it with tiers.
func (st *state) seedCatalog(raw []byte, mode string, now time.Time) error {
	var file catalogFile
	if err := json.Unmarshal(raw, &file); err != nil {
		return fmt.Errorf("reading the catalog: %w", err)
	}
	for name, ids := range file.Meters {
		if id := ids[mode]; id != "" {
			if _, err := st.seedMeter(MeterSeed{ID: id, EventName: catalogMeterEvents[name], DisplayName: name}, now.Unix()); err != nil {
				return err
			}
		}
	}
	for name, ids := range file.Mapping {
		id := ids[mode]
		detail, ok := file.Prices[id]
		if id == "" || !ok {
			continue
		}
		seed := PriceSeed{ID: id, Currency: detail.Currency, UnitAmount: detail.UnitAmount, Metadata: detail.Metadata, ProductName: name}
		seed.LookupKey, seed.Nickname = deref(detail.LookupKey), deref(detail.Nickname)
		seed.Product = deref(detail.Product)
		if r := detail.Recurring; r != nil {
			seed.Interval, seed.IntervalCount = r.Interval, r.IntervalCount
			if meter, metered := catalogMetered[name]; metered || detail.UnitAmount == nil {
				if !metered {
					meter = "BILLABLE_EVENTS"
				}
				seed.UsageType, seed.Meter = "metered", file.Meters[meter][mode]
			}
		}
		if _, err := st.seedPrice(seed, now.Unix()); err != nil {
			return err
		}
	}
	return nil
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func orEmpty(m map[string]string) map[string]string {
	if m == nil {
		return map[string]string{}
	}
	return m
}

func ptr[T any](v T) *T { return &v }
