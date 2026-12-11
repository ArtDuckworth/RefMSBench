using System.Text.Json;
using RefMSBench.RideService;

namespace RefMSBench.RideService.Smoke;

static class ValidationContracts
{
    public static async Task Verify()
    {
        var store = new MemoryRides();
        var ride = new Ride("payment-validation", "passenger", "fare", "method", 0, 0, 0, 0,
            "completed", "confirmation_pending", "driver", "reservation");
        await store.Insert(ride);
        var consumer = new PaymentResultConsumer(store);
        foreach (var payload in new object[]
        {
            new { rideId = ride.RideId, status = "unexpected" },
            new { rideId = ride.RideId, status = 1 },
            new { rideId = ride.RideId }, new[] { "confirmed" }
        })
        {
            try
            {
                await consumer.Handle(JsonSerializer.SerializeToElement(payload), "", "correlation", "run");
                throw new Exception("malformed payment result was accepted");
            }
            catch (InvalidOperationException) { }
            Require((await store.ById(ride.RideId))!.PaymentStatus == "confirmation_pending", "malformed result mutated payment");
        }
        await consumer.Handle(JsonSerializer.SerializeToElement(new { rideId = ride.RideId, status = "confirmed" }), "", "correlation", "run");
        await consumer.Handle(JsonSerializer.SerializeToElement(new { rideId = ride.RideId, status = "failed" }), "", "correlation", "run");
        Require((await store.ById(ride.RideId))!.PaymentStatus == "confirmed", "terminal payment changed on redelivery");

        var access = new RideAccess();
        var owner = new RideAccess.Actor(ride.PassengerId, RideAccess.RolePassenger);
        Require(!access.CanMutateAsPassenger(ride, owner, "another-passenger"), "owner could attribute a rating to another passenger");
        Require(access.CanMutateAsPassenger(ride, owner, ride.PassengerId), "owner cannot rate own ride");
    }

    static void Require(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }
}
