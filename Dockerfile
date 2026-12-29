FROM node:22-alpine

WORKDIR /app

# 本项目零第三方依赖，无需 npm install
COPY package.json server.js ./
COPY public ./public
COPY data/db.json ./data/db.json
COPY data/seed.json ./data/seed.json
COPY data/uploads ./data/uploads

ENV DATA_DIR=/app/data
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
