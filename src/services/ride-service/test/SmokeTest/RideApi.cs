using System.Net.Http.Json;
using System.Text.Json;
using RefMSBench.RideService;

namespace RefMSBench.RideService.Smoke;

sealed class RideApi : IDisposable
{
    readonly HttpClient _http;

    RideApi(HttpClient http) => _http = http;

    public static RideApi Local(int port) =>
        new(new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{port}") });

    public static object RideBody(string passengerId) => new
    {
        passengerId,
        fareEstimateId = "fare_1",
        paymentMethodId = "pm_1",
        pickup = new { latitude = 50.4501, longitude = 30.5234 },
        destination = new { latitude = 50.5126, longitude = 30.5853 }
    };

    public Task<HttpResponseMessage> Get(string path) => _http.GetAsync(path);

    public Task<string> GetString(string path) => _http.GetStringAsync(path);

    public async Task<JsonElement> GetJson(string path) => (await _http.GetFromJsonAsync<JsonElement>(path))!;

    public Task<HttpResponseMessage> PostJson(string path, object body) =>
        _http.PostAsJsonAsync(path, body);

    public async Task<int> GetStatus(string path, string? actorId = null, string? role = null)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, path);
        AddActor(req, actorId, role);
        return (int)(await _http.SendAsync(req)).StatusCode;
    }

    public async Task<HttpResponseMessage> Create(string passengerId, string? corr = null, string? actorId = null, string? role = null)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "/rides")
        {
            Content = JsonContent.Create(RideBody(passengerId))
        };
        if (corr is not null) req.Headers.TryAddWithoutValidation("X-Correlation-Id", corr);
        AddActor(req, actorId, role);
        return await _http.SendAsync(req);
    }

    public async Task<string> CreateRide(string corr, string passengerId = "psg_replay")
    {
        var res = await Create(passengerId, corr);
        if (res.StatusCode != System.Net.HttpStatusCode.Created)
            throw new Exception($"create {(int)res.StatusCode}");
        return (await res.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("rideId").GetString()!;
    }

    public async Task<int> Patch(string path, object body)
    {
        var res = await _http.PatchAsJsonAsync(path, body);
        return (int)res.StatusCode;
    }

    public async Task<(int Status, JsonElement Body)> PatchBody(string path, object body)
    {
        var res = await _http.PatchAsJsonAsync(path, body);
        var json = await res.Content.ReadFromJsonAsync<JsonElement>();
        return ((int)res.StatusCode, json);
    }

    public async Task<int> PatchAs(string path, object body, string actorId, string role)
    {
        using var req = new HttpRequestMessage(HttpMethod.Patch, path)
        {
            Content = JsonContent.Create(body)
        };
        AddActor(req, actorId, role);
        return (int)(await _http.SendAsync(req)).StatusCode;
    }

    public void Dispose() => _http.Dispose();

    static void AddActor(HttpRequestMessage req, string? actorId, string? role)
    {
        if (actorId is null || role is null) return;
        req.Headers.TryAddWithoutValidation("X-Refmsbench-Actor-Id", actorId);
        req.Headers.TryAddWithoutValidation("X-Refmsbench-Actor-Role", role);
    }
}
