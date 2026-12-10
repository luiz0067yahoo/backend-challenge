FROM oven/bun:1.1-alpine

WORKDIR /app

COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile || bun install

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts

EXPOSE 3000

CMD ["sh", "-c", "bun run migrate:up && bun run src/main.ts"]
