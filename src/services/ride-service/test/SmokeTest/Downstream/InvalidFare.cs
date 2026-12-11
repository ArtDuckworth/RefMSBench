namespace RefMSBench.RideService.Smoke;

sealed class InvalidFare : AllowingDownstream
{
    public override Task<bool> FareValid(string fareEstimateId, string passengerId, string traceId, string spanId, string? parent, string? corr = null, string? runId = null, CancellationToken cancellationToken = default) =>
        Task.FromResult(false);
}
