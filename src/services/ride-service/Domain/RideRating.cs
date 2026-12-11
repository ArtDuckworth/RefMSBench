namespace RefMSBench.RideService;

public sealed record RideRating(string RatingId, string RideId, string PassengerId, int Score, string? Comment);
