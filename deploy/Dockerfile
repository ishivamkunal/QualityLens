# QualityLens server edition. Built from the repository root:
#   docker compose -f deploy/compose.yaml build
# One image, two roles: the server (default) and the egress filter.

# ── The native engine ───────────────────────────────────────────────────────
FROM rust:1-bookworm AS qlens
WORKDIR /src
COPY native/ ./
RUN cargo build --release --locked && ./target/release/qlens --version

# ── Node.js, with the TLS library the native engine uses ────────────────────
FROM node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 && rm -rf /var/lib/apt/lists/*

# ── Exactly the files that run, and the pinned browser ──────────────────────
FROM base AS stage
WORKDIR /src
ENV PLAYWRIGHT_BROWSERS_PATH=/browsers PUPPETEER_SKIP_DOWNLOAD=1
COPY package.json package-lock.json ./
COPY forks/ ./forks/
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund
RUN node node_modules/playwright/cli.js install chromium --only-shell
COPY . .
COPY --from=qlens /src/target/release/qlens ./native/target/release/qlens
RUN node scripts/desktop-stage.cjs --server /out

# ── The image that runs ─────────────────────────────────────────────────────
FROM base
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/browsers QL_SERVER_DATA=/data QL_SERVER_HOST=0.0.0.0 QL_SERVER_PORT=8080 QL_BROWSER_SANDBOX=1
WORKDIR /app
COPY --from=stage /out/app/ /app/
COPY --from=stage /out/browsers/ /browsers/
# Chromium's system libraries and fonts, as Playwright lists them.
RUN node node_modules/playwright/cli.js install-deps chromium \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --uid 10001 --create-home --shell /usr/sbin/nologin ql \
  && mkdir -p /data && chown ql:ql /data
# Chromium's sandbox needs a user that is not root.
USER ql
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "cli.js", "serve"]
