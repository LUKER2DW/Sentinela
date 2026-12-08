# Sentinela: one image, two roles (`serve` and `record`, ADR-0007).
# Base images pinned by digest (AGENTS.md §2, SECURITY.md rule 7).

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
# The System page shows the changelog (web/src/components/Changelog.tsx).
COPY CHANGELOG.md /src/CHANGELOG.md
RUN npm run build

FROM golang:1.26.11-trixie@sha256:9d04cecbc3a5e9781700b86e19d52cb120f13a4bd201f5efb35de29e4c25ba1d AS go
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
COPY internal ./internal
COPY web/embed.go ./web/embed.go
COPY --from=web /src/web/dist ./web/dist
ARG VERSION=dev
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /out/sentinela ./cmd/sentinela

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
# ffmpeg/ffprobe from Debian: copy-only recording, audio-only AAC (ADR-0006).
# upgrade: Debian security fixes published after the pinned base image.
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 1000 --user-group --no-create-home --shell /usr/sbin/nologin sentinela
COPY --from=go /out/sentinela /usr/local/bin/sentinela
USER 1000:1000
ENV TZ=UTC SENTINELA_CONFIG=/etc/sentinela/config.yaml
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/sentinela"]
CMD ["serve"]
