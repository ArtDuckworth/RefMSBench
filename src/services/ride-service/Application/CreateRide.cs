using TraceIds = (string traceId, string spanId, string? parent, long startMs);

namespace RefMSBench.RideService;

public enum CreationFailure { None, PassengerForbidden, PassengerUnavailable, InvalidFare, FareUnavailable, Conflict }
public sealed record CreationRequest(string PassengerId, string FareEstimateId, string PaymentMethodId,
    double PickupLat, double PickupLng, double DestinationLat, double DestinationLng);
public sealed record CreationContext(TraceIds Trace, string CorrelationId, string RunId);
public sealed record CreationResult(Ride? Ride, CreationFailure Failure = CreationFailure.None);

// Validates downstream eligibility and atomically persists the ride and its match draft.
public sealed class CreateRide(IRides rides, RideDownstream downstream)
{
    const int DefaultSearchRadiusMeters = 3000;

    public async Task<CreationResult> Execute(CreationRequest request, CreationContext context)
    {
        var failure = await CheckEligibility(request, context);
        if (failure != CreationFailure.None) return new(null, failure);
        var ride = new Ride(Ids.Ride(context.CorrelationId), request.PassengerId, request.FareEstimateId,
            request.PaymentMethodId, request.PickupLat, request.PickupLng, request.DestinationLat,
            request.DestinationLng, "requested", "not_started", null, null, CreatedAt: DateTimeOffset.UtcNow);
        var commandId = Ids.MatchCommand(context.CorrelationId);
        var draft = RideMessages.MatchDraft(new
        {
            commandId, rideId = ride.RideId, passengerId = request.PassengerId,
            pickupLatitude = request.PickupLat, pickupLongitude = request.PickupLng,
            searchRadiusMeters = DefaultSearchRadiusMeters
        }, commandId, context.Trace.traceId, context.Trace.spanId, context.CorrelationId, context.RunId);
        return await rides.Insert(ride, draft) ? new(ride) : new(null, CreationFailure.Conflict);
    }

    async Task<CreationFailure> CheckEligibility(CreationRequest request, CreationContext context)
    {
        var ids = context.Trace;
        try
        {
            if (!await downstream.PassengerAllowed(request.PassengerId, ids.traceId, Ids.SpanId(), ids.spanId, context.CorrelationId, context.RunId))
                return CreationFailure.PassengerForbidden;
        }
        catch (DownstreamUnavailableException) { return CreationFailure.PassengerUnavailable; }
        try
        {
            if (!await downstream.FareValid(request.FareEstimateId, request.PassengerId, ids.traceId, Ids.SpanId(), ids.spanId, context.CorrelationId, context.RunId))
                return CreationFailure.InvalidFare;
        }
        catch (DownstreamUnavailableException) { return CreationFailure.FareUnavailable; }
        return CreationFailure.None;
    }
}
