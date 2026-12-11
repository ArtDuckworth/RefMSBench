namespace RefMSBench.FareService;

public static class FareResolve
{
    public static bool ValidForPassenger(FareEstimate fare, string passengerId, DateTimeOffset now) =>
        !string.IsNullOrEmpty(passengerId)
        && fare.PassengerId == passengerId
        && fare.ExpiresAt >= now;
}
