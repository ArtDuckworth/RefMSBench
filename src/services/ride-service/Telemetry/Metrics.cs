using System.Collections.Concurrent;
using System.Text;

namespace RefMSBench.RideService;

static class Metrics
{
    static readonly ConcurrentDictionary<string, long> Created = new();
    static readonly ConcurrentDictionary<string, long> Transitions = new();
    static readonly ConcurrentDictionary<string, long> Ratings = new();

    public static void RideCreated(string result) => Created.AddOrUpdate(result, 1, (_, n) => n + 1);
    public static void Transition(string from, string to, string result) =>
        Transitions.AddOrUpdate($"{from}|{to}|{result}", 1, (_, n) => n + 1);
    public static void Rating(int score, string result) =>
        Ratings.AddOrUpdate($"{score}|{result}", 1, (_, n) => n + 1);
    public static void OutboxError() => Catalog.Error("outbox", "dispatch");

    public static string Render(string serviceName, double uptime)
    {
        var b = new StringBuilder();
        b.Append($"# HELP refmsbench_up 1 if the process is alive\n# TYPE refmsbench_up gauge\nrefmsbench_up{{service=\"{serviceName}\"}} 1\n");
        b.Append($"# HELP refmsbench_uptime_seconds Seconds since process start\n# TYPE refmsbench_uptime_seconds gauge\nrefmsbench_uptime_seconds{{service=\"{serviceName}\"}} {uptime:F3}\n");
        b.Append("# HELP refmsbench_rides_created_total Rides created\n# TYPE refmsbench_rides_created_total counter\n");
        foreach (var kv in Created)
            b.Append($"refmsbench_rides_created_total{{service=\"{serviceName}\",result=\"{kv.Key}\"}} {kv.Value}\n");
        b.Append("# HELP refmsbench_ride_transitions_total Ride status transitions\n# TYPE refmsbench_ride_transitions_total counter\n");
        foreach (var kv in Transitions)
        {
            var p = kv.Key.Split('|');
            b.Append($"refmsbench_ride_transitions_total{{service=\"{serviceName}\",from_status=\"{p[0]}\",to_status=\"{p[1]}\",result=\"{p[2]}\"}} {kv.Value}\n");
        }
        b.Append("# HELP refmsbench_ride_ratings_total Ride ratings\n# TYPE refmsbench_ride_ratings_total counter\n");
        foreach (var kv in Ratings)
        {
            var p = kv.Key.Split('|');
            b.Append($"refmsbench_ride_ratings_total{{service=\"{serviceName}\",score=\"{p[0]}\",result=\"{p[1]}\"}} {kv.Value}\n");
        }
        b.Append(Catalog.Render(serviceName));
        return b.ToString();
    }
}
