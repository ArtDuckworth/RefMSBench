using System.Collections.Concurrent;
using System.Reflection;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using RefMSBench.Telemetry;

namespace TestTelemetry;

sealed class Collector : IAsyncDisposable
{
    readonly WebApplication app;
    readonly Type otel;
    readonly string? previousEndpoint;
    public ConcurrentQueue<JsonElement> Spans { get; } = new();
    Collector(WebApplication app, Type otel) { this.app = app; this.otel = otel; previousEndpoint = Environment.GetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT"); }
    public static async Task<Collector> Start(Type application)
    {
        var builder = WebApplication.CreateBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var app = builder.Build();
        var collector = new Collector(app, application.Assembly.GetType(application.Namespace + ".Otel", true)!);
        app.MapPost("/v1/traces", async (HttpRequest request) => {
            using var doc = await JsonDocument.ParseAsync(request.Body);
            foreach (var resource in doc.RootElement.GetProperty("resourceSpans").EnumerateArray())
                foreach (var scope in resource.GetProperty("scopeSpans").EnumerateArray())
                    foreach (var span in scope.GetProperty("spans").EnumerateArray()) collector.Spans.Enqueue(span.Clone());
            return Results.Json(new { });
        });
        await app.StartAsync();
        Environment.SetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT", app.Urls.Single());
        return collector;
    }
    public Task<T> Store<T>(string name, Func<Task<T>> action) => (Task<T>)otel.GetMethods(BindingFlags.Public | BindingFlags.Static)
        .Single(m => m.Name == "Store" && m.IsGenericMethod).MakeGenericMethod(typeof(T)).Invoke(null, [name, action])!;
    public Task<T> StoreWhen<T>(string name, Func<Task<T>> action, Func<T, bool> includeResult) =>
        (Task<T>)otel.GetMethod("StoreWhen")!.MakeGenericMethod(typeof(T)).Invoke(null, [name, action, includeResult])!;
    public async Task Flush() => await ((OtlpExporter)otel.GetField("Exporter", BindingFlags.Static | BindingFlags.NonPublic)!.GetValue(null)!).Flush(TimeSpan.FromSeconds(3));
    public async Task Drain()
    {
        var exporter = (OtlpExporter)otel.GetField("Exporter", BindingFlags.Static | BindingFlags.NonPublic)!.GetValue(null)!;
        var deadline = DateTime.UtcNow.AddSeconds(3);
        while (exporter.Pending > 0 && DateTime.UtcNow < deadline) await Task.Delay(10);
        if (exporter.Pending != 0) throw new Exception("telemetry did not drain before assertion");
    }
    public JsonElement Span(string trace, string name) => Spans.Single(s => s.GetProperty("traceId").GetString() == trace && s.GetProperty("name").GetString() == name);
    public static string? Attribute(JsonElement span, string key) => span.GetProperty("attributes").EnumerateArray()
        .Single(a => a.GetProperty("key").GetString() == key).GetProperty("value").GetProperty("stringValue").GetString();
    public void CheckInvalidParents()
    {
        foreach (var parent in new[] { "00-" + new string('0',32) + "-" + new string('b',16) + "-01", "00-" + new string('z',32) + "-" + new string('b',16) + "-01" })
        {
            var ids = ((string traceId, string spanId, string? parent, long started))otel.GetMethod("FromTraceparent")!.Invoke(null, [parent])!;
            if (ids.parent is not null || !System.Text.RegularExpressions.Regex.IsMatch(ids.traceId, "^[0-9a-f]{32}$") || ids.traceId.All(c => c == '0')) throw new Exception("invalid traceparent propagated");
        }
    }
    public async ValueTask DisposeAsync()
    {
        Environment.SetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT", previousEndpoint);
        await app.StopAsync(); await app.DisposeAsync();
    }
}
