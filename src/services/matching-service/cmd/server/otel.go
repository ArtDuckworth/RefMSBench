package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"
)

const (
	otelExportTimeout   = 2 * time.Second
	nanosPerMillisecond = 1_000_000
	spanKindServer      = 2
	spanIDBytes         = 8
	traceIDBytes        = 16
)

func randomHex(size int) string {
	b := make([]byte, size)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func newSpanID() string  { return randomHex(spanIDBytes) }
func newTraceID() string { return randomHex(traceIDBytes) }

func parseTraceparent(tp string) (traceId, parent string) {
	if validTraceparent(tp) {
		return tp[3:35], tp[36:52]
	}
	return newTraceID(), ""
}

func emitSpan(name string, kind int, traceId, spanId, parent string, attrs map[string]string, started time.Time) {
	if skipAdminSpan(name) {
		return
	}
	if started.IsZero() {
		started = time.Now()
	}
	recordSpan(name, kind, attrs, started)
	endpoint := os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT")
	if endpoint == "" {
		return
	}
	attributes := []map[string]any{}
	for k, v := range exportedAttributes(name, attrs) {
		attributes = append(attributes, kv(k, v))
	}
	span := map[string]any{
		"traceId": traceId, "spanId": spanId, "parentSpanId": parent,
		"name": name, "kind": kind, "attributes": attributes,
		"startTimeUnixNano": fmt.Sprint(started.UnixMilli() * nanosPerMillisecond),
		"endTimeUnixNano":   fmt.Sprint(time.Now().UnixMilli() * nanosPerMillisecond),
		"status":            map[string]int{"code": telemetryStatus(name, kind, attrs)},
	}
	scopeSpans := map[string]any{"scope": map[string]string{"name": "refmsbench"}, "spans": []any{span}}
	resourceSpans := map[string]any{"resource": map[string]any{"attributes": resourceAttributes()}, "scopeSpans": []any{scopeSpans}}
	payload, err := json.Marshal(map[string]any{"resourceSpans": []any{resourceSpans}})
	if err != nil {
		catalogOtlpFailure("encode")
		return
	}
	otelExporter.send(strings.TrimRight(endpoint, "/")+"/v1/traces", payload)
}

func resourceAttributes() []map[string]any {
	return []map[string]any{
		kv("service.name", getenv("SERVICE_NAME", "matching-service")),
		kv("service.version", getenv("SERVICE_VERSION", "0.1.0")),
		kv("service.instance.id", instanceID()),
		kv("deployment.environment", getenv("DEPLOYMENT_ENVIRONMENT", "local")),
		kv("refmsbench.topology.version", getenv("TOPOLOGY_VERSION", "v1")),
		kv("refmsbench.run.id", os.Getenv("RUN_ID")),
		kv("refmsbench.scenario.id", os.Getenv("SCENARIO_ID")),
		kv("refmsbench.sampling.mode", getenv("SAMPLING_MODE", "baseline")),
	}
}

var otelExporter = newOtlpExporter(256, 8, otelExportTimeout, catalogOtlpFailure)

func init() { installOtlpShutdown(otelExporter) }

func instanceID() string {
	if v := os.Getenv("SERVICE_INSTANCE_ID"); v != "" {
		return v
	}
	host, err := os.Hostname()
	if err != nil || host == "" {
		return "unknown"
	}
	return host
}

func kv(k, v string) map[string]any {
	return map[string]any{"key": k, "value": map[string]any{"stringValue": v}}
}

func getenv(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}
