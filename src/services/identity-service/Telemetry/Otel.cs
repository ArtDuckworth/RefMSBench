using RefMSBench.Telemetry;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RefMSBench.IdentityService;

static class Otel
{
    public const int KindInternal = 1;
    public const int KindServer = 2;
    public const int KindClient = 3;
    public const int KindProducer = 4;
    public const int KindConsumer = 5;
    public const int SpanIdHexLength = 16;
    static readonly Regex ParentPattern = new("^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$", RegexOptions.CultureInvariant);
    const long NanosPerMillisecond = 1_000_000;
    static readonly AsyncLocal<SpanCtx?> Current = new();
    static readonly OtlpExporter Exporter = new(Catalog.OtlpExportFailure);

    static Otel() => AppDomain.CurrentDomain.ProcessExit += (_, _) =>
        Exporter.Flush(TimeSpan.FromSeconds(2)).GetAwaiter().GetResult();

    public readonly record struct SpanCtx(string TraceId, string SpanId, string Corr);

    public static IDisposable Push(string traceId, string spanId, string corr)
    {
        var prev = Current.Value;
        Current.Value = new SpanCtx(traceId, spanId, corr);
        return new Pop(prev);
    }

    sealed class Pop : IDisposable
    {
        readonly SpanCtx? _prev;
        public Pop(SpanCtx? prev) => _prev = prev;
        public void Dispose() => Current.Value = _prev;
    }

    public static (string traceId, string spanId, string? parent, long startMs) FromRequest(HttpRequest req) =>
        FromTraceparent(req.Headers["traceparent"].FirstOrDefault());

    public static (string traceId, string spanId, string? parent, long startMs) FromTraceparent(string? tp)
    {
        var startMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var match = ParentPattern.Match(tp ?? "");
        if (match.Success && match.Groups[1].Value.Any(c => c != '0') && match.Groups[2].Value.Any(c => c != '0'))
            return (match.Groups[1].Value, Guid.NewGuid().ToString("N")[..SpanIdHexLength], match.Groups[2].Value, startMs);
        return (Guid.NewGuid().ToString("N"), Guid.NewGuid().ToString("N")[..SpanIdHexLength], null, startMs);
    }

    public static string Traceparent(string traceId, string spanId) => $"00-{traceId}-{spanId}-01";

    public static void Emit(string name, int kind, string traceId, string spanId, string? parent, Dictionary<string, string>? attrs = null, long? startMs = null)
    {
        var endMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        Catalog.RecordSpan(name, kind, attrs, startMs ?? endMs, endMs);
        var endpoint = Environment.GetEnvironmentVariable("OTEL_EXPORTER_OTLP_ENDPOINT");
        if (string.IsNullOrEmpty(endpoint)) return;
        var start = (startMs ?? endMs) * NanosPerMillisecond;
        var end = endMs * NanosPerMillisecond;
        var payload = JsonSerializer.Serialize(new
        {
            resourceSpans = new[]
            {
                new
                {
                    resource = new
                    {
                        attributes = new[]
                        {
                            Kv("service.name", Environment.GetEnvironmentVariable("SERVICE_NAME") ?? "identity-service"),
                            Kv("service.version", Environment.GetEnvironmentVariable("SERVICE_VERSION") ?? "0.1.0"),
                            Kv("service.instance.id", InstanceId()),
                            Kv("deployment.environment", Environment.GetEnvironmentVariable("DEPLOYMENT_ENVIRONMENT") ?? "local"),
                            Kv("refmsbench.topology.version", Environment.GetEnvironmentVariable("TOPOLOGY_VERSION") ?? "v1"),
                            Kv("refmsbench.run.id", Environment.GetEnvironmentVariable("RUN_ID") ?? ""),
                            Kv("refmsbench.scenario.id", Environment.GetEnvironmentVariable("SCENARIO_ID") ?? ""),
                            Kv("refmsbench.sampling.mode", Environment.GetEnvironmentVariable("SAMPLING_MODE") ?? "baseline"),
                        }
                    },
                    scopeSpans = new[]
                    {
                        new
                        {
                            scope = new { name = "refmsbench" },
                            spans = new[]
                            {
                                new
                                {
                                    traceId,
                                    spanId,
                                    parentSpanId = parent,
                                    name,
                                    kind,
                                    startTimeUnixNano = start.ToString(),
                                    endTimeUnixNano = end.ToString(),
                                    status = new { code = ErrorStatus(kind, attrs) },
                                    attributes = Catalog.ExportedAttributes(name, attrs)?.Select(kv => Kv(kv.Key, kv.Value)).ToArray() ?? Array.Empty<object>()
                                }
                            }
                        }
                    }
                }
            }
        });
        var url = endpoint.TrimEnd('/') + "/v1/traces";
        Exporter.Send(url, payload);
    }

    public static void Log(string level, string message, string traceId, string spanId, string corr, string operation, string? errorType = null)
    {
        var row = new Dictionary<string, string?>
        {
            ["timestamp"] = DateTimeOffset.UtcNow.ToString("o"),
            ["service.name"] = Environment.GetEnvironmentVariable("SERVICE_NAME") ?? "identity-service",
            ["level"] = level,
            ["message"] = message,
            ["trace_id"] = traceId,
            ["span_id"] = spanId,
            ["correlation_id"] = corr,
            ["run_id"] = Environment.GetEnvironmentVariable("RUN_ID") ?? "",
            ["scenario_id"] = Environment.GetEnvironmentVariable("SCENARIO_ID") ?? "",
            ["operation"] = operation,
        };
        if (level == "error" && !string.IsNullOrEmpty(errorType)) row["error.type"] = errorType;
        Console.WriteLine(JsonSerializer.Serialize(row));
    }

    public static Task<T> Store<T>(string name, Func<Task<T>> fn) =>
        StoreWhen(name, fn, static _ => true);

    // Idle polling can omit successful empty results; failures always emit.
    public static async Task<T> StoreWhen<T>(string name, Func<Task<T>> fn, Func<T, bool> includeResult)
    {
        var cur = Current.Value;
        var startMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        try
        {
            var result = await fn();
            if (includeResult(result)) Record("ok");
            return result;
        }
        catch
        {
            Record("error");
            throw;
        }

        void Record(string result) => Emit(name, KindInternal,
            cur?.TraceId ?? Guid.NewGuid().ToString("N"),
            Guid.NewGuid().ToString("N")[..SpanIdHexLength], cur?.SpanId,
            new() { ["result"] = result }, startMs);
    }

    public static Task Store(string name, Func<Task> fn) =>
        Store(name, async () => { await fn(); return true; });

    static int ErrorStatus(int kind, Dictionary<string, string>? attrs)
    {
        if (attrs is null) return 0;
        int.TryParse(attrs.GetValueOrDefault("http.status_code"), out var http);
        int.TryParse(attrs.GetValueOrDefault("grpc.status_code"), out var grpc);
        return attrs.ContainsKey("error.type") || attrs.GetValueOrDefault("result") is "error" or "rejected"
            || grpc != 0 || http >= (kind == KindClient ? 400 : 500) ? 2 : 0;
    }

    static string InstanceId() =>
        Environment.GetEnvironmentVariable("SERVICE_INSTANCE_ID") ?? Environment.MachineName;

    static object Kv(string key, string value) => new { key, value = new { stringValue = value } };
}
