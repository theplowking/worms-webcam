# One container: builds the client, then runs the game server, which also serves the client.
FROM node:22-slim
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/sim/package.json packages/sim/
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080
CMD ["npm", "run", "start", "-w", "@wrigglers/server"]
