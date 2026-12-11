namespace RefMSBench.FareService;

public static class FarePolicy
{
    public const int BaseFareCents = 250;
    public const int CentsPerKilometer = 150;
    public const int EtaBaseSeconds = 60;
    public const int EtaSecondsPerKilometer = 180;
    public const int MetersPerSurchargeCent = 100;
    public const int CentsPerMinute = 25;
    public const int EstimateTtlMinutes = 5;
    public const int MillisecondsPerMinute = 60_000;
    public const string Currency = "USD";
    public const double EarthRadiusKm = 6371;
    public const double DegreesInHalfCircle = 180;
}
