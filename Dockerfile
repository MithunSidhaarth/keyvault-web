# Builds the unmodified keyvault Axum server from the upstream repository at a
# pinned commit, then runs it behind a small proxy that lets it serve public
# traffic. No Rust source is changed.
FROM rust:1-slim-bookworm AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ARG KEYVAULT_COMMIT=c742f36e2c09b3c20e15f67a96738796d256b253
RUN git clone https://github.com/integral-830/keyvault /src \
 && cd /src \
 && git checkout --detach "$KEYVAULT_COMMIT" \
 && test -z "$(git status --porcelain)"
WORKDIR /src
RUN cargo build --release --locked

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /src/target/release/keyvault ./keyvault
COPY proxy.mjs ./proxy.mjs
ENV PORT=8080 \
    MAX_BODY_MB=25
EXPOSE 8080
CMD ["node", "proxy.mjs"]
