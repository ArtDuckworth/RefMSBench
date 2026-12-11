package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHealthzReturnsOK(t *testing.T) {
	mux := newAdminMux("matching-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "matching-service") {
		t.Fatalf("expected body to mention service name, got %q", rec.Body.String())
	}
}

func TestReadyzReturnsOK(t *testing.T) {
	mux := newAdminMux("matching-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestMetricsExposesUpGauge(t *testing.T) {
	mux := newAdminMux("matching-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "refmsbench_up") {
		t.Fatalf("expected metrics body to contain refmsbench_up, got %q", rec.Body.String())
	}
}

func TestUnknownRouteReturns404(t *testing.T) {
	mux := newAdminMux("matching-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/nope", nil))

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
}

func TestRideWorkflowInflight(t *testing.T) {
	e := &engine{}
	if !e.beginRideWorkflow("ride_1") {
		t.Fatal("first begin must succeed")
	}
	if e.beginRideWorkflow("ride_1") {
		t.Fatal("second begin must fail while in-flight")
	}
	e.rememberResult("ride_1", map[string]any{"status": "matched"})
	e.endRideWorkflow("ride_1")
	body, ok, err := e.storedResult(context.Background(), "ride_1")
	if err != nil || !ok || body["status"] != "matched" {
		t.Fatalf("stored result %+v ok=%t", body, ok)
	}
	if !e.beginRideWorkflow("ride_1") {
		t.Fatal("begin must succeed after end")
	}
}

func TestMatchResultKey(t *testing.T) {
	if got := matchResultKey("match:ride:", "ride_1"); got != "match:ride:ride_1:result" {
		t.Fatalf("match result key %q", got)
	}
	if _, ok, err := loadMatchResult(context.Background(), nil, "match:ride:", "ride_1"); err != nil || ok {
		t.Fatal("nil redis must not report a stored result")
	}
}

func TestNoMatchReason(t *testing.T) {
	if noMatchReason(true) != "timeout" {
		t.Fatal("budget overrun must use reason timeout")
	}
	if noMatchReason(false) != "exhausted" {
		t.Fatal("candidate list exhausted must stay exhausted")
	}
}

func TestShouldReleaseReservation(t *testing.T) {
	if shouldReleaseReservation("", "") || shouldReleaseReservation("drv_1", "") {
		t.Fatal("missing reservation must not release")
	}
	if !shouldReleaseReservation("drv_1", "res_1") {
		t.Fatal("matching triple must release")
	}
}

func TestMatchPhaseKey(t *testing.T) {
	if got := matchPhaseKey("match:ride:", "ride_1"); got != "match:ride:ride_1:phase" {
		t.Fatalf("phase key %q", got)
	}
	if phase, err := loadMatchPhase(context.Background(), nil, "match:ride:", "ride_1"); err != nil || phase != nil {
		t.Fatal("nil redis must not load a phase")
	}
}
