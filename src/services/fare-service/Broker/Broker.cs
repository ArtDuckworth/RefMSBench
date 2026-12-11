using System.Collections.Concurrent;
using System.Text;
using RabbitMQ.Client;

namespace RefMSBench.FareService;

/// <summary>Each concurrent publish holds its own channel until broker confirmation.</summary>
public sealed class Broker : IDisposable
{
    static readonly TimeSpan PublishConfirmTimeout = TimeSpan.FromSeconds(5);

    readonly string? _url;
    readonly string _exchange;
    readonly object _connGate = new();
    readonly ConcurrentBag<IModel> _idle = new();
    IConnection? _conn;

    public Broker(string? url)
    {
        _url = url;
        _exchange = Environment.GetEnvironmentVariable("AMQP_EXCHANGE") ?? "refmsbench.topic";
        if (!string.IsNullOrEmpty(url)) Connection();
    }

    public bool Ready => _conn is { IsOpen: true };

    public bool PublishFareEstimated(FareEstimate fare, string traceparent, string corr, string runId)
    {
        if (string.IsNullOrEmpty(_url)) return true;
        var eventId = Ids.FareEvent(fare.FareEstimateId);
        var messageId = eventId;
        var body = Encoding.UTF8.GetBytes(
            System.Text.Json.JsonSerializer.Serialize(new
            {
                fareEstimateId = fare.FareEstimateId,
                passengerId = fare.PassengerId,
                amountCents = fare.AmountCents,
                currency = fare.Currency,
                estimatedEtaSeconds = fare.EstimatedEtaSeconds
            }));
        var headers = new Dictionary<string, object>
        {
            ["traceparent"] = Encoding.UTF8.GetBytes(traceparent),
            ["run_id"] = Encoding.UTF8.GetBytes(runId),
            ["correlation_id"] = Encoding.UTF8.GetBytes(corr),
            ["message_id"] = Encoding.UTF8.GetBytes(messageId),
            ["event_id"] = Encoding.UTF8.GetBytes(eventId)
        };

        // Two attempts, each on its own channel. A confirm that times out leaves
        // the channel in an unknown state, so it is discarded rather than reused;
        // the connection is left alone, since the client recovers it on its own
        // and rebuilding it here would stall every other publisher.
        for (var attempt = 0; attempt < 2; attempt++)
        {
            IModel? channel = null;
            try
            {
                channel = Rent();
                var props = channel.CreateBasicProperties();
                props.Persistent = true;
                props.MessageId = messageId;
                props.ContentType = "application/json";
                props.Headers = headers;
                channel.BasicPublish(_exchange, "fare.estimated", props, body);
                channel.WaitForConfirmsOrDie(PublishConfirmTimeout);
                _idle.Add(channel);
                return true;
            }
            catch
            {
                if (channel is not null) try { channel.Dispose(); } catch { }
            }
        }
        return false;
    }

    IModel Rent()
    {
        while (_idle.TryTake(out var pooled))
        {
            if (pooled.IsOpen) return pooled;
            try { pooled.Dispose(); } catch { }
        }
        var channel = Connection().CreateModel();
        channel.ConfirmSelect();
        return channel;
    }

    IConnection Connection()
    {
        lock (_connGate)
        {
            if (_conn is { IsOpen: true }) return _conn;
            try { _conn?.Dispose(); } catch { }
            var factory = new ConnectionFactory { Uri = new Uri(_url!), AutomaticRecoveryEnabled = true };
            _conn = factory.CreateConnection();
            return _conn;
        }
    }

    public void Dispose()
    {
        while (_idle.TryTake(out var channel)) try { channel.Dispose(); } catch { }
        lock (_connGate)
        {
            _conn?.Dispose();
        }
    }
}
