FROM node:22-slim

WORKDIR /app

COPY package.json bun.lock* package-lock.json* ./
RUN npm install --production=false

COPY . .
RUN mkdir -p /app/data && npm run build

ENV NODE_ENV=production
ENV PORT=3000
# Default to synthetic fallback dataset (120 restaurants / 3,000 dishes, NOT official).
# Override with -e DATASET_MODE=dev or -e DATASET_MODE=official at runtime.
ENV DATASET_MODE=synthetic
ENV DATABASE_PATH=/app/data/twiggy.db

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
