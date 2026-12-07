FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY public ./public

ENV NODE_ENV=production
ENV PORT=8080

RUN addgroup --system app && adduser --system --ingroup app app
USER app

EXPOSE 8080

CMD ["node", "server/index.js"]
