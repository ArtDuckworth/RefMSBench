namespace RefMSBench.FareService;

public sealed record FareEstimate(
    string FareEstimateId,
    string PassengerId,
    double PickupLat,
    double PickupLng,
    double DestLat,
    double DestLng,
    int AmountCents,
    string Currency,
    int EstimatedEtaSeconds,
    DateTimeOffset CreatedAt,
    DateTimeOffset ExpiresAt);
