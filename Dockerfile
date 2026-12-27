# Debian 13: el binario de mediasoup para kernel 7 exige glibc 2.38 o superior.
FROM node:22-trixie-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev && mkdir -p data && chown node:node data
USER node
VOLUME /app/data
EXPOSE 3000 44444/udp 44444/tcp
CMD ["node", "server/index.js"]
