namespace RefMSBench.RideService.Smoke;

sealed class DenyingPassenger : AllowingDownstream
{
    public override Task<bool> PassengerAllowed(string passengerId, string traceId, string spanId, string? parent, string corr, string? runId = null, CancellationToken cancellationToken = default) =>
        Task.FromResult(false);
}
