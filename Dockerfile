# Build from the repository root:
#   docker build -f backend/Dockerfile -t brightpod .
FROM node:20-alpine
WORKDIR /app

COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev

COPY backend/ ./
COPY frontend/ /frontend

ENV NODE_ENV=production PORT=3000 TRUST_PROXY=true FRONTEND_DIR=/frontend SERVE_FRONTEND=true
EXPOSE 3000
USER node
CMD ["node", "server.js"]
