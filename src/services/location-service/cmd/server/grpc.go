package main

import (
	"context"
	"math"
	"net"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/refmsbench/location-service/internal/nearby"
	pb "github.com/refmsbench/location-service/locationpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/health"
	healthgrpc "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/status"
)

// staleAfter is the domain-time window after which a driver position no longer
// makes the driver a match candidate.
const (
	staleAfter                = 60 * time.Second
	lastSeenKey               = "zset:drivers:last-seen"
	defaultNearbyLimit        = 20
	defaultSearchRadiusMeters = 3000
	geoSearchOverfetch        = 4
)

type grpcAPI struct {
	pb.UnimplementedLocationServiceServer
	rdb    *redis.Client
	prefix string
}

func (g *grpcAPI) FindNearbyDrivers(ctx context.Context, req *pb.FindNearbyDriversRequest) (response *pb.FindNearbyDriversResponse, rpcErr error) {
	ids := spanFromIncoming(ctx)
	started := time.Now()
	defer func() {
		emitSpan("gRPC refmsbench.location.v1.LocationService/FindNearbyDrivers", spanKindServer, ids.traceId, ids.spanId, ids.parent, grpcAttributes(rpcErr), started)
	}()
	ctx = contextWithSpan(ctx, ids.traceId, ids.spanId)
	logJSON("info", "FindNearbyDrivers", ids.traceId, ids.spanId, incomingValue(ctx, "correlation-id"), "location.nearby", "")

	if !inServiceArea(req.GetLatitude(), req.GetLongitude()) || math.IsNaN(req.GetRadiusMeters()) || math.IsInf(req.GetRadiusMeters(), 0) {
		return nil, status.Error(codes.InvalidArgument, "invalid search coordinates or radius")
	}
	limit := int(req.GetLimit())
	if limit <= 0 {
		limit = defaultNearbyLimit
	}
	radius := req.GetRadiusMeters()
	if radius <= 0 {
		radius = defaultSearchRadiusMeters
	}
	geoKey := g.prefix + "active"
	// Prune before applying Redis COUNT: stale nearest drivers must not hide
	// fresh drivers beyond the candidate window.
	cutoff, err := freshnessCutoff(ctx, g.rdb)
	if err == nil {
		err = pruneStale(ctx, g.rdb, geoKey, cutoff)
	}
	if err != nil {
		noteNearby("unavailable")
		return nil, status.Error(codes.Unavailable, "driver freshness index unavailable")
	}
	searchStart := time.Now()
	locs, err := g.rdb.GeoSearchLocation(ctx, geoKey, &redis.GeoSearchLocationQuery{
		GeoSearchQuery: redis.GeoSearchQuery{
			Longitude:  req.GetLongitude(),
			Latitude:   req.GetLatitude(),
			Radius:     radius,
			RadiusUnit: "m",
			Count:      limit * geoSearchOverfetch,
			Sort:       "ASC",
		},
		WithDist:  true,
		WithCoord: true,
	}).Result()
	if err != nil {
		emitStore("Redis geo_search", "error", searchStart, ids.traceId, ids.spanId)
		noteNearby("unavailable")
		return nil, status.Error(codes.Unavailable, "driver geo index unavailable")
	}
	emitStore("Redis geo_search", "ok", searchStart, ids.traceId, ids.spanId)
	idsSeen := make([]string, 0, len(locs))
	for _, loc := range locs {
		idsSeen = append(idsSeen, loc.Name)
	}
	lastSeen, err := lastSeenScores(ctx, g.rdb, idsSeen)
	if err != nil {
		noteNearby("unavailable")
		return nil, status.Error(codes.Unavailable, "driver freshness index unavailable")
	}
	candidates := make([]nearby.Candidate, 0, len(locs))
	for _, loc := range locs {
		candidates = append(candidates, nearby.Candidate{ID: loc.Name, Latitude: loc.Latitude,
			Longitude: loc.Longitude, Distance: loc.Dist, Seen: lastSeen[loc.Name]})
	}
	out := &pb.FindNearbyDriversResponse{}
	for _, c := range nearby.Rank(candidates, cutoff, limit) {
		out.Drivers = append(out.Drivers, &pb.NearbyDriver{
			DriverId: c.ID, Latitude: c.Latitude, Longitude: c.Longitude,
			DistanceMeters: c.Distance, LastSeenEpochMs: c.Seen,
		})
	}
	noteNearby("ok")
	return out, nil
}

func serveGRPC(addr string, rdb *redis.Client, prefix string) error {
	lis, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	s := grpc.NewServer()
	pb.RegisterLocationServiceServer(s, &grpcAPI{rdb: rdb, prefix: prefix})
	hs := health.NewServer()
	hs.SetServingStatus("", healthgrpc.HealthCheckResponse_SERVING)
	healthgrpc.RegisterHealthServer(s, hs)
	return s.Serve(lis)
}
