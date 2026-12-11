package main

import (
	"context"
	"database/sql"
	"encoding/json"
	pb "github.com/refmsbench/driver-service/driverpb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const testTraceID = "11111111111111111111111111111111"
const testParentID = "2222222222222222"
const testTraceparent = "00-" + testTraceID + "-" + testParentID + "-01"

type capturedSpan struct {
	Name     string `json:"name"`
	TraceID  string `json:"traceId"`
	SpanID   string `json:"spanId"`
	ParentID string `json:"parentSpanId"`
	Status   struct {
		Code int `json:"code"`
	} `json:"status"`
	Attributes []struct {
		Key   string `json:"key"`
		Value struct {
			String string `json:"stringValue"`
		} `json:"value"`
	} `json:"attributes"`
}

func (s capturedSpan) attribute(key string) string {
	for _, a := range s.Attributes {
		if a.Key == key {
			return a.Value.String
		}
	}
	return ""
}
func captureTelemetry(t *testing.T) func(string) capturedSpan {
	t.Helper()
	received := make(chan capturedSpan, 64)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Resources []struct {
				Scopes []struct {
					Spans []capturedSpan `json:"spans"`
				} `json:"scopeSpans"`
			} `json:"resourceSpans"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode OTLP: %v", err)
			w.WriteHeader(400)
			return
		}
		for _, resource := range body.Resources {
			for _, scope := range resource.Scopes {
				for _, span := range scope.Spans {
					received <- span
				}
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(server.Close)
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", server.URL)
	t.Setenv("OTEL_SEMCONV_STABILITY_OPT_IN", "")
	pending := map[string]capturedSpan{}
	return func(name string) capturedSpan {
		t.Helper()
		if s, ok := pending[name]; ok {
			delete(pending, name)
			return s
		}
		deadline := time.NewTimer(3 * time.Second)
		defer deadline.Stop()
		for {
			select {
			case s := <-received:
				if s.Name == name {
					return s
				}
				pending[s.Name] = s
			case <-deadline.C:
				t.Fatalf("missing exported span %q", name)
				return capturedSpan{}
			}
		}
	}
}
func requireSpan(t *testing.T, span capturedSpan, parent string, status int) {
	t.Helper()
	if span.TraceID != testTraceID || span.ParentID != parent || span.Status.Code != status {
		t.Fatalf("wrong trace parent/status: %+v, expected parent %s status %d", span, parent, status)
	}
}

func TestDriverTelemetryParentsDatastoreErrors(t *testing.T) {
	wait := captureTelemetry(t)
	db, err := sql.Open("mysql", "driver:unused@tcp(127.0.0.1:1)/driver")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	store := NewStore().WithPersister(&mysqlPersister{db: db})
	ctx, cancel := context.WithCancel(metadata.NewIncomingContext(context.Background(), metadata.Pairs("traceparent", testTraceparent)))
	cancel() // SQL must honor cancellation without opening a network connection.
	_, err = (&grpcAPI{store: store}).ReserveDriver(ctx, &pb.ReserveDriverRequest{DriverId: "d", RideId: "r", ReservationId: "s"})
	if status.Code(err) != codes.Unavailable {
		t.Fatalf("got %v", err)
	}
	server := wait("gRPC refmsbench.driver.v1.DriverService/ReserveDriver")
	requireSpan(t, server, testParentID, 2)
	if server.attribute("grpc.status_code") != "14" {
		t.Fatalf("incorrect gRPC status: %+v", server)
	}
	requireSpan(t, wait("MySQL reserve driver"), server.SpanID, 2)

	req := httptest.NewRequest(http.MethodPatch, "/drivers/d/availability", strings.NewReader(`{"availability":"available"}`)).WithContext(ctx)
	req.Header.Set("traceparent", testTraceparent)
	rec := httptest.NewRecorder()
	newPublicMux(store).ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("got HTTP %d", rec.Code)
	}
	httpSpan := wait("HTTP PATCH /drivers/{driverId}/availability")
	requireSpan(t, httpSpan, testParentID, 2)
	requireSpan(t, wait("MySQL upsert driver"), httpSpan.SpanID, 2)
}
func TestDriverNotFoundAndSuccessTelemetry(t *testing.T) {
	wait := captureTelemetry(t)
	store := NewStore()
	store.Put(&Driver{ID: "present", Status: availabilityAvailable})
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("traceparent", testTraceparent))
	api := &grpcAPI{store: store}
	_, _ = api.GetDriverAvailability(ctx, &pb.GetDriverAvailabilityRequest{DriverId: "absent"})
	span := wait("gRPC refmsbench.driver.v1.DriverService/GetDriverAvailability")
	requireSpan(t, span, testParentID, 2)
	if span.attribute("grpc.status_code") != "5" {
		t.Fatal("missing NOT_FOUND status")
	}
	_, _ = api.GetDriverAvailability(ctx, &pb.GetDriverAvailabilityRequest{DriverId: "present"})
	requireSpan(t, wait("gRPC refmsbench.driver.v1.DriverService/GetDriverAvailability"), testParentID, 0)
}

func TestInvalidTraceparentStartsFreshTrace(t *testing.T) {
	for _, tp := range []string{
		"00-00000000000000000000000000000000-2222222222222222-01",
		"00-11111111111111111111111111111111-0000000000000000-01",
		"00-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz-2222222222222222-01",
		"00-11111111111111111111111111111111-2222222222222222-zz",
		"00-11111111111111111111111111111111-2222222222222222",
		testTraceparent + "-extra",
	} {
		trace, parent := parseTraceparent(tp)
		if parent != "" || trace == testTraceID || !validTraceparent("00-"+trace+"-"+testParentID+"-01") {
			t.Fatalf("invalid traceparent accepted: %s => %s/%s", tp, trace, parent)
		}
	}
	trace, parent := parseTraceparent(testTraceparent)
	if trace != testTraceID || parent != testParentID {
		t.Fatal("valid parent not preserved")
	}
}
