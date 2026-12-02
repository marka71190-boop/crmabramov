FROM node:22-alpine
ENV TZ=Europe/Moscow NODE_ENV=production PORT=3000 DATA_DIR=/app/data
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.js db.js sms.js ./
COPY public ./public
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
