package nearby

import "testing"

func TestRankFiltersBeforeLimitingAndKeepsInputOrder(t *testing.T) {
	input := []Candidate{{ID: "unknown"}, {ID: "stale", Seen: 10},
		{ID: "b", Seen: 20, Distance: 3}, {ID: "a", Seen: 30, Distance: 3}}
	got := Rank(input, 20, 1)
	if len(got) != 1 || got[0].ID != "a" || input[0].ID != "unknown" {
		t.Fatalf("ranked %v from %v", got, input)
	}
	if got := Rank(input[:1], 0, 1); len(got) != 0 {
		t.Fatalf("included unseen driver: %v", got)
	}
}
