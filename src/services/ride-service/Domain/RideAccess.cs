namespace RefMSBench.RideService;

/// Resource-level ride authorization. The gateway forwards the verified JWT
/// subject and role as actor headers. Missing actor (in-process smoke tests,
/// trusted internal ports) is fail-open. Driver start/complete stay role-gated
/// at the gateway because the k6 driver JWT is not the GEO fixture assignment.
public sealed class RideAccess
{
    public const string ActorIdHeader = "X-Refmsbench-Actor-Id";
    public const string ActorRoleHeader = "X-Refmsbench-Actor-Role";
    public const string RoleAdmin = "admin";
    public const string RolePassenger = "passenger";
    public const string RoleDriver = "driver";

    public readonly record struct Actor(string Id, string Role)
    {
        public bool IsAdmin => Role == RoleAdmin;
        public bool IsDriver => Role == RoleDriver;
    }

    public Actor? From(HttpRequest req)
    {
        var id = req.Headers[ActorIdHeader].FirstOrDefault();
        var role = req.Headers[ActorRoleHeader].FirstOrDefault();
        if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(role)) return null;
        return new Actor(id, role);
    }

    public bool CanRead(Ride ride, Actor? actor)
    {
        if (actor is null) return true;
        if (actor.Value.IsAdmin) return true;
        if (actor.Value.Id == ride.PassengerId) return true;
        return ride.DriverId is not null && actor.Value.Id == ride.DriverId;
    }

    public bool CanMutateAsPassenger(Ride ride, Actor? actor, string? bodyPassengerId)
    {
        if (bodyPassengerId is not null && bodyPassengerId != ride.PassengerId) return false;
        var caller = actor?.Id ?? bodyPassengerId;
        if (string.IsNullOrEmpty(caller)) return true;
        return caller == ride.PassengerId;
    }

    public bool CanQueryDriver(string driverId, Actor? actor)
    {
        if (actor is null || actor.Value.IsAdmin) return true;
        return actor.Value.IsDriver && actor.Value.Id == driverId;
    }

    public bool CanList(Actor? actor) => actor is null || actor.Value.IsAdmin;

    public bool CanCreateAsPassenger(string passengerId, Actor? actor)
    {
        if (actor is null || actor.Value.IsAdmin) return true;
        return actor.Value.Role == RolePassenger && actor.Value.Id == passengerId;
    }
}
