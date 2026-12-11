using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using RefMSBench.IdentityService;

namespace RefMSBench.IdentityService.Smoke;

sealed class IdentitySmoke
{
    const string AdminPort = "19081";
    const string HttpPort = "18081";

    public async Task Run()
    {
        await AccountContracts.Verify();
        Environment.SetEnvironmentVariable("ADMIN_PORT", AdminPort);
        Environment.SetEnvironmentVariable("HTTP_PORT", HttpPort);
        Environment.SetEnvironmentVariable("JWT_ISSUER", "refmsbench");
        Environment.SetEnvironmentVariable("JWT_AUDIENCE", "refmsbench");
        Environment.SetEnvironmentVariable("JWT_KEY_ID", "k1");
        using (var rsa = RSA.Create(2048))
            Environment.SetEnvironmentVariable("JWT_PRIVATE_KEY", rsa.ExportPkcs8PrivateKeyPem());

        var app = new App(new MemoryAccounts()).Build([], "identity-service");
        await app.StartAsync();
        try
        {
            using var admin = IdentityApi.Local(int.Parse(AdminPort));
            using var http = IdentityApi.Local(int.Parse(HttpPort));
            await ProveHealth(admin);
            await ProveJwks(http);
            await ProveRegisterLogin(http);
        }
        finally
        {
            await app.StopAsync();
        }
        await TelemetryContracts.Verify();
        Console.WriteLine("OK: health + register/login contracts");
    }

    static async Task ProveHealth(IdentityApi admin)
    {
        Require((await admin.Get("/healthz")).StatusCode == HttpStatusCode.OK, "healthz");
        Require((await admin.Get("/readyz")).StatusCode == HttpStatusCode.OK, "readyz");
        Require((await admin.GetString("/metrics")).Contains("refmsbench_up"), "metrics missing refmsbench_up");
    }

    static async Task ProveJwks(IdentityApi http)
    {
        var jwks = await http.GetJson("/.well-known/jwks.json");
        Require(jwks.GetProperty("keys").GetArrayLength() == 1, "jwks missing key");
    }

    static async Task ProveRegisterLogin(IdentityApi http)
    {
        foreach (var email in new[] { "", "   ", "not-an-email", "Display Name <rider@example.com>" })
        {
            using var invalid = await http.Post("/identities/register", new { email, password = "correct-horse-battery", role = "passenger" });
            Require(invalid.StatusCode == HttpStatusCode.BadRequest, "invalid email accepted");
        }
        var register = await http.Post("/identities/register", new
        {
            email = "rider@example.com",
            password = "correct-horse-battery",
            role = "passenger"
        });
        Require(register.StatusCode == HttpStatusCode.Created, $"register returned {(int)register.StatusCode}");
        var created = await register.Content.ReadFromJsonAsync<JsonElement>();
        Require(created.GetProperty("role").GetString() == "passenger", "register role");
        Require(created.GetProperty("userId").GetString()!.StartsWith("psg_"), "register id");

        var dup = await http.Post("/identities/register", new
        {
            email = "rider@example.com",
            password = "correct-horse-battery",
            role = "passenger"
        });
        Require(dup.StatusCode == HttpStatusCode.Conflict, $"duplicate returned {(int)dup.StatusCode}");

        var bad = await http.Post("/identities/login", new { email = "rider@example.com", password = "wrong-password-1" });
        Require(bad.StatusCode == HttpStatusCode.Unauthorized, $"bad login returned {(int)bad.StatusCode}");

        var login = await http.Post("/identities/login", new
        {
            email = "rider@example.com",
            password = "correct-horse-battery"
        });
        Require(login.StatusCode == HttpStatusCode.OK, $"login returned {(int)login.StatusCode}");
        var body = await login.Content.ReadFromJsonAsync<JsonElement>();
        Require(body.GetProperty("tokenType").GetString() == "Bearer", "tokenType");
        Require(!string.IsNullOrEmpty(body.GetProperty("accessToken").GetString()), "accessToken");
        Require(body.GetProperty("user").GetProperty("email").GetString() == "rider@example.com", "login user");

        var adminLogin = await http.Post("/identities/login", new
        {
            email = "admin@refmsbench.local",
            password = "refmsbench-admin"
        });
        Require(adminLogin.StatusCode == HttpStatusCode.OK, $"admin login returned {(int)adminLogin.StatusCode}");
        var adminBody = await adminLogin.Content.ReadFromJsonAsync<JsonElement>();
        Require(adminBody.GetProperty("user").GetProperty("role").GetString() == "admin", "admin role");
        Require(adminBody.GetProperty("user").GetProperty("userId").GetString()!.StartsWith("adm_"), "admin id");

        var passengerLogin = await http.Post("/identities/login", new
        {
            email = "passenger@refmsbench.local",
            password = "correct-horse-battery"
        });
        Require(passengerLogin.StatusCode == HttpStatusCode.OK, $"demo passenger login returned {(int)passengerLogin.StatusCode}");
        var passengerBody = await passengerLogin.Content.ReadFromJsonAsync<JsonElement>();
        Require(passengerBody.GetProperty("user").GetProperty("userId").GetString() == "psg_1001", "demo passenger id");

        var driverLogin = await http.Post("/identities/login", new
        {
            email = "driver@refmsbench.local",
            password = "correct-horse-battery"
        });
        Require(driverLogin.StatusCode == HttpStatusCode.OK, $"demo driver login returned {(int)driverLogin.StatusCode}");
        var driverBody = await driverLogin.Content.ReadFromJsonAsync<JsonElement>();
        Require(driverBody.GetProperty("user").GetProperty("userId").GetString() == "drv_1001", "demo driver id");

        var registerAdmin = await http.Post("/identities/register", new
        {
            email = "other-admin@example.com",
            password = "correct-horse-battery",
            role = "admin"
        });
        Require(registerAdmin.StatusCode == HttpStatusCode.BadRequest, "public register must not create admin");

        Require(
            Passwords.Verify(
                "correct-horse-battery",
                "pbkdf2$100000$qqqqqqqqqqqqqqqqqqqqqg==$FZmDokM/wD9s25Xt2qZxZQm3zhRVtlh/o/AKQpRSDu8="),
            "SQL passenger hash");
        Require(
            Passwords.Verify(
                "correct-horse-battery",
                "pbkdf2$100000$u7u7u7u7u7u7u7u7u7u7uw==$D6U74Z6FumHge6DQ7GW80eRB/SqW9jYBuCNU9+e14VQ="),
            "SQL driver hash");
        Require(
            Passwords.Verify(
                "refmsbench-admin",
                "pbkdf2$100000$zMzMzMzMzMzMzMzMzMzMzA==$Jo3e2knHDUJG9c6VWpSDrviCV7E/+rsPx0g6K2y4PNo="),
            "SQL admin hash");
        Require(!Passwords.Verify("correct-horse-battery", "pbkdf2$100000$not-base64!!$also-not"), "malformed salt");
        Require(!Passwords.Verify("correct-horse-battery", "pbkdf2$notanint$qqqqqqqqqqqqqqqqqqqqqg==$FZmDokM/wD9s25Xt2qZxZQm3zhRVtlh/o/AKQpRSDu8="), "malformed iterations");
        Require(!Passwords.Verify("correct-horse-battery", "pbkdf2$0$qqqqqqqqqqqqqqqqqqqqqg==$FZmDokM/wD9s25Xt2qZxZQm3zhRVtlh/o/AKQpRSDu8="), "zero iterations");
    }

    static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }
}
