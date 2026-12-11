package main

import (
	"net/http"
	"strconv"
	"time"
)

func httpIDsFromRequest(r *http.Request) spanIDs {
	traceId, parent := parseTraceparent(r.Header.Get("traceparent"))
	return spanIDs{traceId: traceId, spanId: newSpanID(), parent: parent}
}

func finishHTTP(r *http.Request, route string, status int, ids spanIDs, started time.Time, corr string) {
	emitSpan(
		"HTTP "+r.Method+" "+route,
		spanKindServer,
		ids.traceId,
		ids.spanId,
		ids.parent,
		map[string]string{"http.status_code": strconv.Itoa(status)},
		started,
	)
	level := "info"
	errType := ""
	if status >= 500 {
		level = "error"
		errType = "status_" + strconv.Itoa(status)
	}
	logJSON(level, r.Method+" "+route+" "+strconv.Itoa(status), ids.traceId, ids.spanId, corr, route, errType)
}
