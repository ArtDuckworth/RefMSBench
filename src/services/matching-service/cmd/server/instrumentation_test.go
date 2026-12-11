package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	amqp "github.com/rabbitmq/amqp091-go"
	pb "github.com/refmsbench/matching-service/locationpb"
	"google.golang.org/grpc"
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

type failingLocationClient struct {
	pb.LocationServiceClient
	outgoing string
}

func (c *failingLocationClient) FindNearbyDrivers(ctx context.Context, _ *pb.FindNearbyDriversRequest, _ ...grpc.CallOption) (*pb.FindNearbyDriversResponse, error) {
	md, _ := metadata.FromOutgoingContext(ctx)
	c.outgoing = md.Get("traceparent")[0]
	return nil, status.Error(codes.Unavailable, "location offline")
}
func TestMatchingTelemetryPropagatesAndReportsGRPCFailure(t *testing.T) {
	wait := captureTelemetry(t)
	client := &failingLocationClient{}
	e := &engine{loc: client, locHost: "location-service"}
	ctx := contextWithSpan(context.Background(), testTraceID, testParentID)
	err := e.searchCandidates(ctx, matchCmd{RideID: "r", CommandID: "c"}, nil, time.Now().Add(time.Second), testTraceID, testParentID, "corr", "run")
	if status.Code(err) != codes.Unavailable {
		t.Fatal(err)
	}
	span := wait("gRPC refmsbench.location.v1.LocationService/FindNearbyDrivers")
	requireSpan(t, span, testParentID, 2)
	if span.attribute("grpc.status_code") != "14" || client.outgoing != fmt.Sprintf("00-%s-%s-01", testTraceID, span.SpanID) {
		t.Fatalf("RPC status/propagation mismatch: %+v, %s", span, client.outgoing)
	}
	err = doRedis(ctx, "Redis failed_test_operation", func(context.Context) error { return errors.New("unavailable") })
	if err == nil {
		t.Fatal("expected Redis error")
	}
	requireSpan(t, wait("Redis failed_test_operation"), testParentID, 2)
}
func TestMatchingTelemetryReportsBrokerFailures(t *testing.T) {
	wait := captureTelemetry(t)
	e := &engine{}
	d := amqp.Delivery{Headers: amqp.Table{"traceparent": []byte(testTraceparent)}, Body: []byte(`{}`)}
	if err := e.handleMatch(d); err == nil {
		t.Fatal("malformed command accepted")
	}
	requireSpan(t, wait("RabbitMQ consume match.request.command"), testParentID, 2)
	if err := e.handleOfferResult(d); err == nil {
		t.Fatal("malformed result accepted")
	}
	requireSpan(t, wait("RabbitMQ consume driver.offer.result"), testParentID, 2)
	body := map[string]any{"driverId": "d", "assignmentEventId": "a", "rideId": "r", "commandId": "c"}
	if err := e.publishAssignment(body, testTraceID, testParentID, "c", "r"); err == nil {
		t.Fatal("missing broker accepted")
	}
	requireSpan(t, wait("RabbitMQ publish driver.assignment"), testParentID, 2)
	if err := e.publishResult(body, testTraceID, testParentID, "c", "r", true); err == nil {
		t.Fatal("missing broker accepted")
	}
	requireSpan(t, wait("RabbitMQ publish match.result"), testParentID, 2)
	phase := &matchPhase{OfferID: "offer", OfferExpiresAt: time.Now().Add(time.Minute).UTC().Format(time.RFC3339)}
	if err := e.publishPendingOffer(phase, testTraceID, testParentID, "c", "r"); err == nil {
		t.Fatal("missing broker accepted")
	}
	requireSpan(t, wait("RabbitMQ publish driver.offer.command"), testParentID, 2)
}
func TestTelemetryHTTPStatusConvention(t *testing.T) {
	for _, test := range []struct{ kind, code, want int }{{kindServer, 400, 0}, {kindServer, 500, 2}, {kindClient, 400, 2}, {kindClient, 200, 0}} {
		if got := telemetryStatus("HTTP GET /resource", test.kind, map[string]string{"http.status_code": fmt.Sprint(test.code)}); got != test.want {
			t.Fatalf("%+v got %d", test, got)
		}
	}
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
