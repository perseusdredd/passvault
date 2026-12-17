# PassVault sync server + web app (/app/). Build from the repo root: docker build -f server/Dockerfile .
FROM node:24-alpine AS web
WORKDIR /src
COPY package.json package-lock.json ./
# no postinstall (wxt prepare): only the web build runs here
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src/ ./src/
COPY desktop/ ./desktop/
COPY web/ ./web/
COPY scripts/build-info.mjs ./scripts/
# build stamp for Settings > Sürüm (commit only when the builder passes SOURCE_COMMIT)
ARG SOURCE_COMMIT=
ENV SOURCE_COMMIT=$SOURCE_COMMIT TZ=Europe/Istanbul
RUN npx vite build -c web/vite.config.ts

FROM node:24-alpine
WORKDIR /app
RUN npm i -g tsx@4 && mkdir /data && chown node /data
COPY server/ ./server/
COPY --from=web /src/dist-web/ ./web/
ENV NODE_ENV=production PORT=8787 TRUST_PROXY=1 ANON_ACCOUNTS=0 WEB_DIR=/app/web HSTS=1 \
    DATA_FILE=/data/blobs.json USERS_FILE=/data/users.json SHARES_FILE=/data/shares.json
VOLUME /data
USER node
EXPOSE 8787
CMD ["tsx", "server/index.ts"]
