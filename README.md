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

## Usarlo en el móvil

Android solo instala la app si el servidor tiene **HTTPS**. Sirve cualquier alojamiento que admita Docker y un disco persistente:

1. Despliega el `Dockerfile` (puerto 3000).
2. Define `INVITE_CODE` y `ANTHROPIC_API_KEY` como variables secretas. Usa un código largo.
3. Monta un disco persistente en `/data`: ahí está la base de datos. Sin él, perderás las recetas al reiniciar.
4. Abre la dirección en Chrome para Android, crea tu cuenta y elige **Instalar aplicación** en el menú.
5. En cualquier app: **Compartir → Recetario**.

## Pruebas

```sh
npm test
```
