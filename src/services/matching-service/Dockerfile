# syntax=docker/dockerfile:1
FROM golang:1.26.5@sha256:705e964a93a2fd2e75c7d59bb7d781b57e30f12293ffde5175c69229e18fb678 AS base
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends protobuf-compiler && rm -rf /var/lib/apt/lists/*
RUN go install google.golang.org/protobuf/cmd/protoc-gen-go@v1.36.6 \
 && go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@v1.5.1
ENV PATH="/go/bin:${PATH}"
COPY go.mod go.sum ./
COPY driver.proto location.proto ./
RUN mkdir -p driverpb locationpb \
 && protoc --go_out=driverpb --go_opt=paths=source_relative --go-grpc_out=driverpb --go-grpc_opt=paths=source_relative driver.proto \
 && protoc --go_out=locationpb --go_opt=paths=source_relative --go-grpc_out=locationpb --go-grpc_opt=paths=source_relative location.proto
RUN go mod download
COPY cmd ./cmd

FROM base AS test
RUN go test ./...

FROM base AS build
RUN CGO_ENABLED=0 GOOS=linux go build -o /out/server ./cmd/server

FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab AS runtime
COPY --from=build /out/server /server
ENTRYPOINT ["/server"]
