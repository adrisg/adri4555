FROM node:22-slim AS node
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# Python hace falta para yt-dlp, que lee la descripción, los subtítulos y los comentarios de los vídeos.
FROM python:3.13-slim
# Cambia cada semana para que instalar.sh actualice yt-dlp: las webs de vídeo cambian a menudo.
ARG YTDLP_SEMANA=
RUN echo "yt-dlp $YTDLP_SEMANA" && pip install -q --no-cache-dir --root-user-action ignore "yt-dlp[default]"
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=node /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public
COPY licenses ./licenses
# La app no necesita permisos de administrador, solo escribir en /data.
# El usuario 1000 es el mismo de las versiones anteriores: conserva el acceso a las recetas.
RUN useradd --uid 1000 --create-home recetario && mkdir /data && chown recetario /data
USER recetario
ENV PORT=3000 DB_PATH=/data/recetas.db
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/salud').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/index.js"]
