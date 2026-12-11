package main

import (
	"context"
	"os"
	"testing"

	driverpb "github.com/refmsbench/matching-service/driverpb"
	locationpb "github.com/refmsbench/matching-service/locationpb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type uncertainReservationDriver struct {
	driverpb.DriverServiceClient
	t                                                      *testing.T
	engine                                                 *engine
	reservedDriver, reservedID, releasedDriver, releasedID string
}

func (d *uncertainReservationDriver) ReserveDriver(ctx context.Context, req *driverpb.ReserveDriverRequest, opts ...grpc.CallOption) (*driverpb.ReserveDriverResponse, error) {
	phase, err := loadMatchPhase(context.Background(), d.engine.rdb, d.engine.workflowPrefix, req.RideId)
	if err != nil || phase == nil || phase.Phase != "reserving" || phase.DriverID != req.DriverId || phase.ResID != req.ReservationId {
		d.t.Fatalf("reservation RPC started without durable recovery identity: %+v err=%v", phase, err)
	}
	d.reservedDriver, d.reservedID = req.DriverId, req.ReservationId
	// Simulate a committed reservation whose network response was lost.
	return nil, status.Error(codes.Unavailable, "response lost after commit")
}

func (d *uncertainReservationDriver) ReleaseDriver(ctx context.Context, req *driverpb.ReleaseDriverRequest, opts ...grpc.CallOption) (*driverpb.ReleaseDriverResponse, error) {
	d.releasedDriver, d.releasedID = req.DriverId, req.ReservationId
	return &driverpb.ReleaseDriverResponse{Released: true}, nil
}

func TestReservationIntentRecoversLostRPCResponse(t *testing.T) {
	raw := os.Getenv("RECOVERY_REDIS_URL")
	if raw == "" {
		t.Skip("requires isolated Redis")
	}
	rdb := newRedisClient(raw)
	defer rdb.Close()
	prefix := "reservation-recovery:" + newMessageID() + ":"
	e := &engine{rdb: rdb, workflowPrefix: prefix, lockPrefix: prefix + "lock:"}
	driver := &uncertainReservationDriver{t: t, engine: e}
	e.drv = driver
	cmd := matchCmd{CommandID: "command", RideID: "ride"}
	seq := 0
	_, err := e.offerCandidate(context.Background(), cmd, &locationpb.NearbyDriver{DriverId: "original-driver"}, &seq, map[string]struct{}{}, "11111111111111111111111111111111", "2222222222222222", "correlation", "run")
	if status.Code(err) != codes.Unavailable {
		t.Fatalf("expected lost response, got %v", err)
	}
	// A fresh engine has no local state; recovery must use the saved identity,
	// regardless of which driver a new nearby query would return.
	restarted := &engine{rdb: rdb, workflowPrefix: prefix, lockPrefix: e.lockPrefix, drv: driver}
	phase, done, err := restarted.recoverPhase(context.Background(), cmd, "11111111111111111111111111111111", "2222222222222222", "correlation", "run")
	if err != nil || done || phase == nil || phase.Phase != "searching" || phase.OfferSeq != 0 {
		t.Fatalf("failed recovery: %+v done=%t err=%v", phase, done, err)
	}
	if driver.releasedDriver != driver.reservedDriver || driver.releasedID != driver.reservedID || driver.releasedID == "" {
		t.Fatal("recovery did not release the exact uncertain reservation")
	}
	clearMatchPhase(context.Background(), rdb, prefix, cmd.RideID)
}
