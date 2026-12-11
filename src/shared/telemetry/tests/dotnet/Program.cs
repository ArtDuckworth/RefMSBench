using System.Collections.Concurrent;
using System.Text.Json;
using RefMSBench.Telemetry;

var suite = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "responses.json"));
var cases = JsonSerializer.Deserialize<ResponseCase[]>(suite, JsonSerializerOptions.Web)!;
foreach (var entry in cases)
{
    var calls = 0;
    await WithCollector(async context => {
        var index = Math.Min(Interlocked.Increment(ref calls) - 1, entry.Statuses.Length - 1);
        context.Response.StatusCode = entry.Statuses[index];
        await context.Response.WriteAsync(entry.Body + new string(' ', entry.Padding));
    }, async url => {
        var failures = new ConcurrentQueue<string>();
        var exporter = new OtlpExporter(failures.Enqueue);
        exporter.Send(url, "{}");
        Require(await exporter.Flush(TimeSpan.FromSeconds(2)), entry.Name + " did not drain");
        Require(calls == entry.Statuses.Length, $"{entry.Name}: sent {calls} times");
        Require(failures.SequenceEqual(entry.Failure == "" ? [] : new[] { entry.Failure }),
            $"{entry.Name}: unexpected failures [{string.Join(", ", failures)}]");
    });
}
await WithCollector(context => Task.Delay(TimeSpan.FromSeconds(10), context.RequestAborted), async url => {
    var failures = new ConcurrentQueue<string>();
    var exporter = new OtlpExporter(failures.Enqueue, capacity: 2, concurrency: 1);
    for (var i = 0; i < 10; i++) exporter.Send(url, "{}");
    Require(exporter.Pending == 2 && failures.Count(x => x == "queue_full") == 8, "pending capacity exceeded");
    Require(await exporter.Flush(TimeSpan.FromMilliseconds(20)), "shutdown did not drain");
    Require(exporter.Pending == 0 && failures.Count(x => x == "shutdown") == 2, "shutdown losses not accounted");
    exporter.Send(url, "{}");
    Require(failures.Count(x => x == "shutdown") == 3, "late send not counted");
});
Console.WriteLine("OK: .NET OTLP responses, bounded work, retries and shutdown accounting");

static async Task WithCollector(RequestDelegate handler, Func<string, Task> verify)
{
    var builder = WebApplication.CreateBuilder();
    builder.Logging.ClearProviders();
    builder.WebHost.UseUrls("http://127.0.0.1:0");
    await using var app = builder.Build();
    app.MapPost("/v1/traces", handler);
    await app.StartAsync();
    try { await verify(app.Urls.Single() + "/v1/traces"); }
    finally { await app.StopAsync(); }
}
static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }

record ResponseCase(string Name, int[] Statuses, string Body, string Failure, int Padding = 0);
