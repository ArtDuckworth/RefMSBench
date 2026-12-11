using System.Security.Cryptography;
using System.Text;

namespace RefMSBench.RideService;

public static class Ids
{
    // RFC 4122 DNS namespace UUID. The RefMSBench root namespace is
    // UUIDv5(DnsNamespace, "refmsbench.local") so every language runtime can
    // reconstruct it from well-known constants instead of a shared magic value.
    static readonly byte[] DnsNamespace =
    {
        0x6b, 0xa7, 0xb8, 0x10, 0x9d, 0xad, 0x11, 0xd1,
        0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8
    };

    static readonly byte[] ScenarioNamespace = BuildScenarioNamespace();

    public static string Ride(string sequence) => "ride_" + Derive("ride", sequence);

    public static string MatchCommand(string sequence) => "cmd_match_" + Derive("match-command", sequence);

    public static string AcceptedEvent(string sequence) => "evt_" + Derive("ride-accepted", sequence);

    public static string LifecycleEvent(string eventType, string sequence) => "evt_" + Derive(eventType, sequence);

    public static string PaymentCommand(string sequence) => "cmd_pay_" + Derive("payment-confirm", sequence);

    public static string Rating(string sequence) => "rate_" + Derive("ride-rating", sequence);

    // Derives a replayable domain identifier from the public workload contract: UUIDv5
    // over the scenario namespace, keyed by entity type plus a deterministic
    // sequence. The sequence must never include run_id or wall-clock time,
    // otherwise seeded replays diverge.
    public static string Derive(string entityType, string sequence) =>
        Convert.ToHexString(UuidV5(ScenarioNamespace, $"{entityType}:{sequence}")).ToLowerInvariant();

    // Span and message identifiers are execution metadata, not domain state, so
    // they must be unique per emission rather than reproducible across runs.
    public static string SpanId() => RandomHex(SpanIdBytes);

    public static string TraceId() => RandomHex(TraceIdBytes);

    public static string MessageId() => RandomHex(TraceIdBytes);

    const int UuidByteLength = 16;
    const int SpanIdBytes = 8;
    const int TraceIdBytes = 16;
    const int UuidVersionByte = 6;
    const int UuidVariantByte = 8;
    const byte UuidVersionV5 = 0x50;
    const byte UuidVariantRfc4122 = 0x80;

    static string RandomHex(int byteCount) =>
        Convert.ToHexString(RandomNumberGenerator.GetBytes(byteCount)).ToLowerInvariant();

    static byte[] BuildScenarioNamespace()
    {
        var root = UuidV5(DnsNamespace, "refmsbench.local");
        var topology = Environment.GetEnvironmentVariable("TOPOLOGY_VERSION");
        var workload = Environment.GetEnvironmentVariable("WORKLOAD_VERSION");
        var scenario = Environment.GetEnvironmentVariable("SCENARIO_ID") ?? "";
        var seed = Environment.GetEnvironmentVariable("SCENARIO_SEED") ?? "";
        if (string.IsNullOrEmpty(topology)) topology = "v1";
        if (string.IsNullOrEmpty(workload)) workload = "v1";
        return UuidV5(root, $"{topology}:{workload}:{scenario}:{seed}");
    }

    public static byte[] UuidV5(byte[] namespaceBytes, string name)
    {
        var nameBytes = Encoding.UTF8.GetBytes(name);
        var input = new byte[namespaceBytes.Length + nameBytes.Length];
        Buffer.BlockCopy(namespaceBytes, 0, input, 0, namespaceBytes.Length);
        Buffer.BlockCopy(nameBytes, 0, input, namespaceBytes.Length, nameBytes.Length);
        var hash = SHA1.HashData(input);
        var uuid = new byte[UuidByteLength];
        Buffer.BlockCopy(hash, 0, uuid, 0, UuidByteLength);
        uuid[UuidVersionByte] = (byte)((uuid[UuidVersionByte] & 0x0f) | UuidVersionV5);
        uuid[UuidVariantByte] = (byte)((uuid[UuidVariantByte] & 0x3f) | UuidVariantRfc4122);
        return uuid;
    }
}
