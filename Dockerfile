FROM node:20-alpine

ARG APP_VERSION=1.0.0
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown

LABEL org.opencontainers.image.title="Cloudflare Analytics Dashboard" \
      org.opencontainers.image.description="Self-hosted Cloudflare analytics dashboard" \
      org.opencontainers.image.source="https://github.com/BakaDolev/cloudflare-analytics-dash" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}"

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY . .

RUN mkdir -p /app/data

EXPOSE 8070

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget --no-verbose --tries=1 --spider http://localhost:8070/ || exit 1

CMD ["node", "server.js"]
