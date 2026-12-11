# syntax=docker/dockerfile:1
FROM node:24.18.0-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d AS base
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY fare.proto ./fare.proto

FROM base AS test
COPY test ./test
RUN node --test

FROM base AS runtime
ENV NODE_ENV=production
ENTRYPOINT ["node", "src/main.js"]
