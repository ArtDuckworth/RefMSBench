package main

import (
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// The well-known RFC 4122 v5 vector. Every language runtime that mints domain IDs
// must agree on this value, otherwise a replay cannot reproduce the same IDs.
func TestUUIDv5MatchesRFCVector(t *testing.T) {
	got := uuidV5(dnsNamespace, "python.org")
	want := "886313e13b8a53729b900c9aee199e5d"
	if hex.EncodeToString(got[:]) != want {
		t.Fatalf("uuidV5(DNS, python.org) = %s, want %s", hex.EncodeToString(got[:]), want)
	}
}

func TestDomainIDIsStableForTheSameSequence(t *testing.T) {
	first := domainID("driver-offer", "corr-s05-scored_rides-7:drv_0042:0")
	second := domainID("driver-offer", "corr-s05-scored_rides-7:drv_0042:0")
	if first != second {
		t.Fatalf("domain ID is not reproducible: %s != %s", first, second)
	}
}

func TestDomainIDSeparatesEntityTypesAndSequences(t *testing.T) {
	offer := domainID("driver-offer", "corr-1:drv_0001:0")
	reservation := domainID("reservation", "corr-1:drv_0001:0")
	nextAttempt := domainID("driver-offer", "corr-1:drv_0001:1")
	if offer == reservation {
		t.Fatal("entity type must change the derived ID")
	}
	if offer == nextAttempt {
		t.Fatal("sequence must change the derived ID")
	}
}

func TestSpanIDsAreUniquePerEmission(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 10000; i++ {
		id := newSpanID()
		if len(id) != 16 {
			t.Fatalf("span id %q is not 8 bytes of hex", id)
		}
		if seen[id] {
			t.Fatalf("duplicate span id %q would corrupt the trace graph", id)
		}
		seen[id] = true
	}
}

func TestReadyzReportsNotReadyWhenDependenciesAreDown(t *testing.T) {
	mux := newAdminMux("matching-service", time.Now(), func() bool { return false })
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when dependencies are down, got %d", rec.Code)
	}
}

func TestPublishMessageIDPrefersEventThenCommand(t *testing.T) {
	if got := publishMessageID("", "evt_1"); got != "evt_1" {
		t.Fatalf("event id = %q", got)
	}
	if got := publishMessageID("cmd_1", ""); got != "cmd_1" {
		t.Fatalf("command id = %q", got)
	}
	if got := publishMessageID("cmd_1", "evt_1"); got != "evt_1" {
		t.Fatalf("event must win = %q", got)
	}
	if got := publishMessageID("", ""); len(got) == 0 {
		t.Fatal("empty ids must still mint a message id")
	}
}

func TestOfferResultKeyIsReplicaSafe(t *testing.T) {
	if offerResultKey("cmd_1") != "match:offer:result:cmd_1" {
		t.Fatalf("offer result key %q", offerResultKey("cmd_1"))
	}
}
