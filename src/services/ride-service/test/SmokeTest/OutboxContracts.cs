using RefMSBench.RideService;

namespace RefMSBench.RideService.Smoke;

static class OutboxContracts
{
    public static async Task Verify(MemoryRides store)
    {
        var draft = new OutboxDraft("match.request.command", "{}", "00-aa-bb-01", "corr-ob", "", "msg_ob_1", "cmd_ob", null, "aa", "bb", null);
        await store.Insert(new Ride("ride_ob", "psg_ob", "fare_ob", "pm_ob", 0, 0, 0, 0, "requested", "not_started", null, null), draft);
        var claimed = await store.ClaimUnpublished(8);
        Require(claimed.Any(row => row.MessageId == draft.MessageId), "outbox must retain unpublished rows");
        Require(!(await store.ClaimUnpublished(8)).Any(row => row.MessageId == draft.MessageId), "unpublished outbox rows must be claimed exclusively");
        await store.MarkPublished(draft.MessageId);
        await store.Insert(new Ride("ride_ob_replay", "psg_ob", "fare_ob", "pm_ob", 0, 0, 0, 0, "requested", "not_started", null, null), draft);
        Require(!(await store.ClaimUnpublished(8)).Any(row => row.MessageId == draft.MessageId), "published outbox rows must not be claimed");
    }

    static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }
}
