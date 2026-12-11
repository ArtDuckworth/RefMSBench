# syntax=docker/dockerfile:1
FROM node:24.18.0-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d AS test
WORKDIR /ui
COPY --from=ui-common /shared/lib ./shared/lib
COPY --from=ui-common /shared/test ./shared/test
RUN node --test shared/test/*.test.mjs

FROM node:24.18.0-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d AS build
WORKDIR /ui
COPY --from=ui-common /package.json /package-lock.json ./
COPY --from=ui-common /shared/package.json ./shared/
RUN npm ci --workspace=@refmsbench/ui-shared
COPY --from=ui-common /shared ./shared
COPY . ./app
WORKDIR /ui/app
ARG NUXT_PUBLIC_GATEWAY_URL=http://localhost:8080
ARG NUXT_PUBLIC_POLL_MS=2000
ENV NUXT_PUBLIC_GATEWAY_URL=$NUXT_PUBLIC_GATEWAY_URL NUXT_PUBLIC_POLL_MS=$NUXT_PUBLIC_POLL_MS
COPY --from=ui-common /nginx.conf /render-nginx.mjs /ui/
RUN npm run build && node /ui/render-nginx.mjs > /ui/default.conf

FROM nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10 AS runtime
COPY --from=build /ui/default.conf /etc/nginx/conf.d/default.conf
COPY --from=build /ui/app/.output/public /usr/share/nginx/html
EXPOSE 80
