# syntax=docker/dockerfile:1
# Identity service runtime image.

FROM mcr.microsoft.com/dotnet/sdk:10.0@sha256:35d40304542c8689331f8cab17c65926cdf48fe711e289321d71924b230a7d29 AS base
ENV DOTNET_NOLOGO=true \
    DOTNET_CLI_TELEMETRY_OPTOUT=true
WORKDIR /src
COPY global.json ./
COPY identity-service.csproj packages.lock.json ./
COPY test/SmokeTest/SmokeTest.csproj test/SmokeTest/
RUN dotnet restore identity-service.csproj --locked-mode
COPY . .

FROM base AS test
RUN dotnet run --project test/SmokeTest/SmokeTest.csproj -c Release

FROM base AS publish
RUN dotnet publish identity-service.csproj -c Release -o /app/publish --no-self-contained

FROM mcr.microsoft.com/dotnet/aspnet:10.0@sha256:2d584d8147faddb0d678c5748d47953e5b8e18621ed4fb7049a91381d9d7746f AS runtime
WORKDIR /app
COPY --from=publish /app/publish .
ENTRYPOINT ["dotnet", "identity-service.dll"]
