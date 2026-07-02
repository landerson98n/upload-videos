# OpenVid pipeline — linux/arm64 (Apple Silicon / M3 Max via Docker Desktop)
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ffmpeg \
    unzip \
    curl \
    ca-certificates \
    python3 \
    build-essential \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY pipeline.js rife-extend.js ./
COPY lib ./lib
COPY scripts ./scripts
COPY test ./test

RUN chmod +x scripts/*.sh \
  && mkdir -p data/zips hf_cache .extend_cache .convert_cache

ENV NODE_ENV=production \
    USE_WGET=false \
    EXTEND_METHOD=ffmpeg

ENTRYPOINT ["bash", "scripts/docker-entrypoint.sh"]
CMD ["node", "pipeline.js", "server"]
