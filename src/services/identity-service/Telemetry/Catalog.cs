using System.Collections.Concurrent;
using System.Globalization;
using System.Text;

namespace RefMSBench.IdentityService;

static class Catalog
{
    static readonly double[] DurationBuckets = { 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10 };
    static readonly ConcurrentDictionary<string, long> Counters = new();
    static readonly ConcurrentDictionary<string, Hist> Histograms = new();

    sealed class Hist
    {
        public long Count;
        public double Sum;
        public readonly long[] Buckets = new long[DurationBuckets.Length];
    }

    const string HttpPrefix = "HTTP ";
    const string GrpcPrefix = "gRPC ";
    const string PublishPrefix = "RabbitMQ publish ";
    const string ConsumePrefix = "RabbitMQ consume ";

    static readonly string[] GrpcStatusNames = { "OK", "CANCELLED", "UNKNOWN", "INVALID_ARGUMENT", "DEADLINE_EXCEEDED", "NOT_FOUND", "ALREADY_EXISTS", "PERMISSION_DENIED", "RESOURCE_EXHAUSTED", "FAILED_PRECONDITION", "ABORTED", "OUT_OF_RANGE", "UNIMPLEMENTED", "INTERNAL", "UNAVAILABLE", "DATA_LOSS", "UNAUTHENTICATED" };

    // Pre-stable keys that the stable conventions replace, removed only when an
    // area is opted in without /dup.
    static readonly Dictionary<string, string[]> SupersededKeys = new()
    {
        ["http"] = new[] { "http.method", "http.status_code" },
        ["rpc"] = new[] { "grpc.status_code" },
        ["messaging"] = new[] { "messaging.destination" },
    };

    static string SemconvArea(string name)
    {
        if (name.StartsWith(HttpPrefix, StringComparison.Ordinal)) return "http";
        if (name.StartsWith(GrpcPrefix, StringComparison.Ordinal)) return "rpc";
        if (name.StartsWith(PublishPrefix, StringComparison.Ordinal) ||
            name.StartsWith(ConsumePrefix, StringComparison.Ordinal)) return "messaging";
        return "";
    }

    // OTEL_SEMCONV_STABILITY_OPT_IN is the opt-in switch defined by the semantic
    // conventions themselves: `<area>` selects the stable names, `<area>/dup`
    // emits both vintages, and an absent area keeps the pre-stable names.
    static string SemconvMode(string area)
    {
        var optIn = Environment.GetEnvironmentVariable("OTEL_SEMCONV_STABILITY_OPT_IN") ?? "";
        var mode = "legacy";
        foreach (var entry in optIn.Split(','))
        {
            var value = entry.Trim();
            if (value == area + "/dup") return "dup";
            if (value == area) mode = "stable";
        }
        return mode;
    }

    static Dictionary<string, string> StableAttributes(string area, string name, Dictionary<string, string> attrs)
    {
        if (area == "http")
        {
            var rest = name[HttpPrefix.Length..];
            var sp = rest.IndexOf(' ');
            return new Dictionary<string, string>
            {
                ["http.request.method"] = sp < 0 ? rest : rest[..sp],
                ["http.response.status_code"] = attrs.GetValueOrDefault("http.status_code", ""),
            };
        }
        if (area == "rpc")
        {
            var parsed = int.TryParse(attrs.GetValueOrDefault("grpc.status_code", "0"), out var code);
            return new Dictionary<string, string>
            {
                ["rpc.system.name"] = "grpc",
                ["rpc.method"] = name[GrpcPrefix.Length..],
                ["rpc.response.status_code"] = parsed && code >= 0 && code < GrpcStatusNames.Length
                    ? GrpcStatusNames[code]
                    : code.ToString(CultureInfo.InvariantCulture),
            };
        }
        var publish = name.StartsWith(PublishPrefix, StringComparison.Ordinal);
        var stable = new Dictionary<string, string>
        {
            ["messaging.system"] = "rabbitmq",
            ["messaging.destination.name"] = name[(publish ? PublishPrefix : ConsumePrefix).Length..],
            ["messaging.operation.type"] = publish ? "send" : "process",
        };
        // A conversation id belongs only to an exchange that expects a reply,
        // which is what separates a command-response from a published event.
        var conversation = attrs.GetValueOrDefault("refmsbench.offer.command_id", "");
        if (!string.IsNullOrEmpty(conversation)) stable["messaging.message.conversation_id"] = conversation;
        return stable;
    }

    // Attributes as carried on the exported span. Metrics keep reading the
    // pre-stable keys, so RecordSpan must see the original dictionary.
    public static Dictionary<string, string>? ExportedAttributes(string name, Dictionary<string, string>? attrs)
    {
        if (string.IsNullOrEmpty(name)) return attrs;
        var area = SemconvArea(name);
        if (area.Length == 0) return attrs;
        var mode = SemconvMode(area);
        if (mode == "legacy") return attrs;
        // A span may carry no attributes of its own — a gRPC server span is the
        // common case — and still needs the stable ones describing its protocol.
        var source = attrs ?? new Dictionary<string, string>();
        var merged = new Dictionary<string, string>(source);
        foreach (var pair in StableAttributes(area, name, source)) merged[pair.Key] = pair.Value;
        if (mode == "stable")
            foreach (var key in SupersededKeys[area]) merged.Remove(key);
        return merged;
    }

    public static void Error(string operation, string errorType) =>
        Inc("refmsbench_errors_total", $"operation|{operation}|error_type|{errorType}");

    public static void OtlpExportFailure(string reason) =>
        Inc("refmsbench_otlp_export_failures_total", $"reason|{reason}");

    public static void RecordSpan(string name, int kind, Dictionary<string, string>? attrs, long startMs, long endMs)
    {
        if (string.IsNullOrEmpty(name) || name.Contains("/healthz", StringComparison.Ordinal) ||
            name.Contains("/readyz", StringComparison.Ordinal) || name.Contains("/metrics", StringComparison.Ordinal))
            return;
        var seconds = Math.Max(0, (endMs - startMs) / 1000.0);
        attrs ??= new Dictionary<string, string>();
        var httpStatus = attrs.GetValueOrDefault("http.status_code", "0");
        var grpcStatus = attrs.GetValueOrDefault("grpc.status_code", "0");
        if (name.StartsWith("HTTP ", StringComparison.Ordinal))
        {
            var rest = name[5..];
            var sp = rest.IndexOf(' ');
            var method = sp < 0 ? rest : rest[..sp];
            if (kind == Otel.KindClient)
            {
                var labels = $"method|{method}|server_address|{attrs.GetValueOrDefault("server.address", "")}|status_code|{httpStatus}";
                Inc("refmsbench_http_client_requests_total", labels);
                Observe("refmsbench_http_client_duration_seconds", labels, seconds);
                if (int.TryParse(httpStatus, out var code) && code >= 500) Error("http_client", "status_" + httpStatus);
                return;
            }
            var route = sp < 0 ? attrs.GetValueOrDefault("url.path", "/") : rest[(sp + 1)..];
            var serverLabels = $"method|{method}|route|{route}|status_code|{httpStatus}";
            Inc("refmsbench_http_server_requests_total", serverLabels);
            Observe("refmsbench_http_server_duration_seconds", serverLabels, seconds);
            if (int.TryParse(httpStatus, out var sc) && sc >= 500) Error("http_server", "status_" + httpStatus);
            return;
        }
        if (name.StartsWith("gRPC ", StringComparison.Ordinal))
        {
            var rpc = name[5..];
            var slash = rpc.LastIndexOf('/');
            var grpcService = slash < 0 ? rpc : rpc[..slash];
            var method = slash < 0 ? "" : rpc[(slash + 1)..];
            if (kind == Otel.KindClient)
            {
                var labels = $"server_address|{attrs.GetValueOrDefault("server.address", "")}|grpc_service|{grpcService}|method|{method}|status_code|{grpcStatus}";
                Inc("refmsbench_grpc_client_requests_total", labels);
                Observe("refmsbench_grpc_client_duration_seconds", labels, seconds);
                return;
            }
            var server = $"grpc_service|{grpcService}|method|{method}|status_code|{grpcStatus}";
            Inc("refmsbench_grpc_server_requests_total", server);
            Observe("refmsbench_grpc_server_duration_seconds", server, seconds);
            return;
        }
        if (name.StartsWith("RabbitMQ publish ", StringComparison.Ordinal))
        {
            var routingKey = name["RabbitMQ publish ".Length..];
            var mt = routingKey.Contains("command", StringComparison.Ordinal) ? "command" : "event";
            Inc("refmsbench_broker_messages_published_total", $"message_type|{mt}|routing_key|{routingKey}");
            Observe("refmsbench_broker_message_duration_seconds", $"message_type|{mt}|routing_key|{routingKey}|operation|publish|result|{attrs.GetValueOrDefault("result", "ok")}", seconds);
            return;
        }
        if (name.StartsWith("RabbitMQ consume ", StringComparison.Ordinal))
        {
            var routingKey = name["RabbitMQ consume ".Length..];
            var mt = routingKey.Contains("command", StringComparison.Ordinal) ? "command" : "event";
            var result = attrs.GetValueOrDefault("result", "ok");
            Inc("refmsbench_broker_messages_consumed_total", $"message_type|{mt}|routing_key|{routingKey}|result|{result}");
            Observe("refmsbench_broker_message_duration_seconds", $"message_type|{mt}|routing_key|{routingKey}|operation|consume|result|{result}", seconds);
            return;
        }
        if (name.StartsWith("Postgres ", StringComparison.Ordinal) || name.StartsWith("MySQL ", StringComparison.Ordinal) || name.StartsWith("Redis ", StringComparison.Ordinal) || name.StartsWith("MongoDB ", StringComparison.Ordinal))
        {
            var datastore = name.StartsWith("Postgres ", StringComparison.Ordinal) ? "postgres"
                : name.StartsWith("MySQL ", StringComparison.Ordinal) ? "mysql"
                : name.StartsWith("Redis ", StringComparison.Ordinal) ? "redis" : "mongodb";
            var rest = name[(name.IndexOf(' ') + 1)..];
            var operation = rest.Split(' ')[0];
            Inc("refmsbench_datastore_operations_total", $"datastore|{datastore}|operation|{operation}|result|{attrs.GetValueOrDefault("result", "ok")}");
        }
    }

    static void Inc(string name, string labels) =>
        Counters.AddOrUpdate(name + "\t" + labels, 1, (_, n) => n + 1);

    static void Observe(string name, string labels, double seconds)
    {
        var h = Histograms.GetOrAdd(name + "\t" + labels, _ => new Hist());
        lock (h)
        {
            h.Count++;
            h.Sum += seconds;
            for (var i = 0; i < DurationBuckets.Length; i++)
            {
                if (seconds <= DurationBuckets[i])
                {
                    h.Buckets[i]++;
                    break;
                }
            }
        }
    }

    public static string Render(string serviceName)
    {
        var names = new HashSet<string>();
        foreach (var key in Counters.Keys) names.Add(key.Split('\t')[0]);
        foreach (var key in Histograms.Keys) names.Add(key.Split('\t')[0]);
        var b = new StringBuilder();
        void Write(string name, string help, string type)
        {
            if (!names.Contains(name)) return;
            b.Append($"# HELP {name} {help}\n# TYPE {name} {type}\n");
            if (type == "counter") WriteCounter(b, serviceName, name);
            else WriteHist(b, serviceName, name);
        }
        Write("refmsbench_http_server_requests_total", "HTTP server requests", "counter");
        Write("refmsbench_http_server_duration_seconds", "HTTP server duration", "histogram");
        Write("refmsbench_http_client_requests_total", "HTTP client requests", "counter");
        Write("refmsbench_http_client_duration_seconds", "HTTP client duration", "histogram");
        Write("refmsbench_grpc_server_requests_total", "gRPC server requests", "counter");
        Write("refmsbench_grpc_server_duration_seconds", "gRPC server duration", "histogram");
        Write("refmsbench_grpc_client_requests_total", "gRPC client requests", "counter");
        Write("refmsbench_grpc_client_duration_seconds", "gRPC client duration", "histogram");
        Write("refmsbench_broker_messages_published_total", "Broker publishes", "counter");
        Write("refmsbench_broker_messages_consumed_total", "Broker consumes", "counter");
        Write("refmsbench_broker_message_duration_seconds", "Broker message duration", "histogram");
        Write("refmsbench_datastore_operations_total", "Datastore operations", "counter");
        Write("refmsbench_errors_total", "Errors", "counter");
        Write("refmsbench_otlp_export_failures_total", "OTLP export failures", "counter");
        return b.ToString();
    }

    static void WriteCounter(StringBuilder b, string serviceName, string name)
    {
        foreach (var kv in Counters)
        {
            var parts = kv.Key.Split('\t');
            if (parts[0] != name) continue;
            b.Append($"{name}{{{Format(serviceName, parts[1])}}} {kv.Value}\n");
        }
    }

    static void WriteHist(StringBuilder b, string serviceName, string name)
    {
        foreach (var kv in Histograms)
        {
            var parts = kv.Key.Split('\t');
            if (parts[0] != name) continue;
            var labels = Format(serviceName, parts[1]);
            var h = kv.Value;
            lock (h)
            {
                long cum = 0;
                for (var i = 0; i < DurationBuckets.Length; i++)
                {
                    cum += h.Buckets[i];
                    b.Append($"{name}_bucket{{{labels},le=\"{DurationBuckets[i].ToString(CultureInfo.InvariantCulture)}\"}} {cum}\n");
                }
                b.Append($"{name}_bucket{{{labels},le=\"+Inf\"}} {h.Count}\n");
                b.Append($"{name}_sum{{{labels}}} {h.Sum.ToString(CultureInfo.InvariantCulture)}\n");
                b.Append($"{name}_count{{{labels}}} {h.Count}\n");
            }
        }
    }

    static string Format(string serviceName, string packed)
    {
        var b = new StringBuilder($"service=\"{serviceName}\"");
        var bits = packed.Split('|');
        for (var i = 0; i + 1 < bits.Length; i += 2)
            b.Append($",{bits[i]}=\"{bits[i + 1]}\"");
        return b.ToString();
    }
}
