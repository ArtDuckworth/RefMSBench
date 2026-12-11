package main

import (
	"context"
	"encoding/json"
	"github.com/redis/go-redis/v9"
	pb "github.com/refmsbench/location-service/locationpb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"net/http"
	"net/http/httptest"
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

func TestLocationTelemetryReportsInvalidAndDatastoreFailures(t *testing.T) {
	wait := captureTelemetry(t)
	ctx := metadata.NewIncomingContext(context.Background(), metadata.Pairs("traceparent", testTraceparent))
	api := &grpcAPI{}
	_, err := api.FindNearbyDrivers(ctx, &pb.FindNearbyDriversRequest{})
	if status.Code(err) != codes.InvalidArgument {
		t.Fatal(err)
	}
	span := wait("gRPC refmsbench.location.v1.LocationService/FindNearbyDrivers")
	requireSpan(t, span, testParentID, 2)
	if span.attribute("grpc.status_code") != "3" {
		t.Fatal("missing INVALID_ARGUMENT status")
	}
	api.rdb = redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", MaxRetries: -1})
	defer api.rdb.Close()
	ctx, cancel := context.WithCancel(ctx)
	cancel()
	_, err = api.FindNearbyDrivers(ctx, &pb.FindNearbyDriversRequest{Latitude: 50.45, Longitude: 30.52})
	if status.Code(err) != codes.Unavailable {
		t.Fatal(err)
	}
	span = wait("gRPC refmsbench.location.v1.LocationService/FindNearbyDrivers")
	requireSpan(t, span, testParentID, 2)
	if span.attribute("grpc.status_code") != "14" {
		t.Fatal("missing UNAVAILABLE status")
	}
	requireSpan(t, wait("Redis freshness"), span.SpanID, 2)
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
