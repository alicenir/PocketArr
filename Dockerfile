FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PAGE_HOST=0.0.0.0
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8484 8485
HEALTHCHECK --start-period=20s CMD wget -qO- "http://127.0.0.1:${PORT:-8484}/health" || exit 1
CMD ["node", "src/main.ts"]
