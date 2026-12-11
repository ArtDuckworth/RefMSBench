// Package nearby ranks fresh observations returned by the location index.
package nearby

import "sort"

type Candidate struct {
	ID                            string
	Latitude, Longitude, Distance float64
	Seen                          int64
}

func Rank(candidates []Candidate, cutoff int64, limit int) []Candidate {
	fresh := make([]Candidate, 0, len(candidates))
	for _, candidate := range candidates {
		if candidate.Seen > 0 && candidate.Seen >= cutoff {
			fresh = append(fresh, candidate)
		}
	}
	sort.Slice(fresh, func(i, j int) bool {
		if fresh[i].Distance == fresh[j].Distance {
			return fresh[i].ID < fresh[j].ID
		}
		return fresh[i].Distance < fresh[j].Distance
	})
	return fresh[:min(len(fresh), max(0, limit))]
}
