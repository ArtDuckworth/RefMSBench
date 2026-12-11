using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using RefMSBench.FareService;

namespace RefMSBench.FareService.Smoke;

sealed class FareSmoke
{
    const string AdminPort = "19085";
    const string HttpPort = "18085";

    public async Task Run()
    {
        Environment.SetEnvironmentVariable("ADMIN_PORT", AdminPort);
        Environment.SetEnvironmentVariable("HTTP_PORT", HttpPort);
        var app = new App(new MemoryFares(), new Broker(null)).Build([], "fare-service");
        await app.StartAsync();
        try
        {
            using var admin = FareApi.Local(int.Parse(AdminPort));
            using var http = FareApi.Local(int.Parse(HttpPort));
            await ProveHealth(admin);
            await ProveEstimate(http);
            await ProveInvalidCoordinates(http);
            await ProveDeterministicIds(http);
            ProvePolicy();
        }
        finally
        {
            await app.StopAsync();
        }
        await TelemetryContracts.Verify();
        Console.WriteLine("OK: fare estimate contracts and final fare policy");
    }

    static async Task ProveHealth(FareApi admin)
    {
        Require((await admin.Get("/healthz")).StatusCode == HttpStatusCode.OK, "healthz");
        Require((await admin.Get("/readyz")).StatusCode == HttpStatusCode.OK, "readyz");
        Require((await admin.GetString("/metrics")).Contains("refmsbench_up"), "metrics");
    }

    static async Task ProveEstimate(FareApi http)
    {
        var created = await http.PostEstimate(FareApi.EstimateBody());
        Require(created.StatusCode == HttpStatusCode.Created, $"create {(int)created.StatusCode}");
        Require((await http.PostEstimate(new
        {
            passengerId = "psg_1",
            pickup = new { latitude = 40.758, longitude = -73.9855 },
            destination = new { latitude = 40.706, longitude = -74.009 }
        })).StatusCode == HttpStatusCode.BadRequest, "kyiv bbox");
        var body = await created.Content.ReadFromJsonAsync<JsonElement>();
        Require(body.GetProperty("amountCents").GetInt32() > 0, "amount");
        Require(body.GetProperty("currency").GetString() == "USD", "currency");
        var id = body.GetProperty("fareEstimateId").GetString();
        Require((await http.Get($"/fare-estimates/{id}")).StatusCode == HttpStatusCode.OK, "get");
        Require((await http.PostEstimate(new { passengerId = "psg_1" })).StatusCode == HttpStatusCode.BadRequest, "validation");
        Require((await http.PostEstimate(FareApi.EstimateBody(""))).StatusCode == HttpStatusCode.BadRequest, "empty passenger");
    }

    static async Task ProveInvalidCoordinates(FareApi http)
    {
        foreach (var value in new object?[] { "50.45", null, true, new { }, new[] { 50.45 } })
        {
            foreach (var coordinate in new[] { "latitude", "longitude" })
            {
                var pickup = new Dictionary<string, object?> { ["latitude"] = 50.4501, ["longitude"] = 30.5234 };
                pickup[coordinate] = value;
                using var result = await http.PostEstimate(new
                {
                    passengerId = "psg_1", pickup,
                    destination = new { latitude = 50.5126, longitude = 30.5853 }
                });
                Require(result.StatusCode == HttpStatusCode.BadRequest, $"non-numeric {coordinate} returned {(int)result.StatusCode}");
            }
        }
    }

    static async Task ProveDeterministicIds(FareApi http)
    {
        var estimateBody = FareApi.EstimateBody();
        http.CorrelationId("corr-det-1");
        var first = await http.CreateEstimate(estimateBody);
        var second = await http.CreateEstimate(estimateBody);
        var firstId = first.GetProperty("fareEstimateId").GetString();
        Require(firstId == second.GetProperty("fareEstimateId").GetString(), "fare id not deterministic");
        http.CorrelationId("corr-det-2");
        var third = await http.CreateEstimate(estimateBody);
        Require(third.GetProperty("fareEstimateId").GetString() != firstId, "fare id ignored correlation");
    }

    static void ProvePolicy()
    {
        // This antipodal pair rounds the Haversine intermediate above one.
        foreach (var latitude in new[] { 66.71876003663684, 66.71876003663684 - 1e-9 })
        {
            var quote = Quotes.Estimate(-66.71876003663684, -90.85865986911085, latitude, 89.14134013088915);
            Require(Math.Abs((long)quote.cents - 3002513) <= 1, "antipodal fare became non-finite");
            Require(Math.Abs((long)quote.eta - 3602776) <= 1, "antipodal ETA became non-finite");
        }
        var (finalCents, currency) = Quotes.Final(null, 8200, 0, 20 * 60 * 1000);
        Require(currency == "USD", "final currency");
        foreach (var input in new[] { (long.MaxValue, 0L, 1L), (0L, long.MinValue, long.MaxValue) })
        {
            try
            {
                Quotes.Final(null, input.Item1, input.Item2, input.Item3);
                throw new Exception("extreme final fare wrapped instead of failing");
            }
            catch (OverflowException) { }
        }
        Require(finalCents == 250 + 82 + 500, $"final fare {finalCents}");
        Require(Promo.Apply(10000, 0) == 10000, "zero promo");
        Require(Promo.Apply(10000, 1000) == 9000, "promo bps");
        Require(Promo.Apply(int.MaxValue, 5000) == 1073741824, "promo multiplication overflow");
        Require(Promo.Apply(10000, 20000) == 0, "promo above 100 percent must be bounded");

        var now = DateTimeOffset.Parse("2026-01-06T00:00:00Z");
        var owned = new FareEstimate("fare_1", "psg_1", 0, 0, 0, 0, 100, "USD", 60, now, now.AddMinutes(5));
        Require(FareResolve.ValidForPassenger(owned, "psg_1", now), "owner fare must be valid");
        Require(!FareResolve.ValidForPassenger(owned, "psg_other", now), "passenger mismatch must be invalid");
        Require(!FareResolve.ValidForPassenger(owned, "", now), "empty passenger must be invalid");
        Require(!FareResolve.ValidForPassenger(owned, "psg_1", now.AddMinutes(6)), "expired fare must be invalid");
    }

    static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }
}
