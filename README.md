# Recetario

App para Android: compartes una receta desde cualquier aplicación y queda guardada con sus ingredientes y pasos, lista para que el móvil te la lea mientras cocinas.

## Cómo funciona

- **Webs:** la IA (Claude Haiku 5.5) ordena la receta y redacta los pasos sin quitar detalles. Si la IA falla y la web publica los datos de la receta, se guardan tal cual.
- **Vídeos de YouTube, TikTok, Instagram y Facebook:** se leen la descripción, los subtítulos y los comentarios del autor, según lo que permita cada web. Instagram y Facebook a menudo exigen iniciar sesión: en ese caso, comparte capturas. En los de hasta 5 minutos, además, se miran los fotogramas y, si no hay subtítulos, se transcribe el audio en tu propio servidor. Cada receta indica de dónde se ha leído.
- **Textos y fotos:** los lee la IA.
- **Cola de lectura:** lo compartido aparece al momento con su miniatura y se lee en segundo plano, de una en una.
- **Cada enlace se lee una vez:** la lectura original se guarda aparte, y se reutiliza sin gastar IA aunque la receta se edite o se borre. Volver a leerlo es cosa de los administradores; los demás lo piden desde la receta.
- **La misma receta en varios recetarios** es una sola hasta que alguien edita la suya. La versión editada cuelga de la original, y se puede volver a ella.
- **Todas las recetas:** los administradores ven en Cuenta → Recetas las originales y las modificadas de todas las cuentas.
- **Miniaturas con la comida:** de los vídeos y las fotos compartidas, la IA elige la imagen donde mejor se ve el plato y se recorta alrededor de él. Se guarda en el servidor, así que no caduca.
- **Idioma de las recetas:** cada cuenta elige el suyo. Las recetas en otro idioma se pueden traducir con un botón; la traducción se guarda y vale para todos, sin tocar la original. A los administradores les salen en Cuenta → Recetas las que no están en español, para que decidan cuáles traducir.
- **Descubrir:** las recetas que lee la app se publican para las demás cuentas, avisando antes. Las escritas a mano, solo si su autor quiere. Cada una dice de dónde se ha leído o quién la ha creado. Los administradores pueden ocultar cualquiera.
- **Compartir:** cada receta puede tener un enlace para verla sin cuenta. Quien tiene cuenta puede guardarse una copia. El enlace se quita cuando se quiera.
- **Calorías y macros:** por ración, de la fuente o calculadas por la IA. Se pueden poner o corregir a mano. Calcularlas en una receta que no las trae lo piden los usuarios y lo aceptan los administradores.
- **Límite de lecturas:** cada usuario puede leer 30 recetas al mes con la IA. Los administradores, que no tienen límite, cambian ese número para todos o para cada uno, y pueden dar lecturas extra.
- **Calendario:** planifica las comidas de la semana con recetas o texto libre, y compártelo. Los administradores del calendario deciden qué se come y los demás reaccionan. Se eligen cuántas comidas hay al día, su nombre y su orden.
- **Lista de la compra:** junta los ingredientes de las recetas del calendario entre dos fechas y suma las cantidades, sin gastar lecturas de la IA. La comparte toda la gente del calendario.
- **Utensilios:** filtros para encontrar recetas por horno, airfryer, sartén y otros.
- **Editar:** cada receta la puede corregir quien la añadió o quien creó el recetario.
- **Volver a leer:** en cada receta que viene de un enlace, repite la lectura.
- **Voz:** usa la del propio móvil. «Siguiente» lee el paso siguiente.

## Cuentas y recetarios

- La primera instalación crea el administrador `recipe` y muestra su contraseña una sola vez, en la consola. El nombre y la contraseña se cambian en la app, en **Cuenta**.
- Los administradores invitan desde **Cuenta → Usuarios** con un código o un enlace. Cada invitación sirve para una cuenta y caduca a los 7 días. Invita solo a quien quieras dejar entrar: el gasto de IA de todas las cuentas va a tu clave.
- También pueden crear usuarios directamente y nombrar a otros administradores.
- De las contraseñas, invitaciones y sesiones solo se guarda el hash. Las recetas se guardan sin cifrar.
- Cada cuenta tiene un recetario privado, **Mis recetas**. Ahí llega todo lo que compartes desde otras apps.
- Puedes crear más recetarios y añadir cuentas por su nombre de usuario. Todos sus miembros ven las recetas y añaden otras.
- Borra una receta quien la añadió o quien creó el recetario.
- Copiar una receta crea una copia independiente.
- No se pide correo, así que una contraseña olvidada solo se cambia desde el servidor: `sudo docker compose exec recetario node src/admin.js NOMBRE` muestra una nueva.

El contenido que lee la IA (texto o fotos) se envía a la API de Anthropic. Las recetas se guardan en tu servidor.

## Probarlo en un ordenador

Necesitas Node 22.13 o posterior.

```sh
npm ci
cp .env.example .env   # escribe ANTHROPIC_API_KEY, si la tienes
npm run admin          # crea el administrador y muestra su contraseña
npm start
```

Abre http://localhost:3000. La clave se crea en https://platform.claude.com. Tiene coste por uso; conviene poner un límite de gasto.

## Instalarlo con Docker

**En Proxmox, todo automático:** `deploy/proxmox.sh`, ejecutado como root en la consola del nodo, crea la máquina virtual, instala Docker y arranca la app. Después solo queda el paso 3. Para hacerlo a mano:

**1. Máquina.** Necesitas Docker con Compose. En Proxmox, lo recomendable es una máquina virtual (Debian 12 o 13, 3 GB de memoria, 12 GB de disco, IP fija y procesador de tipo `host`) mejor que un contenedor LXC.

**2. Aplicación.** Copia el proyecto a la máquina y, dentro de su carpeta, ejecuta:

```sh
bash instalar.sh
```

Pide la clave de IA, arranca la app y muestra la dirección interna y, la primera vez, la contraseña del administrador. La clave y el puerto quedan en el archivo `.env`; si lo cambias, repite el comando.

**Botón de actualizar (opcional).** `sudo bash deploy/boton-actualizar.sh activar` hace que la máquina busque versiones nuevas en la rama instalada, normalmente `main`, cada 6 horas. Los administradores las ven en **Cuenta → App** y las instalan con un botón. También pueden instalar otra rama de GitHub para probarla, y volver después a `main`: usa las mismas recetas, y se muestran solo las que tienen algo que `main` no tiene. La app no controla Docker: solo deja un aviso que recoge un servicio de la máquina. Si la versión nueva no arranca, se vuelve a la anterior. Se quita con `quitar` en lugar de `activar`.

**3. nginx.** Android solo instala la app si hay **HTTPS**.

- *nginx normal:* usa `deploy/nginx.conf` cambiando el dominio y la IP. Después:

  ```sh
  ln -s /etc/nginx/sites-available/recetario /etc/nginx/sites-enabled/
  nginx -t && systemctl reload nginx
  certbot --nginx -d recetas.example.com
  ```

- *Nginx Proxy Manager:* crea un *Proxy Host* hacia la IP de la máquina, puerto 3000, esquema `http`. En *SSL*, pide el certificado y activa *Force SSL*. En *Advanced*, escribe:

  ```nginx
  client_max_body_size 25m;
  proxy_read_timeout 240s;
  ```

**4. Móvil.** Abre la dirección en Chrome para Android, crea tu cuenta y elige **Instalar aplicación** en el menú. Desde entonces, en cualquier app: **Compartir → Recetario**.

No abras el puerto 3000 en el router: solo debe llegar a él nginx.

**Actualizar:** `git pull` (o copia la versión nueva encima, sin borrar `.env`) y repite `bash instalar.sh`. Hazlo también si dejan de leerse los vídeos: actualiza la herramienta que los lee, `yt-dlp`. Las recetas se conservan.

**Copias de seguridad:** las recetas están en el volumen de Docker `recetario_datos`. Una copia programada de la máquina en Proxmox lo incluye. `docker compose down` no las borra, pero `docker compose down -v` sí.

### Sin Docker

En un contenedor LXC con Debian, `bash deploy/install.sh` (como root) lo instala como servicio del sistema. La configuración queda en `/etc/recetario.env` y las recetas en `/var/lib/recetario`.

## Pruebas

```sh
npm test
```
