using RefMSBench.RideService;

namespace RefMSBench.RideService.Smoke;

sealed class UnavailableFare : AllowingDownstream
{
    public override Task<bool> FareValid(string fareEstimateId, string passengerId, string traceId, string spanId, string? parent, string? corr = null, string? runId = null, CancellationToken cancellationToken = default) =>
        throw new DownstreamUnavailableException();
}
