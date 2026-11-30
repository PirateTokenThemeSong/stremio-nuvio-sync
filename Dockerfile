FROM oven/bun:1.3-alpine

WORKDIR /app
COPY package.json tsconfig.json ./
COPY src ./src
COPY public ./public

ENV PORT=8090 \
    DATA_DIR=/data

RUN mkdir -p /data

VOLUME ["/data"]
EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD bun -e "const r = await fetch('http://127.0.0.1:8090/api/health'); if (!r.ok) process.exit(1)"

CMD ["bun", "run", "src/server.ts"]
