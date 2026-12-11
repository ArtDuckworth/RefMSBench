using RefMSBench.RideService;

namespace RefMSBench.RideService.Smoke;

static class IdContracts
{
    public static void Verify()
    {
        // RFC 4122 v5 vector. Go, C#, and the oracle must agree or seeded replay diverges.
        var dns = new byte[] { 0x6b, 0xa7, 0xb8, 0x10, 0x9d, 0xad, 0x11, 0xd1, 0x80, 0xb4, 0x00, 0xc0, 0x4f, 0xd4, 0x30, 0xc8 };
        Require(Convert.ToHexString(Ids.UuidV5(dns, "python.org")).ToLowerInvariant() == "886313e13b8a53729b900c9aee199e5d", "UUIDv5 does not match the RFC vector");
        Require(Ids.Ride("corr-a") == Ids.Ride("corr-a"), "ride id is not reproducible");
        Require(Ids.Ride("corr-a") != Ids.Ride("corr-b"), "ride id ignores the workflow sequence");
        Require(Ids.SpanId() != Ids.SpanId(), "span ids must be unique per emission");
    }

    static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }
}
