FROM node:22-alpine
RUN apk add --no-cache tzdata python3 make g++
ENV TZ=Europe/Moscow NODE_ENV=production PORT=3000 DATA_DIR=/app/data
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && apk del python3 make g++
COPY server.js ./
COPY public ./public
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["node", "server.js"]
