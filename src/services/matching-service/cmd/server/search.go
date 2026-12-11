package main

import (
	"context"
	locationpb "github.com/refmsbench/matching-service/locationpb"
	"log"
	"sort"
	"time"
)

func (e *engine) searchCandidates(ctx context.Context, cmd matchCmd, phase *matchPhase, deadline time.Time, traceId, spanId, corr, runID string) error {

	gChild := newSpanID()
	gStart := time.Now()
	nearby, err := e.loc.FindNearbyDrivers(withMeta(ctx, traceId, gChild, corr, runID), &locationpb.FindNearbyDriversRequest{
		Latitude:     cmd.PickupLatitude,
		Longitude:    cmd.PickupLongitude,
		RadiusMeters: cmd.SearchRadiusMeters,
		Limit:        nearbyDriverLimit,
	})
	emitSpan("gRPC refmsbench.location.v1.LocationService/FindNearbyDrivers", spanKindClient, traceId, gChild, spanId, grpcClientAttributes(e.locHost, err), gStart)
	if err != nil {
		// A GEO lookup failure is infrastructure, not a domain outcome, so retry
		// rather than reporting it as "no drivers nearby".
		log.Printf("find nearby drivers ride=%s: %v", cmd.RideID, err)
		redisRelease(ctx, e.rdb, e.workflowPrefix, cmd.RideID, cmd.CommandID)
		return err
	}
	if nearby == nil || len(nearby.GetDrivers()) == 0 {
		observeCandidates("no_match", 0)
		return e.finish(cmd, "no_match", "", "", "no_candidates", traceId, spanId, corr, runID)
	}
	cands := nearby.GetDrivers()
	sort.Slice(cands, func(i, j int) bool {
		if cands[i].DistanceMeters != cands[j].DistanceMeters {
			return cands[i].DistanceMeters < cands[j].DistanceMeters
		}
		return cands[i].DriverId < cands[j].DriverId
	})
	observeCandidates("search", len(cands))
	return e.tryCandidates(ctx, cmd, phase, cands, deadline, traceId, spanId, corr, runID)
}

func (e *engine) tryCandidates(ctx context.Context, cmd matchCmd, phase *matchPhase, cands []*locationpb.NearbyDriver, deadline time.Time, traceId, spanId, corr, runID string) error {
	tried := map[string]struct{}{}
	offerSeq := 0
	if phase != nil {
		offerSeq = phase.OfferSeq
		for _, id := range phase.Tried {
			tried[id] = struct{}{}
		}
	}
	// The offer sequence is counted per workflow, not per candidate. Concurrent
	// workflows contend for the nearest driver, so which driver a workflow ends up
	// offering to is load dependent; keying on the offer ordinal keeps the seeded
	// outcome sequence reproducible regardless of who won that race.
	timedOut := false
	for _, c := range cands {
		if _, skip := tried[c.DriverId]; skip {
			continue
		}
		if time.Now().After(deadline) {
			timedOut = true
			break
		}
		done, err := e.offerCandidate(ctx, cmd, c, &offerSeq, tried, traceId, spanId, corr, runID)
		if err != nil {
			return err
		}
		if done {
			return nil
		}
	}
	return e.finish(cmd, "no_match", "", "", noMatchReason(timedOut), traceId, spanId, corr, runID)
}
