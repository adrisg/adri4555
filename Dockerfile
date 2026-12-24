FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
ENV DB_PATH=/data/recetas.db
VOLUME /data
EXPOSE 3000
CMD ["node", "src/index.js"]
