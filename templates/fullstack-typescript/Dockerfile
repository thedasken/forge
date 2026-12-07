FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS toolchain
RUN npm install --global --ignore-scripts pnpm@12.26.0 \
    && mkdir /node-runtime \
    && cp -L /usr/lib/*-linux-gnu/libatomic.so.1 /node-runtime/
WORKDIR /app

FROM toolchain AS workspace
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/client/package.json packages/client/
RUN pnpm install --frozen-lockfile

FROM workspace AS api-build
COPY tsconfig.json ./
COPY packages/contracts/ packages/contracts/
COPY apps/api/ apps/api/
RUN pnpm exec tsc --project packages/contracts/tsconfig.json --noEmit false --rootDir packages/contracts/src --outDir packages/contracts/dist \
    && pnpm exec tsc --project apps/api/tsconfig.build.json \
    && find apps/api/drizzle/meta -type f ! -name _journal.json -delete

FROM toolchain AS api-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --prod --frozen-lockfile \
    && printf '{"type":"module"}\n' > apps/api/package.json \
    && printf '{"type":"module","exports":"./dist/index.js"}\n' > packages/contracts/package.json

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS api
WORKDIR /app/apps/api
ENV NODE_ENV=production
COPY --from=toolchain /usr/local/bin/node /usr/local/bin/node
COPY --from=toolchain /usr/local/LICENSE /usr/local/share/licenses/node/LICENSE
COPY --from=toolchain /usr/share/doc/libatomic1/copyright /usr/local/share/licenses/libatomic1/copyright
COPY --from=toolchain /node-runtime/libatomic.so.1 /usr/lib/libatomic.so.1
COPY --from=api-deps /app/node_modules /app/node_modules
COPY --from=api-deps /app/apps/api /app/apps/api
COPY --from=api-deps /app/packages/contracts /app/packages/contracts
COPY --from=api-build /app/apps/api/dist ./dist
COPY --from=api-build /app/apps/api/drizzle ./drizzle
COPY --from=api-build /app/packages/contracts/dist /app/packages/contracts/dist
USER 1000:1000
CMD ["node", "dist/server.js"]

FROM workspace AS web-build
COPY tsconfig.json ./
COPY apps/web/ apps/web/
COPY packages/contracts/ packages/contracts/
COPY packages/client/ packages/client/
RUN pnpm --filter @forge/web build

FROM nginx:1.30.8-alpine@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3 AS frontend
COPY deployment/nginx.conf /etc/nginx/nginx.conf
COPY --from=web-build /app/apps/web/dist /srv/forge
USER nginx
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]
