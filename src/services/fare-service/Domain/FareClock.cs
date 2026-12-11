namespace RefMSBench.FareService;

public static class FareClock
{
    public static DateTimeOffset Now()
    {
        var raw = Environment.GetEnvironmentVariable("DOMAIN_START_AT");
        return DateTimeOffset.TryParse(raw, out var t) ? t : DateTimeOffset.UtcNow;
    }
}
