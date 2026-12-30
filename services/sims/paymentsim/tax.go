package paymentsim

import (
	"math/big"
	"net/http"
	"regexp"
	"strconv"
	"strings"
)

// defaultBuyerCountry is where a checkout buyer lives when nobody says: the hosted page's
// Pay button and a complete call without a country both buy from here.
const defaultBuyerCountry = "NL"

// builtInTaxRates are the percentages of tax added on top, by the customer's country; a
// country not listed pays none. POST /_sim/api/tax changes one at runtime.
var builtInTaxRates = map[string]float64{
	"NL": 21, "DE": 19, "FR": 20, "BE": 21, "ES": 21, "IT": 22, "IE": 23, "GB": 20, "US": 0,
}

var countryCode = regexp.MustCompile(`^[A-Z]{2}$`)

// taxOn is the tax on amount minor units at percent, rounded half up. The product is exact
// decimal, since 850 x 21% is 178.5 and floating point may land either side of it.
func taxOn(amount int64, percent float64) int64 {
	rate, _ := new(big.Rat).SetString(strconv.FormatFloat(percent, 'g', -1, 64))
	tax := rate.Mul(rate, big.NewRat(amount, 100))
	tax.Add(tax, big.NewRat(1, 2))
	return new(big.Int).Quo(tax.Num(), tax.Denom()).Int64()
}

// taxFor is the tax on subtotal for a customer in country.
func (s *Server) taxFor(country string, subtotal int64) int64 {
	return taxOn(subtotal, s.st.taxRates[strings.ToUpper(country)])
}

// handleTax lists the tax rate by country: {"rates": {"NL": 21, ...}}.
func (s *Server) handleTax(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"rates": s.st.taxRates})
}

// handleSetTax sets one country's rate ({"country":"NL","percent":21}) and lists them all.
func (s *Server) handleSetTax(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Country string   `json:"country"`
		Percent *float64 `json:"percent"`
	}
	if !decode(w, r, &in) {
		return
	}
	country := strings.ToUpper(in.Country)
	if !countryCode.MatchString(country) {
		controlError(w, http.StatusBadRequest, "country is a two-letter ISO code such as NL, not %q", in.Country)
		return
	}
	if in.Percent == nil || *in.Percent < 0 || *in.Percent > 100 {
		controlError(w, http.StatusBadRequest, "percent is a number from 0 to 100")
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.st.taxRates[country] = *in.Percent
	writeJSON(w, http.StatusOK, map[string]any{"rates": s.st.taxRates})
}
