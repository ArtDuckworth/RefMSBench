package main

import (
	"context"
	"fmt"

	"google.golang.org/grpc/metadata"
)

func withMeta(ctx context.Context, traceId, spanId, corr, runID string) context.Context {
	md := metadata.Pairs("traceparent", fmt.Sprintf("00-%s-%s-01", traceId, spanId))
	if corr != "" {
		md.Append("correlation-id", corr)
	}
	if runID != "" {
		md.Append("refmsbench-run-id", runID)
	}
	return metadata.NewOutgoingContext(ctx, md)
}
