package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	redisDialTimeout   = 2 * time.Second
	defaultRedisAddr   = "127.0.0.1:6379"
	kyivMinLatitude    = 50.213
	kyivMaxLatitude    = 50.591
	kyivMinLongitude   = 30.236
	kyivMaxLongitude   = 30.826
	localCorrelationID = "corr-local"
)

func requireEnv(name string) string {
	v := os.Getenv(name)
	if v == "" {
		log.Fatalf("missing required environment variable %s", name)
	}
	return v
}

func inServiceArea(lat, lng float64) bool {
	return lat >= kyivMinLatitude && lat <= kyivMaxLatitude && lng >= kyivMinLongitude && lng <= kyivMaxLongitude
}

func newAdminMux(serviceName string, startedAt time.Time, redisOK func() bool) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "service": serviceName})
	})
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) {
		if redisOK != nil && !redisOK() {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"status": "not_ready", "service": serviceName})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"status": "ready", "service": serviceName})
	})
	mux.HandleFunc("/metrics", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		uptime := time.Since(startedAt).Seconds()
		fmt.Fprintf(w, "# HELP refmsbench_up 1 if the process is alive\n# TYPE refmsbench_up gauge\nrefmsbench_up{service=%q} 1\n", serviceName)
		fmt.Fprintf(w, "# HELP refmsbench_uptime_seconds Seconds since process start\n# TYPE refmsbench_uptime_seconds gauge\nrefmsbench_uptime_seconds{service=%q} %f\n", serviceName, uptime)
		fmt.Fprint(w, metricsBody())
	})
	return mux
}

func newPublicMux(rdb *redis.Client, prefix string) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/locations/drivers/current", func(w http.ResponseWriter, r *http.Request) {
		ids := httpIDsFromRequest(r)
		started := time.Now()
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			finishHTTP(r, "/locations/drivers/current", http.StatusMethodNotAllowed, ids, started, localCorrelationID)
			return
		}
		corr := r.Header.Get("X-Correlation-Id")
		if corr == "" {
			corr = localCorrelationID
		}
		var body struct {
			DriverID   string  `json:"driverId"`
			Latitude   float64 `json:"latitude"`
			Longitude  float64 `json:"longitude"`
			ObservedAt string  `json:"observedAt"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
		if err := decoder.Decode(&body); err != nil || body.DriverID == "" || decoder.Decode(new(any)) != io.EOF {
			writeJSON(w, http.StatusBadRequest, errBody("validation_failed", "driverId, latitude, longitude, observedAt required", corr))
			finishHTTP(r, "/locations/drivers/current", http.StatusBadRequest, ids, started, corr)
			return
		}
		if !inServiceArea(body.Latitude, body.Longitude) {
			writeJSON(w, http.StatusBadRequest, errBody("validation_failed", "coordinates must be inside Kyiv city", corr))
			finishHTTP(r, "/locations/drivers/current", http.StatusBadRequest, ids, started, corr)
			return
		}
		// Freshness is judged on the scenario's domain clock, so the reported
		// observation time is authoritative rather than the server's wall clock.
		observedAt, err := time.Parse(time.RFC3339, body.ObservedAt)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, errBody("validation_failed", "observedAt must be an RFC3339 timestamp", corr))
			finishHTTP(r, "/locations/drivers/current", http.StatusBadRequest, ids, started, corr)
			return
		}
		ctx, cancel := redisCtx()
		defer cancel()
		geoKey := prefix + "active"
		pipeStart := time.Now()
		applied, err := writeDriverLocation(ctx, rdb, geoKey, body.DriverID, body.Longitude, body.Latitude, observedAt.UnixMilli())
		if err != nil {
			emitStore("Redis geo_write", "error", pipeStart, ids.traceId, ids.spanId)
			noteUpdate("unavailable")
			writeJSON(w, http.StatusServiceUnavailable, errBody("unavailable", "redis unavailable", corr))
			finishHTTP(r, "/locations/drivers/current", http.StatusServiceUnavailable, ids, started, corr)
			return
		}
		disposition := "applied"
		if !applied {
			disposition = "ignored_older"
		}
		emitSpan("Redis geo_write", kindInternal, ids.traceId, newSpanID(), ids.spanId,
			map[string]string{"result": "ok", "refmsbench.location.disposition": disposition}, pipeStart)
		noteUpdate("ok")
		noteDisposition(disposition)
		writeJSON(w, http.StatusAccepted, map[string]any{"driverId": body.DriverID, "accepted": true})
		finishHTTP(r, "/locations/drivers/current", http.StatusAccepted, ids, started, corr)
	})
	return mux
}

func errBody(code, message, corr string) map[string]any {
	return map[string]any{"error": map[string]any{"code": code, "message": message, "correlationId": corr}}
}

func writeJSON(w http.ResponseWriter, status int, body map[string]any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func main() {
	serviceName := requireEnv("SERVICE_NAME")
	adminPort := requireEnv("ADMIN_PORT")
	httpPort := requireEnv("HTTP_PORT")
	redisURL := os.Getenv("REDIS_URL")
	prefix := os.Getenv("REDIS_KEY_PREFIX")
	if prefix == "" {
		prefix = "geo:drivers:"
	}
	rdb := newRedisClient(redisURL)
	startedAt := time.Now().UTC()
	go func() {
		mux := newAdminMux(serviceName, startedAt, func() bool {
			if redisURL == "" {
				return true
			}
			return redisPing(rdb)
		})
		log.Fatal(http.ListenAndServe(":"+adminPort, mux))
	}()
	if p := os.Getenv("GRPC_PORT"); p != "" {
		go func() {
			log.Fatal(serveGRPC(":"+p, rdb, prefix))
		}()
	}
	mux := newPublicMux(rdb, prefix)
	log.Printf("%s listening http=%s admin=%s grpc=%s", serviceName, httpPort, adminPort, os.Getenv("GRPC_PORT"))
	log.Fatal(http.ListenAndServe(":"+httpPort, mux))
}
