# syntax=docker/dockerfile:1
#
# The web version's image (IR-14): the app's progressive web app build, its public pages (features, prices, terms,
# refund policy, privacy) and /healthz, behind unprivileged nginx on port 8080. yggdrasil builds it from the
# repository's root for each environment; the build-web check builds and probes it (ci/build-web.sh):
#
#   docker build -f apps/app/web/Dockerfile -t mosaic-ui-web --build-arg VITE_MOSAIC_API_URL=https://api.example.com .
#
# Every VITE_* build argument is compiled into the bundle and readable by anyone who loads the page: all four are
# public values (Operations & Infrastructure Document §3). Never pass a secret as a build argument.

# Build stage: the repository's pinned Node.js, and its lockfile.
FROM node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS build

WORKDIR /mosaic-ui

# The manifests first, so a change to the sources only reuses the installed packages. No package's install script
# runs: the web build needs none.
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/app/package.json apps/app/
COPY apps/cli/package.json apps/cli/
COPY apps/app/stubs/no-mermaid-to-excalidraw/package.json apps/app/stubs/no-mermaid-to-excalidraw/
RUN npm ci --no-audit --no-fund --ignore-scripts

COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/app apps/app

# The hosted server's address (empty: none, and the app says no server is configured), and the public client
# identifiers of the drives' sign-ins.
ARG VITE_MOSAIC_API_URL=
ARG VITE_GOOGLE_CLIENT_ID=
ARG VITE_DROPBOX_APP_KEY=
ARG VITE_MICROSOFT_CLIENT_ID=

# The server configuration lets the page connect to the server's origin, taken from the same argument: only an
# https URL with a plain host name (or none) reaches it, so anything else fails the build here.
RUN api_origin="$(printf '%s' "$VITE_MOSAIC_API_URL" \
      | sed -nE 's#^(https://[A-Za-z0-9.-]+(:[0-9]+)?)(/[^[:space:]]*)?$#\1#p')"; \
    if [ -n "$VITE_MOSAIC_API_URL" ] && [ -z "$api_origin" ]; then \
      echo "VITE_MOSAIC_API_URL must be an https URL" >&2; exit 1; \
    fi; \
    sed "s#@MOSAIC_API_ORIGIN@#${api_origin}#" apps/app/web/nginx.conf > /mosaic-ui/nginx.conf

RUN VITE_MOSAIC_API_URL="$VITE_MOSAIC_API_URL" VITE_GOOGLE_CLIENT_ID="$VITE_GOOGLE_CLIENT_ID" \
    VITE_DROPBOX_APP_KEY="$VITE_DROPBOX_APP_KEY" VITE_MICROSOFT_CLIENT_ID="$VITE_MICROSOFT_CLIENT_ID" \
    npm run build --workspace @mosaic/app

# Runtime stage: static files behind unprivileged nginx on port 8080.
FROM nginxinc/nginx-unprivileged:1.31.7-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e

COPY --from=build /mosaic-ui/nginx.conf /etc/nginx/conf.d/default.conf
# The build holds the public pages too (pages/, rendered by scripts/public-pages.ts from the app's components).
COPY --from=build /mosaic-ui/apps/app/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
