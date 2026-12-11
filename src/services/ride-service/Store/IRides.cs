namespace RefMSBench.RideService;

public interface IRides
{
    Task<bool> Insert(Ride ride, params OutboxDraft[] outbox);
    Task<Ride?> ById(string id);
    Task<Ride?> ApplyMatch(string rideId, string status, string? driverId, string? reservationId, params OutboxDraft[] outbox);
    Task<Ride?> Transition(string rideId, IReadOnlyCollection<string> from, Func<Ride, Ride> patch, params OutboxDraft[] outbox);
    Task<Ride?> ApplyPaymentResult(string rideId, string paymentStatus);
    Task<RideRating?> Rate(string rideId, string passengerId, int score, string? comment, string ratingId, params OutboxDraft[] outbox);
    Task<Ride?> ClaimComplete(string rideId);
    Task UnclaimComplete(string rideId, string claimToken);
    Task<Ride?> TransitionClaimed(string rideId, string claimToken, Func<Ride, Ride> patch, params OutboxDraft[] outbox);
    Task<IReadOnlyList<Ride>> List(int limit);
    Task<Ride?> ActiveByDriver(string driverId);
    Task<IReadOnlyList<OutboxDraft>> ClaimUnpublished(int limit);
    Task MarkPublished(string messageId);
}
