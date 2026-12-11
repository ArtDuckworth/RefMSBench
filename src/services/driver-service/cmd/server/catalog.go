package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"google.golang.org/grpc/status"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	kindInternal = 1
	kindServer   = 2
	kindClient   = 3
	kindProducer = 4
	kindConsumer = 5
)

var durationBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

type histSample struct {
	count   int64
	sum     float64
	buckets []int64
}

type catalogStats struct {
	mu         sync.Mutex
	counters   map[string]int64
	histograms map[string]*histSample
}

var catalog = &catalogStats{
	counters:   map[string]int64{},
	histograms: map[string]*histSample{},
}

func catalogService() string {
	return getenv("SERVICE_NAME", "unknown")
}

func skipAdminSpan(name string) bool {
	return strings.Contains(name, "/healthz") || strings.Contains(name, "/readyz") || strings.Contains(name, "/metrics")
}

func logJSON(level, message, traceId, spanId, corr, operation, errType string) {
	row := map[string]any{
		"timestamp":      time.Now().UTC().Format(time.RFC3339Nano),
		"service.name":   catalogService(),
		"level":          level,
		"message":        message,
		"trace_id":       traceId,
		"span_id":        spanId,
		"correlation_id": corr,
		"run_id":         os.Getenv("RUN_ID"),
		"scenario_id":    os.Getenv("SCENARIO_ID"),
		"operation":      operation,
	}
	if level == "error" && errType != "" {
		row["error.type"] = errType
	}
	b, err := json.Marshal(row)
	if err != nil {
		return
	}
	fmt.Println(string(b))
}

func catalogError(operation, errorType string) {
	catalogInc("refmsbench_errors_total", "operation="+operation+",error_type="+errorType)
}

func catalogOtlpFailure(reason string) {
	catalogInc("refmsbench_otlp_export_failures_total", "reason="+reason)
}

func catalogInc(name, labels string) {
	catalog.mu.Lock()
	defer catalog.mu.Unlock()
	catalog.counters[name+"\t"+labels]++
}

func catalogObserve(name, labels string, seconds float64) {
	catalog.mu.Lock()
	defer catalog.mu.Unlock()
	key := name + "\t" + labels
	h := catalog.histograms[key]
	if h == nil {
		h = &histSample{buckets: make([]int64, len(durationBuckets))}
		catalog.histograms[key] = h
	}
	h.count++
	h.sum += seconds
	for i, le := range durationBuckets {
		if seconds <= le {
			h.buckets[i]++
			break
		}
	}
}

func attrOr(attrs map[string]string, key, fallback string) string {
	if attrs != nil {
		if v, ok := attrs[key]; ok {
			return v
		}
	}
	return fallback
}

const (
	httpPrefix    = "HTTP "
	grpcPrefix    = "gRPC "
	publishPrefix = "RabbitMQ publish "
	consumePrefix = "RabbitMQ consume "
)

var grpcStatusNames = []string{"OK", "CANCELLED", "UNKNOWN", "INVALID_ARGUMENT", "DEADLINE_EXCEEDED", "NOT_FOUND", "ALREADY_EXISTS", "PERMISSION_DENIED", "RESOURCE_EXHAUSTED", "FAILED_PRECONDITION", "ABORTED", "OUT_OF_RANGE", "UNIMPLEMENTED", "INTERNAL", "UNAVAILABLE", "DATA_LOSS", "UNAUTHENTICATED"}

// Pre-stable keys that the stable conventions replace, removed only when an
// area is opted in without /dup.
var supersededKeys = map[string][]string{
	"http":      {"http.method", "http.status_code"},
	"rpc":       {"grpc.status_code"},
	"messaging": {"messaging.destination"},
}

func semconvArea(name string) string {
	switch {
	case strings.HasPrefix(name, httpPrefix):
		return "http"
	case strings.HasPrefix(name, grpcPrefix):
		return "rpc"
	case strings.HasPrefix(name, publishPrefix), strings.HasPrefix(name, consumePrefix):
		return "messaging"
	}
	return ""
}

// OTEL_SEMCONV_STABILITY_OPT_IN is the opt-in switch defined by the semantic
// conventions themselves: `<area>` selects the stable names, `<area>/dup` emits
// both vintages, and an absent area keeps the pre-stable names.
func semconvMode(area string) string {
	mode := "legacy"
	for _, entry := range strings.Split(os.Getenv("OTEL_SEMCONV_STABILITY_OPT_IN"), ",") {
		switch strings.TrimSpace(entry) {
		case area + "/dup":
			return "dup"
		case area:
			mode = "stable"
		}
	}
	return mode
}

func stableAttributes(area, name string, attrs map[string]string) map[string]string {
	switch area {
	case "http":
		rest := strings.TrimPrefix(name, httpPrefix)
		method := rest
		if sp := strings.Index(rest, " "); sp != -1 {
			method = rest[:sp]
		}
		return map[string]string{
			"http.request.method":       method,
			"http.response.status_code": attrOr(attrs, "http.status_code", ""),
		}
	case "rpc":
		code, err := strconv.Atoi(attrOr(attrs, "grpc.status_code", "0"))
		status := strconv.Itoa(code)
		if err == nil && code >= 0 && code < len(grpcStatusNames) {
			status = grpcStatusNames[code]
		}
		return map[string]string{
			"rpc.system.name":          "grpc",
			"rpc.method":               strings.TrimPrefix(name, grpcPrefix),
			"rpc.response.status_code": status,
		}
	}
	prefix, operation := consumePrefix, "process"
	if strings.HasPrefix(name, publishPrefix) {
		prefix, operation = publishPrefix, "send"
	}
	stable := map[string]string{
		"messaging.system":           "rabbitmq",
		"messaging.destination.name": strings.TrimPrefix(name, prefix),
		"messaging.operation.type":   operation,
	}
	// A conversation id belongs only to an exchange that expects a reply, which
	// is what separates a command-response from a published event.
	if conversation := attrOr(attrs, "refmsbench.offer.command_id", ""); conversation != "" {
		stable["messaging.message.conversation_id"] = conversation
	}
	return stable
}

// exportedAttributes returns the attributes as carried on the exported span.
// Metrics keep reading the pre-stable keys, so recordSpan must see the original.
func exportedAttributes(name string, attrs map[string]string) map[string]string {
	area := semconvArea(name)
	if area == "" {
		return attrs
	}
	mode := semconvMode(area)
	if mode == "legacy" {
		return attrs
	}
	merged := map[string]string{}
	for k, v := range attrs {
		merged[k] = v
	}
	for k, v := range stableAttributes(area, name, attrs) {
		merged[k] = v
	}
	if mode == "stable" {
		for _, key := range supersededKeys[area] {
			delete(merged, key)
		}
	}
	return merged
}

func messageType(routingKey string) string {
	if strings.Contains(routingKey, "command") {
		return "command"
	}
	return "event"
}

func recordSpan(name string, kind int, attrs map[string]string, started time.Time) {
	if name == "" || skipAdminSpan(name) {
		return
	}
	if started.IsZero() {
		started = time.Now()
	}
	seconds := time.Since(started).Seconds()
	if seconds < 0 {
		seconds = 0
	}
	httpStatus := attrOr(attrs, "http.status_code", "0")
	grpcStatus := attrOr(attrs, "grpc.status_code", "0")
	if strings.HasPrefix(name, "HTTP ") {
		rest := name[5:]
		method, route, _ := strings.Cut(rest, " ")
		if kind == kindClient {
			labels := fmt.Sprintf("method=%s,server_address=%s,status_code=%s", method, attrOr(attrs, "server.address", ""), httpStatus)
			catalogInc("refmsbench_http_client_requests_total", labels)
			catalogObserve("refmsbench_http_client_duration_seconds", labels, seconds)
			if n, err := strconv.Atoi(httpStatus); err == nil && n >= 500 {
				catalogError("http_client", "status_"+httpStatus)
			}
			return
		}
		if route == "" {
			route = attrOr(attrs, "url.path", "/")
		}
		labels := fmt.Sprintf("method=%s,route=%s,status_code=%s", method, route, httpStatus)
		catalogInc("refmsbench_http_server_requests_total", labels)
		catalogObserve("refmsbench_http_server_duration_seconds", labels, seconds)
		if n, err := strconv.Atoi(httpStatus); err == nil && n >= 500 {
			catalogError("http_server", "status_"+httpStatus)
		}
		return
	}
	if strings.HasPrefix(name, "gRPC ") {
		rpc := name[5:]
		slash := strings.LastIndex(rpc, "/")
		grpcService, method := rpc, ""
		if slash >= 0 {
			grpcService, method = rpc[:slash], rpc[slash+1:]
		}
		if kind == kindClient {
			labels := fmt.Sprintf("server_address=%s,grpc_service=%s,method=%s,status_code=%s", attrOr(attrs, "server.address", ""), grpcService, method, grpcStatus)
			catalogInc("refmsbench_grpc_client_requests_total", labels)
			catalogObserve("refmsbench_grpc_client_duration_seconds", labels, seconds)
			return
		}
		labels := fmt.Sprintf("grpc_service=%s,method=%s,status_code=%s", grpcService, method, grpcStatus)
		catalogInc("refmsbench_grpc_server_requests_total", labels)
		catalogObserve("refmsbench_grpc_server_duration_seconds", labels, seconds)
		return
	}
	if strings.HasPrefix(name, "RabbitMQ publish ") {
		routingKey := strings.TrimPrefix(name, "RabbitMQ publish ")
		mt := messageType(routingKey)
		catalogInc("refmsbench_broker_messages_published_total", fmt.Sprintf("message_type=%s,routing_key=%s", mt, routingKey))
		catalogObserve("refmsbench_broker_message_duration_seconds", fmt.Sprintf("message_type=%s,routing_key=%s,operation=publish,result=%s", mt, routingKey, attrOr(attrs, "result", "ok")), seconds)
		return
	}
	if strings.HasPrefix(name, "RabbitMQ consume ") {
		routingKey := strings.TrimPrefix(name, "RabbitMQ consume ")
		mt := messageType(routingKey)
		result := attrOr(attrs, "result", "ok")
		catalogInc("refmsbench_broker_messages_consumed_total", fmt.Sprintf("message_type=%s,routing_key=%s,result=%s", mt, routingKey, result))
		catalogObserve("refmsbench_broker_message_duration_seconds", fmt.Sprintf("message_type=%s,routing_key=%s,operation=consume,result=%s", mt, routingKey, result), seconds)
		return
	}
	if strings.HasPrefix(name, "Postgres ") || strings.HasPrefix(name, "MySQL ") || strings.HasPrefix(name, "Redis ") || strings.HasPrefix(name, "MongoDB ") {
		datastore := "mongodb"
		if strings.HasPrefix(name, "Postgres ") {
			datastore = "postgres"
		} else if strings.HasPrefix(name, "MySQL ") {
			datastore = "mysql"
		} else if strings.HasPrefix(name, "Redis ") {
			datastore = "redis"
		}
		rest := name[strings.Index(name, " ")+1:]
		operation, _, _ := strings.Cut(rest, " ")
		catalogInc("refmsbench_datastore_operations_total", fmt.Sprintf("datastore=%s,operation=%s,result=%s", datastore, operation, attrOr(attrs, "result", "ok")))
	}
}

func catalogBody() string {
	catalog.mu.Lock()
	defer catalog.mu.Unlock()
	var b strings.Builder
	writeCounter := func(name, help string) {
		any := false
		for key := range catalog.counters {
			if strings.HasPrefix(key, name+"\t") {
				any = true
				break
			}
		}
		if !any {
			return
		}
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s counter\n", name, help, name)
		for key, n := range catalog.counters {
			metric, labels, _ := strings.Cut(key, "\t")
			if metric != name {
				continue
			}
			fmt.Fprintf(&b, "%s{service=%q,%s} %d\n", name, catalogService(), promLabels(labels), n)
		}
	}
	writeHist := func(name, help string) {
		any := false
		for key := range catalog.histograms {
			if strings.HasPrefix(key, name+"\t") {
				any = true
				break
			}
		}
		if !any {
			return
		}
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s histogram\n", name, help, name)
		for key, h := range catalog.histograms {
			metric, labels, _ := strings.Cut(key, "\t")
			if metric != name {
				continue
			}
			base := fmt.Sprintf("service=%q,%s", catalogService(), promLabels(labels))
			cum := int64(0)
			for i, le := range durationBuckets {
				cum += h.buckets[i]
				fmt.Fprintf(&b, "%s_bucket{%s,le=\"%g\"} %d\n", name, base, le, cum)
			}
			fmt.Fprintf(&b, "%s_bucket{%s,le=\"+Inf\"} %d\n", name, base, h.count)
			fmt.Fprintf(&b, "%s_sum{%s} %g\n", name, base, h.sum)
			fmt.Fprintf(&b, "%s_count{%s} %d\n", name, base, h.count)
		}
	}
	writeCounter("refmsbench_http_server_requests_total", "HTTP server requests")
	writeHist("refmsbench_http_server_duration_seconds", "HTTP server duration")
	writeCounter("refmsbench_http_client_requests_total", "HTTP client requests")
	writeHist("refmsbench_http_client_duration_seconds", "HTTP client duration")
	writeCounter("refmsbench_grpc_server_requests_total", "gRPC server requests")
	writeHist("refmsbench_grpc_server_duration_seconds", "gRPC server duration")
	writeCounter("refmsbench_grpc_client_requests_total", "gRPC client requests")
	writeHist("refmsbench_grpc_client_duration_seconds", "gRPC client duration")
	writeCounter("refmsbench_broker_messages_published_total", "Broker publishes")
	writeCounter("refmsbench_broker_messages_consumed_total", "Broker consumes")
	writeHist("refmsbench_broker_message_duration_seconds", "Broker message duration")
	writeCounter("refmsbench_datastore_operations_total", "Datastore operations")
	writeCounter("refmsbench_errors_total", "Errors")
	writeCounter("refmsbench_otlp_export_failures_total", "OTLP export failures")
	return b.String()
}

func promLabels(packed string) string {
	parts := strings.Split(packed, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		k, v, ok := strings.Cut(p, "=")
		if !ok {
			continue
		}
		out = append(out, fmt.Sprintf("%s=%q", k, v))
	}
	return strings.Join(out, ",")
}

func emitStore(name, result string, started time.Time, parentTraceId, parentSpanId string) {
	child := newSpanID()
	traceId := parentTraceId
	if traceId == "" {
		traceId = newTraceID()
	}
	emitSpan(name, kindInternal, traceId, child, parentSpanId, map[string]string{"result": result}, started)
}

// A context carries trace identity across datastore layers without global state.
type telemetryContextKey struct{}
type telemetryParent struct{ traceID, spanID string }

func contextWithSpan(ctx context.Context, traceID, spanID string) context.Context {
	return context.WithValue(ctx, telemetryContextKey{}, telemetryParent{traceID, spanID})
}

func emitStoreContext(ctx context.Context, name, result string, started time.Time) {
	parent, _ := ctx.Value(telemetryContextKey{}).(telemetryParent)
	emitStore(name, result, started, parent.traceID, parent.spanID)
}

func grpcAttributes(err error) map[string]string {
	return map[string]string{"grpc.status_code": strconv.Itoa(int(status.Code(err)))}
}

func resultAttributes(err error) map[string]string {
	result := "ok"
	if err != nil {
		result = "error"
	}
	return map[string]string{"result": result}
}

func telemetryStatus(name string, kind int, attrs map[string]string) int {
	if attrOr(attrs, "error.type", "") != "" || attrOr(attrs, "result", "") == "error" || attrOr(attrs, "result", "") == "rejected" {
		return 2
	}
	if strings.HasPrefix(name, grpcPrefix) && attrOr(attrs, "grpc.status_code", "0") != "0" {
		return 2
	}
	if strings.HasPrefix(name, httpPrefix) {
		code, _ := strconv.Atoi(attrOr(attrs, "http.status_code", "0"))
		if code >= 500 || (kind == kindClient && code >= 400) {
			return 2
		}
	}
	return 0
}

func grpcClientAttributes(address string, err error) map[string]string {
	attrs := grpcAttributes(err)
	attrs["server.address"] = address
	return attrs
}

func messagingAttributes(destination string, err error) map[string]string {
	attrs := resultAttributes(err)
	attrs["messaging.destination"] = destination
	return attrs
}

// The benchmark supports W3C trace-context version 00. Invalid incoming IDs
// start a fresh trace instead of exporting an invalid parent to the collector.
func validTraceparent(tp string) bool {
	parts := strings.Split(tp, "-")
	if len(parts) != 4 || parts[0] != "00" || len(parts[1]) != 32 || len(parts[2]) != 16 || len(parts[3]) != 2 {
		return false
	}
	for i, part := range parts[1:] {
		if part != strings.ToLower(part) {
			return false
		}
		decoded, err := hex.DecodeString(part)
		if err != nil {
			return false
		}
		if i < 2 {
			nonzero := false
			for _, b := range decoded {
				nonzero = nonzero || b != 0
			}
			if !nonzero {
				return false
			}
		}
	}
	return true
}
