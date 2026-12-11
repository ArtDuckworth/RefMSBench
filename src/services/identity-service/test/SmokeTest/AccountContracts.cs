using RefMSBench.IdentityService;

namespace RefMSBench.IdentityService.Smoke;

static class AccountContracts
{
    public static async Task Verify()
    {
        var store = new MemoryAccounts();
        var original = new Account("psg_first", " Rider@Example.com ", "hash", "passenger", "active");
        Require(await store.Insert(original), "first insert");
        Require(!await store.Insert(original with { Email = "another@example.com" }), "duplicate user id accepted");
        Require(await store.ByEmail("another@example.com") is null, "failed insert leaked email index");
        Require((await store.ById("psg_first"))!.Email == "rider@example.com", "stored email not normalized");
        Require((await store.ByEmail(" RIDER@example.com "))!.UserId == "psg_first", "normalized lookup failed");

        var attempts = Enumerable.Range(0, 16).Select(i => Task.Run(() =>
            store.Insert(original with { UserId = $"psg_{i}", Email = "race@example.com" }))).ToArray();
        Require((await Task.WhenAll(attempts)).Count(inserted => inserted) == 1, "concurrent email inserts were not unique");
        var winner = (await store.ByEmail("race@example.com"))!;
        Require(await store.ById(winner.UserId) == winner, "account indexes disagree");
    }

    static void Require(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }
}
