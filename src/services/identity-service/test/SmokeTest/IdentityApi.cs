using System.Net.Http.Json;
using System.Text.Json;

namespace RefMSBench.IdentityService.Smoke;

sealed class IdentityApi : IDisposable
{
    readonly HttpClient _http;

    IdentityApi(HttpClient http) => _http = http;

    public static IdentityApi Local(int port) =>
        new(new HttpClient { BaseAddress = new Uri($"http://127.0.0.1:{port}") });

    public Task<HttpResponseMessage> Get(string path) => _http.GetAsync(path);

    public Task<string> GetString(string path) => _http.GetStringAsync(path);

    public Task<JsonElement> GetJson(string path) => GetJsonAsync(path);

    public Task<HttpResponseMessage> Post(string path, object body) =>
        _http.PostAsJsonAsync(path, body);

    async Task<JsonElement> GetJsonAsync(string path) => (await _http.GetFromJsonAsync<JsonElement>(path))!;

    public void Dispose() => _http.Dispose();
}
