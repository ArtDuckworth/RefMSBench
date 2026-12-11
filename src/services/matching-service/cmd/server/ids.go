package main

import (
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"os"
)

// dnsNamespace is the RFC 4122 DNS namespace UUID. The RefMSBench root namespace
// is UUIDv5(dnsNamespace, "refmsbench.local") so that every language runtime can
// reconstruct it from well-known constants instead of a shared magic value.
var dnsNamespace = [16]byte{
	0x6b, 0xa7, 0xb8, 0x10, 0x9d, 0xad, 0x11, 0xd1,
	0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8,
}

var scenarioNamespace = buildScenarioNamespace()

func buildScenarioNamespace() [16]byte {
	root := uuidV5(dnsNamespace, "refmsbench.local")
	return uuidV5(root, fmt.Sprintf("%s:%s:%s:%s",
		getenv("TOPOLOGY_VERSION", "v1"),
		getenv("WORKLOAD_VERSION", "v1"),
		os.Getenv("SCENARIO_ID"),
		os.Getenv("SCENARIO_SEED"),
	))
}

const (
	uuidByteLength     = 16
	uuidVersionByte    = 6
	uuidVariantByte    = 8
	uuidVersionV5      = 0x50
	uuidVariantRFC4122 = 0x80
)

func uuidV5(ns [16]byte, name string) [16]byte {
	h := sha1.New()
	h.Write(ns[:])
	h.Write([]byte(name))
	sum := h.Sum(nil)
	var out [16]byte
	copy(out[:], sum[:uuidByteLength])
	out[uuidVersionByte] = (out[uuidVersionByte] & 0x0f) | uuidVersionV5
	out[uuidVariantByte] = (out[uuidVariantByte] & 0x3f) | uuidVariantRFC4122
	return out
}

// domainID derives a replayable domain identifier from the public workload contract:
// UUIDv5 over the scenario namespace, keyed by entity type plus a deterministic
// sequence. The sequence must never include run_id or wall-clock time, otherwise
// seeded replays diverge.
func domainID(entityType, sequence string) string {
	u := uuidV5(scenarioNamespace, entityType+":"+sequence)
	return hex.EncodeToString(u[:])
}

func newMessageID() string { return randomHex(uuidByteLength) }
