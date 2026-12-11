using System.Net.Http.Json;
using System.Text.Json;

namespace RefMSBench.FareService.Smoke;

sealed class FareApi : IDisposable
{
    readonly HttpClient _http;

    FareApi(HttpClient http) => _http = http;

    public static FareApi Local(int port) =>
        new(new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{port}") });

    public static object EstimateBody(string passengerId = "psg_1") => new
    {
        passengerId,
        pickup = new { latitude = 50.4501, longitude = 30.5234 },
        destination = new { latitude = 50.5126, longitude = 30.5853 }
    };

    public void CorrelationId(string corr)
    {
        _http.DefaultRequestHeaders.Remove("X-Correlation-Id");
        _http.DefaultRequestHeaders.Add("X-Correlation-Id", corr);
    }

    public Task<HttpResponseMessage> Get(string path) => _http.GetAsync(path);

    public Task<string> GetString(string path) => _http.GetStringAsync(path);

    public Task<HttpResponseMessage> PostEstimate(object body) =>
        _http.PostAsJsonAsync("/fare-estimates", body);

    public async Task<JsonElement> CreateEstimate(object body)
    {
        var res = await PostEstimate(body);
        return (await res.Content.ReadFromJsonAsync<JsonElement>());
    }

    public void Dispose() => _http.Dispose();
}
