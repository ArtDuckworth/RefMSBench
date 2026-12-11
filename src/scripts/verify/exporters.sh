#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."

run() {
  local image
  image=$(python3 -m src.scripts.dev.images resolve "$1")
  shift
  tar -C src/shared/telemetry --exclude=bin --exclude=obj -cf - node go dotnet tests |
    docker run --rm -i -w /tmp/tests --entrypoint sh "$image" -c 'tar -xf - && exec "$@"' sh "$@"
}

run node:24.18.0-slim node --test tests/otlp.test.mjs
run golang:1.26.5 go -C go test -race -v -timeout 30s otlp.go otlp_test.go
run mcr.microsoft.com/dotnet/sdk:10.0 dotnet run --project tests/dotnet/TelemetryTests.csproj -c Release
