using RefMSBench.RideService;

namespace RefMSBench.RideService.Smoke;

class AllowingDownstream : RideDownstream
{
    public override Task<bool> PassengerAllowed(string passengerId, string traceId, string spanId, string? parent, string corr, string? runId = null, CancellationToken cancellationToken = default) =>
        Task.FromResult(true);

    public override Task<bool> FareValid(string fareEstimateId, string passengerId, string traceId, string spanId, string? parent, string? corr = null, string? runId = null, CancellationToken cancellationToken = default) =>
        Task.FromResult(true);

    public override Task<(int amountCents, string currency)?> FinalFare(Ride ride, DateTimeOffset completedAt, int distanceMeters, string traceId, string spanId, string? parent, string? corr = null, string? runId = null, CancellationToken cancellationToken = default) =>
        Task.FromResult<(int amountCents, string currency)?>((2680, "USD"));

    public override Task<(bool Authorized, string? AuthorizationId)> AuthorizeFinal(Ride ride, int amountCents, string currency, string traceId, string spanId, string? parent, string corr, string runId, CancellationToken cancellationToken = default) =>
        Task.FromResult((false, (string?)null));
}
