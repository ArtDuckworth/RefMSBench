package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"sync"
	"syscall"
	"time"
)

type otlpJob struct {
	url     string
	payload []byte
}
type otlpExporter struct {
	mu       sync.Mutex
	pending  int
	closing  bool
	capacity int
	queue    chan otlpJob
	done     chan struct{}
	cancel   context.CancelFunc
	ctx      context.Context
	client   *http.Client
	failure  func(string)
}

func newOtlpExporter(capacity, concurrency int, timeout time.Duration, failure func(string)) *otlpExporter {
	if capacity < 1 || concurrency < 1 {
		panic("OTLP capacity and concurrency must be positive")
	}
	ctx, cancel := context.WithCancel(context.Background())
	client := &http.Client{
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	e := &otlpExporter{
		capacity: capacity, queue: make(chan otlpJob, capacity), done: make(chan struct{}),
		ctx: ctx, cancel: cancel, client: client, failure: failure,
	}
	var workers sync.WaitGroup
	for i := 0; i < concurrency; i++ {
		workers.Add(1)
		go func() { defer workers.Done(); e.work() }()
	}
	go func() { workers.Wait(); close(e.done) }()
	return e
}

func (e *otlpExporter) send(url string, payload []byte) {
	e.mu.Lock()
	reason := ""
	if e.closing {
		reason = "shutdown"
	} else if e.pending >= e.capacity {
		reason = "queue_full"
	} else {
		e.pending++
		e.queue <- otlpJob{url, payload}
	}
	e.mu.Unlock()
	if reason != "" {
		e.failure(reason)
	}
}

func (e *otlpExporter) pendingCount() int { e.mu.Lock(); defer e.mu.Unlock(); return e.pending }
func (e *otlpExporter) flush(budget time.Duration) bool {
	e.mu.Lock()
	if !e.closing {
		e.closing = true
		close(e.queue)
	}
	e.mu.Unlock()
	timer := time.NewTimer(budget)
	defer timer.Stop()
	select {
	case <-e.done:
		return true
	case <-timer.C:
		e.cancel()
	}
	select {
	case <-e.done:
		return true
	case <-time.After(time.Second):
		return false
	}
}
func (e *otlpExporter) work() {
	for job := range e.queue {
		if e.ctx.Err() != nil {
			e.failure("shutdown")
		} else {
			e.transmit(job)
		}
		e.mu.Lock()
		e.pending--
		e.mu.Unlock()
	}
}
func (e *otlpExporter) transmit(job otlpJob) {
	for attempt := 0; ; attempt++ {
		reason, retry := e.attempt(job)
		if reason == "" {
			return
		}
		if e.ctx.Err() != nil {
			e.failure("shutdown")
			return
		}
		if !retry || attempt == 2 {
			e.failure(reason)
			return
		}
		select {
		case <-time.After(50 * time.Millisecond * time.Duration(1<<attempt)):
		case <-e.ctx.Done():
			e.failure("shutdown")
			return
		}
	}
}

func (e *otlpExporter) attempt(job otlpJob) (reason string, retry bool) {
	req, err := http.NewRequestWithContext(e.ctx, http.MethodPost, job.url, bytes.NewReader(job.payload))
	if err != nil {
		return "invalid_endpoint", false
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := e.client.Do(req)
	if err != nil {
		return "transport", true
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		switch res.StatusCode {
		case 408, 429, 502, 503, 504:
			retry = true
		}
		return fmt.Sprintf("status_%d", res.StatusCode), retry
	}
	const maxResponseBytes = 65536
	body, err := io.ReadAll(io.LimitReader(res.Body, maxResponseBytes+1))
	if err != nil || len(body) > maxResponseBytes {
		return "invalid_response", false
	}
	return otlpResponseFailure(body), false
}

func otlpResponseFailure(body []byte) string {
	var root map[string]json.RawMessage
	if json.Unmarshal(body, &root) != nil || root == nil {
		return "invalid_response"
	}
	raw, ok := root["partialSuccess"]
	if !ok {
		return ""
	}
	var partial map[string]json.RawMessage
	if json.Unmarshal(raw, &partial) != nil || partial == nil {
		return "invalid_response"
	}
	raw, ok = partial["rejectedSpans"]
	if !ok {
		return ""
	}
	var text string
	if len(raw) > 0 && raw[0] == '"' {
		if json.Unmarshal(raw, &text) != nil {
			return "invalid_response"
		}
		raw = []byte(text)
	}
	rejected, err := strconv.ParseUint(string(raw), 10, 63)
	if err != nil {
		return "invalid_response"
	}
	if rejected > 0 {
		return "partial_success"
	}
	return ""
}

func installOtlpShutdown(exporter *otlpExporter) {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT)
	go func() { <-signals; exporter.flush(2 * time.Second); os.Exit(0) }()
}
