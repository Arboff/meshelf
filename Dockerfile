# The build runs on this computer's own processor; its result works on every one.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# Some hosts set NODE_ENV=production while building, which would leave out the build tools.
RUN npm ci --include=dev
COPY . .
RUN npm run typecheck && npm run build && npm prune --omit=dev

FROM node:24-alpine
LABEL org.opencontainers.image.title="Meshelf" \
      org.opencontainers.image.description="Self-hosted STL library and 3D model viewer that also splits models for printing, with realistic renders, print simulation and measuring" \
      org.opencontainers.image.url="https://github.com/Arboff/meshelf" \
      org.opencontainers.image.source="https://github.com/Arboff/meshelf"
ENV NODE_ENV=production PORT=3865 DATA_DIR=/data RUN_AS_UID=1000
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY server ./server
COPY shared ./shared
EXPOSE 3865
HEALTHCHECK --interval=30s --timeout=4s --start-period=8s --start-interval=1s \
  CMD wget -qO- http://127.0.0.1:3865/api/health || exit 1
CMD ["node", "server/index.ts"]
