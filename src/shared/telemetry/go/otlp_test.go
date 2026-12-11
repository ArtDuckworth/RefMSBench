package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type failures struct {
	mu     sync.Mutex
	values []string
}

func (f *failures) add(value string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.values = append(f.values, value)
}
func (f *failures) count(value string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, v := range f.values {
		if v == value {
			n++
		}
	}
	return n
}

func TestOtlpResponses(t *testing.T) {
	data, err := os.ReadFile("../tests/responses.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, Body, Failure string
		Statuses            []int
		Padding             int
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			var calls atomic.Int32
			f := &failures{}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				index := min(int(calls.Add(1))-1, len(tc.Statuses)-1)
				w.WriteHeader(tc.Statuses[index])
				w.Write([]byte(tc.Body + strings.Repeat(" ", tc.Padding)))
			}))
			defer server.Close()
			exporter := newOtlpExporter(2, 1, time.Second, f.add)
			exporter.send(server.URL, []byte("{}"))
			if !exporter.flush(2 * time.Second) {
				t.Fatal("did not drain")
			}
			var expected []string
			if tc.Failure != "" {
				expected = []string{tc.Failure}
			}
			if int(calls.Load()) != len(tc.Statuses) || !slices.Equal(f.values, expected) {
				t.Fatalf("calls=%d failures=%v, want %d %v", calls.Load(), f.values, len(tc.Statuses), expected)
			}
		})
	}
}
func TestOtlpBoundedShutdown(t *testing.T) {
	f := &failures{}
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	defer func() { close(release); server.Close() }()
	exporter := newOtlpExporter(2, 1, time.Second, f.add)
	for i := 0; i < 10; i++ {
		exporter.send(server.URL, []byte(`{}`))
	}
	if exporter.pendingCount() != 2 || f.count("queue_full") != 8 {
		t.Fatal("pending limit was exceeded")
	}
	if !exporter.flush(20 * time.Millisecond) {
		t.Fatal("did not cancel outstanding work")
	}
	if exporter.pendingCount() != 0 || f.count("shutdown") != 2 {
		t.Fatalf("shutdown losses not accounted: %v", f.values)
	}
	exporter.send(server.URL, []byte(`{}`))
	if f.count("shutdown") != 3 {
		t.Fatal("late send not counted")
	}
}
