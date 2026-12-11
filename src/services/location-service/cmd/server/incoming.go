package main

import (
	"context"

	"google.golang.org/grpc/metadata"
)

type spanIDs struct {
	traceId, spanId, parent string
}

func spanFromIncoming(ctx context.Context) spanIDs {
	tp := incomingValue(ctx, "traceparent")
	traceId, parent := parseTraceparent(tp)
	return spanIDs{traceId: traceId, spanId: newSpanID(), parent: parent}
}

func incomingValue(ctx context.Context, key string) string {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return ""
	}
	vals := md.Get(key)
	if len(vals) == 0 {
		return ""
	}
	return vals[0]
}
