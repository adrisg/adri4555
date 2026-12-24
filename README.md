# Recetario

App para Android: compartes una receta desde cualquier aplicación y queda guardada con sus ingredientes y pasos, lista para que el móvil te la lea mientras cocinas.

## Cómo funciona

- **Enlaces:** si la web publica los datos de la receta, se leen directamente, sin IA.
- **Resto de webs, textos y fotos:** los lee Claude Haiku 5.5.
- **Instagram, TikTok y similares:** a menudo no dejan leer el enlace. Comparte una captura o el texto.
- **Voz:** usa la del propio móvil. «Siguiente» lee el paso siguiente.

## Cuentas y recetarios

- Para crear una cuenta hace falta el código de invitación (`INVITE_CODE`). Dáselo solo a quien quieras dejar entrar: el gasto de IA de todas las cuentas va a tu clave.
- Cada cuenta tiene un recetario privado, **Mis recetas**. Ahí llega todo lo que compartes desde otras apps.
- Puedes crear más recetarios y añadir cuentas por su nombre de usuario. Todos sus miembros ven las recetas y añaden otras.
- Borra una receta quien la añadió o quien creó el recetario.
- Copiar una receta crea una copia independiente.
- No se pide correo, así que no hay forma de recuperar una contraseña olvidada.

El contenido que lee la IA (texto o fotos) se envía a la API de Anthropic. Las recetas se guardan en tu servidor.

## Probarlo en un ordenador

Necesitas Node 22.13 o posterior.

```sh
npm ci
cp .env.example .env   # escribe INVITE_CODE y, si la tienes, ANTHROPIC_API_KEY
npm start
```

Abre http://localhost:3000. La clave se crea en https://platform.claude.com. Tiene coste por uso; conviene poner un límite de gasto.

## Instalarlo en Proxmox con nginx

**1. Contenedor.** En Proxmox, *Create CT* con plantilla Debian 12 o 13, sin privilegios, 1 núcleo, 512 MB de memoria, 4 GB de disco e IP fija. Deja activado *Nesting*.

**2. Aplicación.** Copia el proyecto al contenedor (por ejemplo, a `/root/recetario`) y ejecuta como root:

```sh
cd /root/recetario
bash deploy/install.sh
```

Al terminar muestra la dirección interna y el código de invitación. Escribe la clave de IA en `/etc/recetario.env` y reinicia con `systemctl restart recetario`.

**3. nginx.** Android solo instala la app si hay **HTTPS**.

- *nginx normal:* usa `deploy/nginx.conf` cambiando el dominio y la IP. Después:

  ```sh
  ln -s /etc/nginx/sites-available/recetario /etc/nginx/sites-enabled/
  nginx -t && systemctl reload nginx
  certbot --nginx -d recetas.example.com
  ```

- *Nginx Proxy Manager:* crea un *Proxy Host* hacia la IP del contenedor, puerto 3000, esquema `http`. En *SSL*, pide el certificado y activa *Force SSL*. En *Advanced*, escribe:

  ```nginx
  client_max_body_size 25m;
  proxy_read_timeout 240s;
  ```

**4. Móvil.** Abre la dirección en Chrome para Android, crea tu cuenta y elige **Instalar aplicación** en el menú. Desde entonces, en cualquier app: **Compartir → Recetario**.

No abras el puerto 3000 en el router: solo debe llegar a él nginx.

**Actualizar:** copia la versión nueva y ejecuta otra vez `bash deploy/install.sh`. Las recetas y la configuración se conservan.

**Copias de seguridad:** todo está en `/var/lib/recetario`; una copia programada del contenedor en Proxmox lo incluye.

También hay un `Dockerfile` (puerto 3000, datos en `/data`).

## Pruebas

```sh
npm test
```
