using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace RefMSBench.IdentityService;

public sealed class Jwt
{
    public const int AccessTokenTtlSeconds = 3600;

    readonly RSA _rsa;
    readonly string _kid;
    readonly string _issuer;
    readonly string _audience;

    Jwt(RSA rsa, string kid, string issuer, string audience)
    {
        _rsa = rsa;
        _kid = kid;
        _issuer = issuer;
        _audience = audience;
    }

    public static Jwt Load()
    {
        var kid = Env("JWT_KEY_ID");
        var issuer = Env("JWT_ISSUER");
        var audience = Env("JWT_AUDIENCE");
        var pem = Environment.GetEnvironmentVariable("JWT_PRIVATE_KEY");
        var file = Environment.GetEnvironmentVariable("JWT_PRIVATE_KEY_FILE");
        if (string.IsNullOrEmpty(pem) && !string.IsNullOrEmpty(file))
            pem = File.ReadAllText(file);
        if (string.IsNullOrEmpty(pem))
            throw new InvalidOperationException("missing JWT_PRIVATE_KEY");
        var rsa = RSA.Create();
        rsa.ImportFromPem(pem);
        return new Jwt(rsa, kid, issuer, audience);
    }

    public string Sign(string sub, string role, string email, int expiresIn = AccessTokenTtlSeconds)
    {
        var header = B64Url(JsonSerializer.Serialize(new { alg = "RS256", typ = "JWT", kid = _kid }));
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var payload = B64Url(JsonSerializer.Serialize(new
        {
            sub,
            role,
            email,
            iss = _issuer,
            aud = _audience,
            iat = now,
            nbf = now,
            exp = now + expiresIn
        }));
        var data = Encoding.ASCII.GetBytes($"{header}.{payload}");
        var sig = _rsa.SignData(data, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        return $"{header}.{payload}.{B64Url(sig)}";
    }

    public object Jwks()
    {
        var p = _rsa.ExportParameters(false);
        return new
        {
            keys = new[]
            {
                new
                {
                    kty = "RSA",
                    use = "sig",
                    alg = "RS256",
                    kid = _kid,
                    n = B64Url(p.Modulus!),
                    e = B64Url(p.Exponent!)
                }
            }
        };
    }

    static string Env(string name) =>
        Environment.GetEnvironmentVariable(name)
        ?? throw new InvalidOperationException($"missing required environment variable {name}");

    static string B64Url(string s) => B64Url(Encoding.UTF8.GetBytes(s));

    static string B64Url(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
