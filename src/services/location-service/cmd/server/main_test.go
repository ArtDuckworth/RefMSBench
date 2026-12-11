package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHealthzReturnsOK(t *testing.T) {
	mux := newAdminMux("location-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "location-service") {
		t.Fatalf("expected body to mention service name, got %q", rec.Body.String())
	}
}

func TestReadyzReturnsOK(t *testing.T) {
	mux := newAdminMux("location-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestMetricsExposesUpGauge(t *testing.T) {
	mux := newAdminMux("location-service", time.Now(), nil)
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
	mux := newAdminMux("location-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/nope", nil))

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
}

func TestLastSeenKeyKeepsDocumentedPrefix(t *testing.T) {
	if lastSeenKey != "zset:drivers:last-seen" {
		t.Fatalf("last-seen key %q must stay on the zset:drivers: prefix", lastSeenKey)
	}
}

func TestInServiceAreaIsKyivCity(t *testing.T) {
	if !inServiceArea(50.4501, 30.5234) {
		t.Fatal("Maidan must be inside the service area")
	}
	if inServiceArea(40.758, -73.9855) {
		t.Fatal("Manhattan must be rejected")
	}
	if inServiceArea(0, 0) {
		t.Fatal("null island must be rejected")
	}
}
