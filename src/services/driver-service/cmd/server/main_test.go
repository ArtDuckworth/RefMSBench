package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	pb "github.com/refmsbench/driver-service/driverpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
)

func TestHealthzReturnsOK(t *testing.T) {
	mux := newAdminMux("driver-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "driver-service") {
		t.Fatalf("expected body to mention service name, got %q", rec.Body.String())
	}
}

func TestReadyzReturnsOK(t *testing.T) {
	mux := newAdminMux("driver-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestMetricsExposesUpGauge(t *testing.T) {
	mux := newAdminMux("driver-service", time.Now(), nil)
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
	mux := newAdminMux("driver-service", time.Now(), nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/nope", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
}

func TestReserveConflictAndRelease(t *testing.T) {
	store := NewStore()
	store.Put(&Driver{ID: "drv_1", Status: "available", Desired: "available"})
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := newGRPCServer(store)
	go s.Serve(lis)
	t.Cleanup(s.Stop)

	conn, err := grpc.NewClient(lis.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	c := pb.NewDriverServiceClient(conn)
	ctx := context.Background()

	first, err := c.ReserveDriver(ctx, &pb.ReserveDriverRequest{DriverId: "drv_1", RideId: "ride_a", ReservationId: "res_1"})
	if err != nil || !first.Reserved {
		t.Fatalf("first reserve: %+v %v", first, err)
	}
	second, err := c.ReserveDriver(ctx, &pb.ReserveDriverRequest{DriverId: "drv_1", RideId: "ride_b", ReservationId: "res_2"})
	if err != nil {
		t.Fatal(err)
	}
	if second.Reserved || second.Reason != "DRIVER_UNAVAILABLE" {
		t.Fatalf("expected conflict, got %+v", second)
	}
	idem, err := c.ReserveDriver(ctx, &pb.ReserveDriverRequest{DriverId: "drv_1", RideId: "ride_a", ReservationId: "res_1"})
	if err != nil || !idem.Reserved {
		t.Fatalf("idempotent reserve: %+v %v", idem, err)
	}
	rel, err := c.ReleaseDriver(ctx, &pb.ReleaseDriverRequest{DriverId: "drv_1", ReservationId: "res_1"})
	if err != nil || !rel.Released {
		t.Fatalf("release: %+v %v", rel, err)
	}
	again, err := c.ReserveDriver(ctx, &pb.ReserveDriverRequest{DriverId: "drv_1", RideId: "ride_b", ReservationId: "res_2"})
	if err != nil || !again.Reserved {
		t.Fatalf("reserve after release: %+v %v", again, err)
	}
	_, err = c.ReserveDriver(ctx, &pb.ReserveDriverRequest{DriverId: "drv_missing", RideId: "ride_x", ReservationId: "res_x"})
	if status.Code(err) != codes.NotFound {
		t.Fatalf("expected not found, got %v", err)
	}
}

func TestPublicGetDriverProfile(t *testing.T) {
	store := NewStore()
	store.Put(&Driver{ID: "drv_1", Status: availabilityAvailable, Desired: availabilityAvailable})
	mux := newPublicMux(store)

	missing := httptest.NewRecorder()
	mux.ServeHTTP(missing, httptest.NewRequest(http.MethodGet, "/drivers/drv_missing", nil))
	if missing.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", missing.Code)
	}

	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/drivers/drv_1", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"driverId":"drv_1"`) || !strings.Contains(rec.Body.String(), `"availability":"available"`) {
		t.Fatalf("unexpected profile %s", rec.Body.String())
	}
}

func TestPublicPatchAvailability(t *testing.T) {
	store := NewStore()
	mux := newPublicMux(store)

	created := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPatch, "/drivers/drv_new/availability", strings.NewReader(`{"availability":"unavailable"}`))
	req.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(created, req)
	if created.Code != http.StatusOK {
		t.Fatalf("expected 200 creating driver, got %d %s", created.Code, created.Body.String())
	}

	conflict := httptest.NewRecorder()
	bad := httptest.NewRequest(http.MethodPatch, "/drivers/drv_new/availability", strings.NewReader(`{"availability":"reserved"}`))
	bad.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(conflict, bad)
	if conflict.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d", conflict.Code)
	}

	store.Put(&Driver{ID: "drv_busy", Status: availabilityReserved, Desired: availabilityAvailable, RideID: "ride_a", ReservationID: "res_1"})
	held := httptest.NewRecorder()
	hold := httptest.NewRequest(http.MethodPatch, "/drivers/drv_busy/availability", strings.NewReader(`{"availability":"unavailable"}`))
	hold.Header.Set("Content-Type", "application/json")
	mux.ServeHTTP(held, hold)
	if held.Code != http.StatusOK {
		t.Fatalf("expected 200 while reserved, got %d", held.Code)
	}
	if !strings.Contains(held.Body.String(), `"availability":"reserved"`) {
		t.Fatalf("active reserved state must be preserved, got %s", held.Body.String())
	}
	if d := store.Get("drv_busy"); d.Desired != availabilityUnavailable || d.Status != availabilityReserved {
		t.Fatalf("desired update while reserved: %+v", d)
	}
	metrics := metricsBody()
	if !strings.Contains(metrics, `refmsbench_driver_availability_updates_total{service="unknown",availability="unavailable",result="ok"}`) &&
		!strings.Contains(metrics, `availability="unavailable"`) {
		t.Fatalf("expected availability metric, got %s", metrics)
	}
}

func TestPublicListDrivers(t *testing.T) {
	store := NewStore()
	store.Put(&Driver{ID: "drv_1", Status: availabilityAvailable, Desired: availabilityAvailable})
	mux := newPublicMux(store)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/drivers", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"driverId":"drv_1"`) {
		t.Fatalf("list missing driver: %s", rec.Body.String())
	}
}
