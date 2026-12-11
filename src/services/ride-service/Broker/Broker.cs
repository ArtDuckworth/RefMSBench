using System.Text;
using System.Text.Json;
using System.Threading;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;

namespace RefMSBench.RideService;

public sealed class Broker : IDisposable
{
    const ushort ConsumerPrefetch = 16;
    static readonly TimeSpan PublishConfirmTimeout = TimeSpan.FromSeconds(5);

    readonly string? _url;
    readonly string _exchange;
    readonly object _gate = new();

    /// <summary>
    /// Separate from <c>_gate</c> so a publish confirm cannot stall consumer
    /// acknowledgements. Publishing is serial anyway — the outbox dispatcher is the
    /// only caller and works one row at a time — but the confirm is a broker
    /// round-trip that can take seconds, and acks taken under the same lock would
    /// wait behind it and stall consumption at the prefetch window.
    /// </summary>
    readonly object _pubGate = new();
    IConnection? _pubConn;
    IModel? _pubCh;
    IConnection? _consumeConn;
    IModel? _consume;
    IModel? _payConsume;
    Func<JsonElement, string, string, string, Task>? _onMatch;
    Func<JsonElement, string, string, string, Task>? _onPayment;
    int _rebindFlag;
    volatile bool _disposed;

    public Broker(string? url)
    {
        _url = url;
        _exchange = Environment.GetEnvironmentVariable("AMQP_EXCHANGE") ?? "refmsbench.topic";
        if (!string.IsNullOrEmpty(url)) ConnectPublish();
    }

    public bool Ready
    {
        get
        {
            if (string.IsNullOrEmpty(_url)) return true;
            if (_pubCh is not { IsOpen: true }) return false;
            if (_onMatch is null && _onPayment is null) return true;
            if (_consumeConn is not { IsOpen: true }) return false;
            if (_onMatch is not null && _consume is not { IsOpen: true }) return false;
            if (_onPayment is not null && _payConsume is not { IsOpen: true }) return false;
            return true;
        }
    }

    public void StartMatchConsumer(Func<JsonElement, string, string, string, Task> onMatch)
    {
        _onMatch = onMatch;
        if (string.IsNullOrEmpty(_url)) return;
        lock (_gate)
        {
            EnsureConsume();
            _consume?.Dispose();
            _consume = BindConsumer("refmsbench.ride-service.match.result", "match.result", () => _onMatch);
        }
    }

    public void StartPaymentConsumer(Func<JsonElement, string, string, string, Task> onPayment)
    {
        _onPayment = onPayment;
        if (string.IsNullOrEmpty(_url)) return;
        lock (_gate)
        {
            EnsureConsume();
            _payConsume?.Dispose();
            _payConsume = BindConsumer("refmsbench.ride-service.payment.result", "payment.result", () => _onPayment);
        }
    }

    IModel BindConsumer(string queue, string routingKey, Func<Func<JsonElement, string, string, string, Task>?> handler)
    {
        var ch = _consumeConn!.CreateModel();
        ch.QueueDeclare(queue, true, false, false, DeadLetterArgs());
        ch.QueueBind(queue, _exchange, routingKey);
        ch.BasicQos(0, ConsumerPrefetch, false);
        var consumer = new EventingBasicConsumer(ch);
        consumer.Received += (_, ea) =>
        {
            _ = Task.Run(async () =>
            {
                try
                {
                    var json = JsonSerializer.Deserialize<JsonElement>(Encoding.UTF8.GetString(ea.Body.ToArray()));
                    var fn = handler();
                    if (fn is not null)
                        await fn(json, Header(ea, "traceparent"), Header(ea, "correlation_id"), Header(ea, "run_id"));
                    lock (_gate)
                    {
                        if (ch.IsOpen) ch.BasicAck(ea.DeliveryTag, false);
                    }
                }
                catch
                {
                    lock (_gate)
                    {
                        if (ch.IsOpen) ch.BasicNack(ea.DeliveryTag, false, !ea.Redelivered);
                    }
                }
            });
        };
        ch.BasicConsume(queue, false, consumer);
        return ch;
    }

    static Dictionary<string, object> DeadLetterArgs() => new()
    {
        ["x-dead-letter-exchange"] = Environment.GetEnvironmentVariable("AMQP_DLX") ?? "refmsbench.dlx"
    };

    public bool PublishDraft(OutboxDraft draft)
    {
        if (string.IsNullOrEmpty(_url)) return true;
        var bytes = Encoding.UTF8.GetBytes(draft.Payload);
        lock (_pubGate)
        {
            if (_pubCh is null || !_pubCh.IsOpen) ConnectPublish();
            var props = _pubCh!.CreateBasicProperties();
            props.Persistent = true;
            props.MessageId = draft.MessageId;
            props.ContentType = "application/json";
            var headers = new Dictionary<string, object>
            {
                ["traceparent"] = Encoding.UTF8.GetBytes(draft.Traceparent),
                ["run_id"] = Encoding.UTF8.GetBytes(draft.RunId),
                ["correlation_id"] = Encoding.UTF8.GetBytes(draft.CorrelationId),
                ["message_id"] = Encoding.UTF8.GetBytes(draft.MessageId)
            };
            if (draft.CommandId != null) headers["command_id"] = Encoding.UTF8.GetBytes(draft.CommandId);
            if (draft.EventId != null) headers["event_id"] = Encoding.UTF8.GetBytes(draft.EventId);
            props.Headers = headers;
            try
            {
                _pubCh.BasicPublish(_exchange, draft.RoutingKey, props, bytes);
                _pubCh.WaitForConfirmsOrDie(PublishConfirmTimeout);
                return true;
            }
            catch
            {
                try
                {
                    ConnectPublish();
                    _pubCh!.BasicPublish(_exchange, draft.RoutingKey, props, bytes);
                    _pubCh.WaitForConfirmsOrDie(PublishConfirmTimeout);
                    return true;
                }
                catch
                {
                    return false;
                }
            }
        }
    }

    static string Header(BasicDeliverEventArgs ea, string name)
    {
        if (ea.BasicProperties.Headers is null || !ea.BasicProperties.Headers.TryGetValue(name, out var v))
            return "";
        return DecodeHeader(v);
    }

    public static string DecodeHeader(object? value) => value switch
        {
            byte[] bytes => Encoding.UTF8.GetString(bytes),
            BinaryTableValue binary => Encoding.UTF8.GetString(binary.Bytes),
            string text => text,
            _ => ""
        };

    void ConnectPublish()
    {
        try { _pubCh?.Dispose(); } catch { }
        try { _pubConn?.Dispose(); } catch { }
        var factory = new ConnectionFactory { Uri = new Uri(_url!), AutomaticRecoveryEnabled = true };
        _pubConn = factory.CreateConnection();
        _pubCh = _pubConn.CreateModel();
        _pubCh.ConfirmSelect();
        _pubCh.ExchangeDeclare(_exchange, "topic", true);
    }

    void EnsureConsume()
    {
        if (_consumeConn is { IsOpen: true }) return;
        ConnectConsume();
    }

    void ConnectConsume()
    {
        try { _consume?.Dispose(); } catch { }
        try { _payConsume?.Dispose(); } catch { }
        try { _consumeConn?.Dispose(); } catch { }
        var factory = new ConnectionFactory { Uri = new Uri(_url!), AutomaticRecoveryEnabled = false };
        _consumeConn = factory.CreateConnection();
        _consumeConn.ConnectionShutdown += (_, _) => RequestRebind();
    }

    void RequestRebind()
    {
        if (_disposed || string.IsNullOrEmpty(_url)) return;
        if (Interlocked.CompareExchange(ref _rebindFlag, 1, 0) != 0) return;
        _ = RebindUntilReady();
    }

    async Task RebindUntilReady()
    {
        try
        {
            while (!_disposed && !string.IsNullOrEmpty(_url))
            {
                try
                {
                    lock (_gate)
                    {
                        if (_disposed || string.IsNullOrEmpty(_url)) return;
                        ConnectConsume();
                        if (_onMatch != null)
                            _consume = BindConsumer("refmsbench.ride-service.match.result", "match.result", () => _onMatch);
                        if (_onPayment != null)
                            _payConsume = BindConsumer("refmsbench.ride-service.payment.result", "payment.result", () => _onPayment);
                    }
                    return;
                }
                catch
                {
                    await Task.Delay(TimeSpan.FromSeconds(2));
                }
            }
        }
        finally
        {
            Interlocked.Exchange(ref _rebindFlag, 0);
        }
    }

    public void Dispose()
    {
        lock (_gate)
        {
            _disposed = true;
            _consume?.Dispose();
            _payConsume?.Dispose();
            _consumeConn?.Dispose();
        }
        lock (_pubGate)
        {
            _pubCh?.Dispose();
            _pubConn?.Dispose();
        }
    }
}
