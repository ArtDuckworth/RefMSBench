package main

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	pb "github.com/refmsbench/location-service/locationpb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func TestSearchRejectsInvalidCoordinatesBeforeRedis(t *testing.T) {
	api := &grpcAPI{}
	for _, req := range []*pb.FindNearbyDriversRequest{
		{Latitude: 0, Longitude: 0},
		{Latitude: math.NaN(), Longitude: 30.52},
		{Latitude: 50.45, Longitude: 30.52, RadiusMeters: math.Inf(1)},
	} {
		if _, err := api.FindNearbyDrivers(context.Background(), req); status.Code(err) != codes.InvalidArgument {
			t.Fatalf("expected invalid argument, got %v", err)
		}
	}
}

func TestPositionRejectsTrailingAndOversizedJSON(t *testing.T) {
	valid := `{"driverId":"d","latitude":50.45,"longitude":30.52,"observedAt":"2026-01-01T00:00:00Z"}`
	for _, body := range []string{valid + `{}`, valid + strings.Repeat(" ", 1<<20)} {
		rec := httptest.NewRecorder()
		newPublicMux(nil, "").ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/locations/drivers/current", strings.NewReader(body)))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("got %d", rec.Code)
		}
	}
}

func TestFreshCandidatesAreNotHiddenByStaleNearestDrivers(t *testing.T) {
	raw := os.Getenv("LOCATION_TEST_REDIS_URL")
	if raw == "" {
		t.Skip("requires an isolated Redis instance")
	}
	rdb := newRedisClient(raw)
	defer rdb.Close()
	ctx := context.Background()
	geoKey := "regression:active"
	defer rdb.Del(ctx, geoKey, lastSeenKey)
	for i := 0; i < 8; i++ {
		if _, err := writeDriverLocation(ctx, rdb, geoKey, fmt.Sprintf("stale-%d", i), 30.52, 50.45, 1000); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := writeDriverLocation(ctx, rdb, geoKey, "fresh", 30.53, 50.45, 100000); err != nil {
		t.Fatal(err)
	}
	api := &grpcAPI{rdb: rdb, prefix: "regression:"}
	res, err := api.FindNearbyDrivers(ctx, &pb.FindNearbyDriversRequest{Latitude: 50.45, Longitude: 30.52, RadiusMeters: 3000, Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Drivers) != 1 || res.Drivers[0].DriverId != "fresh" {
		t.Fatalf("fresh driver hidden by stale nearest candidates: %+v", res)
	}
	// Reordered observations must not overwrite fresh positions.
	if _, err := writeDriverLocation(ctx, rdb, geoKey, "fresh", 30.52, 50.45, 1000); err != nil {
		t.Fatal(err)
	}
	if score := rdb.ZScore(ctx, lastSeenKey, "fresh").Val(); score != 100000 {
		t.Fatalf("stale update replaced timestamp: %v", score)
	}
}

func TestLocationDispositionAndReadback(t *testing.T) {
	raw := os.Getenv("LOCATION_TEST_REDIS_URL")
	if raw == "" {
		t.Skip("requires an isolated Redis instance")
	}
	rdb := newRedisClient(raw)
	defer rdb.Close()
	ctx := context.Background()
	const prefix = "disposition-test:"
	const geoKey = prefix + "active"
	const driver = "observation-test"
	defer rdb.Del(ctx, geoKey)
	defer rdb.ZRem(ctx, lastSeenKey, driver)
	old := stats
	stats = &locStats{updates: map[string]int64{}, nearby: map[string]int64{}}
	defer func() { stats = old }()
	mux := newPublicMux(rdb, prefix)
	post := func(ms int, longitude float64, want int) {
		t.Helper()
		body := fmt.Sprintf(`{"driverId":"%s","latitude":50.45,"longitude":%.2f,"observedAt":"2026-01-03T00:00:00.%03dZ"}`, driver, longitude, ms)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/locations/drivers/current", strings.NewReader(body)))
		if rec.Code != want {
			t.Fatalf("POST got HTTP %d: %s", rec.Code, rec.Body)
		}
	}
	for _, step := range []struct {
		ms        int
		lng, want float64
		wantMs    int64
	}{{1, 30.50, 30.50, 1}, {4, 30.52, 30.52, 4}, {2, 30.53, 30.52, 4}, {4, 30.54, 30.54, 4}} {
		post(step.ms, step.lng, 202)
		pos, err := rdb.GeoPos(ctx, geoKey, driver).Result()
		if err != nil || len(pos) != 1 || pos[0] == nil || math.Abs(pos[0].Longitude-step.want) > 0.00001 {
			t.Fatalf("readback: %v, %v", pos, err)
		}
		score, err := rdb.ZScore(ctx, lastSeenKey, driver).Result()
		if err != nil || int64(score) != 1767398400000+step.wantMs {
			t.Fatalf("score: %v, %v", score, err)
		}
	}
	// Wrong key type makes the Redis operation fail. This key belongs to this test.
	if err := rdb.Set(ctx, geoKey, "wrong-type", 0).Err(); err != nil {
		t.Fatal(err)
	}
	post(5, 30.56, 503)
	if stats.updates["ok"] != 4 || stats.updates["unavailable"] != 1 || stats.writes["applied"] != 3 || stats.writes["ignored_older"] != 1 {
		t.Fatal("unexpected per-outcome counters", metricsBody())
	}
}
