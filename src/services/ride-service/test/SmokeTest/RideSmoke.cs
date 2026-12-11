using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using RefMSBench.RideService;

namespace RefMSBench.RideService.Smoke;

sealed class RideSmoke
{
    const string AdminPort = "19086";
    const string HttpPort = "18086";
    const string ExtraAdminPort = "19087";
    const string ExtraHttpPort = "18087";

    public async Task Run()
    {
        IdContracts.Verify();
        await RecoveryContracts.Verify();
        await ValidationContracts.Verify();
        var store = new MemoryRides();
        await OutboxContracts.Verify(store);

        Environment.SetEnvironmentVariable("ADMIN_PORT", AdminPort);
        Environment.SetEnvironmentVariable("HTTP_PORT", HttpPort);
        var app = new App(store, new Broker(null), new AllowingDownstream()).Build([], "ride-service");
        await app.StartAsync();
        try
        {
            using var admin = RideApi.Local(int.Parse(AdminPort));
            using var http = RideApi.Local(int.Parse(HttpPort));
            await ProveHealth(admin);
            await ProveCreateAndAccess(http);
            await ProveInvalidCoordinates(http);
            await ProveReplayableIds(http);
            await ProveLifecycle(http, store);
            await ProveLists(http, store);
            await ProveDownstream();
        }
        finally
        {
            await app.StopAsync();
        }
        await TelemetryContracts.Verify();
        Console.WriteLine("OK: ride create contracts, deterministic ids, FR-04/07 lifecycle");
    }

    static async Task ProveHealth(RideApi admin)
    {
        Require((await admin.Get("/healthz")).StatusCode == HttpStatusCode.OK, "healthz");
        Require((await admin.Get("/readyz")).StatusCode == HttpStatusCode.OK, "readyz");
        Require((await admin.GetString("/metrics")).Contains("refmsbench_up"), "metrics");
    }

    static async Task ProveCreateAndAccess(RideApi http)
    {
        var created = await http.Create("psg_1");
        Require(created.StatusCode == HttpStatusCode.Created, $"create {(int)created.StatusCode}");
        var body = await created.Content.ReadFromJsonAsync<JsonElement>();
        var id = body.GetProperty("rideId").GetString();
        Require(body.GetProperty("status").GetString() == "requested", "status");
        Require((await http.Get($"/rides/{id}")).StatusCode == HttpStatusCode.OK, "get");
        Require(await http.GetStatus($"/rides/{id}", "psg_other", "passenger") == 403, "passenger IDOR get must be 403");
        Require(await http.GetStatus($"/rides/{id}", "psg_1", "passenger") == 200, "owner get must be 200");
        Require(await http.GetStatus($"/rides/{id}", "adm_1", "admin") == 200, "admin get must be 200");
        Require((await http.PostJson("/rides", new { passengerId = "psg_1" })).StatusCode == HttpStatusCode.BadRequest, "validation");
        Require((await http.PostJson("/rides", new
        {
            passengerId = "psg_1",
            fareEstimateId = "fare_1",
            paymentMethodId = "pm_1",
            pickup = new { latitude = 40.758, longitude = -73.9855 },
            destination = new { latitude = 40.706, longitude = -74.009 }
        })).StatusCode == HttpStatusCode.BadRequest, "kyiv bbox");
        Require((await http.Create("psg_1", null, "psg_other", "passenger")).StatusCode == HttpStatusCode.Forbidden, "actor mismatch create must be 403");
    }

    static async Task ProveInvalidCoordinates(RideApi http)
    {
        foreach (var value in new object?[] { "50.45", null, true, new { }, new[] { 50.45 } })
        {
            foreach (var coordinate in new[] { "latitude", "longitude" })
            {
                var pickup = new Dictionary<string, object?> { ["latitude"] = 50.4501, ["longitude"] = 30.5234 };
                pickup[coordinate] = value;
                using var result = await http.PostJson("/rides", new
                {
                    passengerId = "psg_1", fareEstimateId = "fare_1", paymentMethodId = "pm_1", pickup,
                    destination = new { latitude = 50.5126, longitude = 30.5853 }
                });
                Require(result.StatusCode == HttpStatusCode.BadRequest, $"non-numeric {coordinate} returned {(int)result.StatusCode}");
            }
        }
        Require((await http.Create(" ")).StatusCode == HttpStatusCode.BadRequest, "blank passenger must be rejected before downstream calls");
    }

    static async Task ProveReplayableIds(RideApi http)
    {
        var first = await http.Create("psg_replay", "corr-replay-1");
        Require(first.StatusCode == HttpStatusCode.Created, "first replay create");
        var firstId = (await first.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("rideId").GetString();
        var replay = await http.Create("psg_replay", "corr-replay-1");
        Require(replay.StatusCode == HttpStatusCode.Conflict, "duplicate ride id must be 409");
        var second = await http.Create("psg_replay", "corr-replay-2");
        Require(second.StatusCode == HttpStatusCode.Created, "distinct workflow create");
        var secondId = (await second.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("rideId").GetString();
        Require(firstId != secondId, "distinct workflows must get distinct ride ids");
    }

    static async Task ProveLifecycle(RideApi http, MemoryRides store)
    {
        var requestedId = await http.CreateRide("corr-life-requested", "psg_life");
        Require(await http.Patch($"/rides/{requestedId}/start", new { startedAt = "2026-01-06T00:10:00Z" }) == 409, "start from requested must be 409");
        Require(await http.Patch($"/rides/{requestedId}/cancel", new { reason = "passenger_cancelled" }) == 200, "cancel from requested");
        var idorId = await http.CreateRide("corr-idor-cancel", "psg_life");
        Require(await http.PatchAs($"/rides/{idorId}/cancel", new { reason = "passenger_cancelled", passengerId = "psg_intruder" }, "psg_intruder", "passenger") == 403, "passenger IDOR cancel must be 403");
        Require(await http.Patch($"/rides/{requestedId}/cancel", new { reason = "passenger_cancelled" }) == 409, "cancel terminal must be 409");

        var rideId = await http.CreateRide("corr-life-full", "psg_life");
        Require(await store.ApplyMatch(rideId, "accepted", "drv_1", "res_1") is not null, "apply match");
        Require((await http.PostJson($"/rides/{rideId}/rating", new { passengerId = "psg_life", score = 5 })).StatusCode == HttpStatusCode.Conflict, "rating before complete must be 409");
        Require(await http.Patch($"/rides/{rideId}/start", new { startedAt = "2026-01-06T00:10:00Z" }) == 200, "start from accepted");
        Require(await http.Patch($"/rides/{rideId}/start", new { startedAt = "2026-01-06T00:10:00Z" }) == 409, "start again must be 409");
        Require(await http.Patch($"/rides/{rideId}/cancel", new { reason = "too_late" }) == 409, "cancel from started must be 409");
        var completed = await http.PatchBody($"/rides/{rideId}/complete", new { completedAt = "2026-01-06T00:30:00Z", distanceMeters = 8200 });
        Require(completed.Status == 200, $"complete {completed.Status}");
        Require(completed.Body.GetProperty("status").GetString() == "completed", "complete status");
        Require(completed.Body.GetProperty("paymentStatus").GetString() == "failed", "complete without payment stays failed");
        Require(await http.Patch($"/rides/{rideId}/complete", new { completedAt = "2026-01-06T00:30:00Z", distanceMeters = 8200 }) == 409, "complete again must be 409");
        Require((await http.PostJson($"/rides/{rideId}/rating", new { passengerId = "psg_intruder", score = 5 })).StatusCode == HttpStatusCode.Forbidden, "rating IDOR must be 403");
        Require((await http.PostJson($"/rides/{rideId}/rating", new { passengerId = "psg_life", score = 5, comment = "Great ride." })).StatusCode == HttpStatusCode.Created, "rating");
        Require((await http.PostJson($"/rides/{rideId}/rating", new { passengerId = "psg_life", score = 4 })).StatusCode == HttpStatusCode.Conflict, "duplicate rating must be 409");
    }

    static async Task ProveLists(RideApi http, MemoryRides store)
    {
        var listed = await http.GetJson("/rides");
        Require(listed.GetProperty("rides").GetArrayLength() >= 1, "ride list empty");
        var hasCreated = false;
        foreach (var ride in listed.GetProperty("rides").EnumerateArray())
        {
            if (ride.TryGetProperty("createdAt", out var created) && created.ValueKind == JsonValueKind.String)
            {
                hasCreated = true;
                break;
            }
        }
        Require(hasCreated, "createdAt on list");
        Require(await http.GetStatus("/rides", "psg_1", "passenger") == 403, "passenger list must be 403");
        Require((await http.Get("/rides?driverId=drv_1")).StatusCode == HttpStatusCode.NotFound, "completed ride is not active for driver");
        Require(await store.ApplyMatch(await http.CreateRide("corr-driver-active", "psg_drv"), "accepted", "drv_active", "res_active") is not null, "apply match for driver list");
        var active = await http.GetJson("/rides?driverId=drv_active");
        Require(active.GetProperty("status").GetString() == "accepted", "active driver ride");
        Require(await http.GetStatus("/rides?driverId=drv_active", "drv_other", "driver") == 403, "driver query mismatch must be 403");
    }

    static async Task ProveDownstream()
    {
        var missingPay = Environment.GetEnvironmentVariable("PAYMENT_SERVICE_URL");
        Environment.SetEnvironmentVariable("PAYMENT_SERVICE_URL", null);
        try
        {
            await new RideDownstream().AuthorizeFinal(
                new Ride("ride_down", "psg_down", "fare_down", "pm_down", 0, 0, 0, 0, "started", "not_started", null, null),
                100, "USD", "t", "s", null, "corr-down", "run-down");
            throw new Exception("missing payment URL must be unavailable");
        }
        catch (DownstreamUnavailableException) { }
        finally { Environment.SetEnvironmentVariable("PAYMENT_SERVICE_URL", missingPay); }

        await AssertCreateStatus(new DenyingPassenger(), 403, "denied passenger must be 403");
        await AssertCreateStatus(new UnavailablePassenger(), 503, "passenger unavailable must be 503");
        await AssertCreateStatus(new UnavailableFare(), 503, "fare unavailable must be 503");
        await AssertCreateStatus(new InvalidFare(), 400, "invalid fare must be 400");
    }

    static async Task AssertCreateStatus(RideDownstream down, int want, string label)
    {
        Environment.SetEnvironmentVariable("ADMIN_PORT", ExtraAdminPort);
        Environment.SetEnvironmentVariable("HTTP_PORT", ExtraHttpPort);
        var extra = new App(new MemoryRides(), new Broker(null), down).Build([], "ride-service");
        await extra.StartAsync();
        try
        {
            using var http = RideApi.Local(int.Parse(ExtraHttpPort));
            var status = (int)(await http.Create("psg_1")).StatusCode;
            Require(status == want, $"{label} {status}");
        }
        finally
        {
            await extra.StopAsync();
        }
    }

    static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }
}
