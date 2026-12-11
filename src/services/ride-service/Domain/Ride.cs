namespace RefMSBench.RideService;

public sealed record Ride(
    string RideId,
    string PassengerId,
    string FareEstimateId,
    string PaymentMethodId,
    double PickupLat,
    double PickupLng,
    double DestLat,
    double DestLng,
    string Status,
    string PaymentStatus,
    string? DriverId,
    string? ReservationId,
    string? PaymentAuthorizationId = null,
    DateTimeOffset? StartedAt = null,
    int? FinalAmountCents = null,
    string? FinalCurrency = null,
    DateTimeOffset? CreatedAt = null,
    string? CompleteClaimToken = null);
