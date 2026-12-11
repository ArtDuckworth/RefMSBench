namespace RefMSBench.FareService;

public static class Quotes
{
    public static string NewId(string sequence) => Ids.Fare(sequence);

    public static FareEstimate Create(string id, string passengerId, double pickupLat, double pickupLng,
        double destLat, double destLng, int discountBps, DateTimeOffset created)
    {
        var (cents, eta) = Estimate(pickupLat, pickupLng, destLat, destLng);
        return new FareEstimate(id, passengerId, pickupLat, pickupLng, destLat, destLng,
            Promo.Apply(cents, discountBps), FarePolicy.Currency, eta, created, created.AddMinutes(FarePolicy.EstimateTtlMinutes));
    }

    public static (int cents, int eta) Estimate(double lat1, double lon1, double lat2, double lon2)
    {
        var d = HaversineKm(lat1, lon1, lat2, lon2);
        return (
            FarePolicy.BaseFareCents + (int)Math.Round(d * FarePolicy.CentsPerKilometer),
            FarePolicy.EtaBaseSeconds + (int)Math.Round(d * FarePolicy.EtaSecondsPerKilometer));
    }

    // Final fare is the accepted estimate plus integer distance and duration
    // surcharges from versioned fixture policy — no wall-clock or map API.
    public static (int cents, string currency) Final(FareEstimate? estimate, long distanceMeters, long startedAtEpochMs, long completedAtEpochMs)
    {
        var baseCents = estimate?.AmountCents ?? FarePolicy.BaseFareCents;
        // Widen before subtraction and rounding: int64 wire inputs must never
        // wrap into a plausible positive or negative charge.
        var durationMin = Math.Max(0m, ((decimal)completedAtEpochMs - startedAtEpochMs) / FarePolicy.MillisecondsPerMinute);
        var extra = Math.Round(Math.Max(0, distanceMeters) / (decimal)FarePolicy.MetersPerSurchargeCent)
                    + Math.Round(durationMin * FarePolicy.CentsPerMinute);
        return (checked((int)(baseCents + extra)), estimate?.Currency ?? FarePolicy.Currency);
    }

    static double HaversineKm(double lat1, double lon1, double lat2, double lon2)
    {
        var dLat = Rad(lat2 - lat1);
        var dLon = Rad(lon2 - lon1);
        var a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2) +
                Math.Cos(Rad(lat1)) * Math.Cos(Rad(lat2)) * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        a = Math.Clamp(a, 0, 1);
        return FarePolicy.EarthRadiusKm * 2 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }

    static double Rad(double d) => d * Math.PI / FarePolicy.DegreesInHalfCircle;
}
