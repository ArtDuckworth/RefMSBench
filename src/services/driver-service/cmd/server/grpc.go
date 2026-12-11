package main

import (
	"context"
	"net"
	"time"

	pb "github.com/refmsbench/driver-service/driverpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/health"
	healthgrpc "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/status"
)

type grpcAPI struct {
	pb.UnimplementedDriverServiceServer
	store *Store
}

func (g *grpcAPI) ReserveDriver(ctx context.Context, req *pb.ReserveDriverRequest) (response *pb.ReserveDriverResponse, rpcErr error) {
	ids := spanFromIncoming(ctx)
	started := time.Now()
	defer func() {
		emitSpan("gRPC refmsbench.driver.v1.DriverService/ReserveDriver", spanKindServer, ids.traceId, ids.spanId, ids.parent, grpcAttributes(rpcErr), started)
	}()
	ctx = contextWithSpan(ctx, ids.traceId, ids.spanId)
	logJSON("info", "ReserveDriver", ids.traceId, ids.spanId, incomingValue(ctx, "correlation-id"), "driver.reserve", "")
	ok, reason, found := g.store.Reserve(ctx, req.GetDriverId(), req.GetRideId(), req.GetReservationId())
	if !found {
		noteReservation("not_found", "")
		return nil, status.Error(codes.NotFound, "driver not found")
	}
	if !ok && reason == "PERSIST_FAILED" {
		noteReservation("rejected", reason)
		return nil, status.Error(codes.Unavailable, "driver store unavailable")
	}
	if ok {
		noteReservation("reserved", reason)
	} else {
		noteReservation("rejected", reason)
	}
	return &pb.ReserveDriverResponse{Reserved: ok, Reason: reason}, nil
}

func (g *grpcAPI) ReleaseDriver(ctx context.Context, req *pb.ReleaseDriverRequest) (response *pb.ReleaseDriverResponse, rpcErr error) {
	ids := spanFromIncoming(ctx)
	started := time.Now()
	defer func() {
		emitSpan("gRPC refmsbench.driver.v1.DriverService/ReleaseDriver", spanKindServer, ids.traceId, ids.spanId, ids.parent, grpcAttributes(rpcErr), started)
	}()
	ctx = contextWithSpan(ctx, ids.traceId, ids.spanId)
	ok, found, persistFailed := g.store.Release(ctx, req.GetDriverId(), req.GetReservationId())
	if persistFailed {
		return nil, status.Error(codes.Unavailable, "driver store unavailable")
	}
	if !found {
		return nil, status.Error(codes.NotFound, "driver not found")
	}
	return &pb.ReleaseDriverResponse{Released: ok}, nil
}

func (g *grpcAPI) StartDriverRide(ctx context.Context, req *pb.StartDriverRideRequest) (response *pb.StartDriverRideResponse, rpcErr error) {
	ids := spanFromIncoming(ctx)
	started := time.Now()
	defer func() {
		emitSpan("gRPC refmsbench.driver.v1.DriverService/StartDriverRide", spanKindServer, ids.traceId, ids.spanId, ids.parent, grpcAttributes(rpcErr), started)
	}()
	ctx = contextWithSpan(ctx, ids.traceId, ids.spanId)
	ok, reason, found := g.store.Start(ctx, req.GetDriverId(), req.GetRideId(), req.GetReservationId())
	if !found {
		return nil, status.Error(codes.NotFound, "driver not found")
	}
	if !ok && reason == "PERSIST_FAILED" {
		return nil, status.Error(codes.Unavailable, "driver store unavailable")
	}
	return &pb.StartDriverRideResponse{Started: ok, Reason: reason}, nil
}

func (g *grpcAPI) GetDriverAvailability(ctx context.Context, req *pb.GetDriverAvailabilityRequest) (response *pb.GetDriverAvailabilityResponse, rpcErr error) {
	ids := spanFromIncoming(ctx)
	started := time.Now()
	defer func() {
		emitSpan("gRPC refmsbench.driver.v1.DriverService/GetDriverAvailability", spanKindServer, ids.traceId, ids.spanId, ids.parent, grpcAttributes(rpcErr), started)
	}()
	ctx = contextWithSpan(ctx, ids.traceId, ids.spanId)
	d := g.store.Get(req.GetDriverId())
	if d == nil {
		return nil, status.Error(codes.NotFound, "driver not found")
	}
	return &pb.GetDriverAvailabilityResponse{DriverId: d.ID, Status: d.Status}, nil
}

func newGRPCServer(store *Store) *grpc.Server {
	s := grpc.NewServer()
	pb.RegisterDriverServiceServer(s, &grpcAPI{store: store})
	hs := health.NewServer()
	hs.SetServingStatus("", healthgrpc.HealthCheckResponse_SERVING)
	healthgrpc.RegisterHealthServer(s, hs)
	return s
}

func serveGRPC(addr string, store *Store) error {
	lis, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	return newGRPCServer(store).Serve(lis)
}
