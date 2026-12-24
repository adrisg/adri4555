import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns';
import { Agent, fetch } from 'undici';
import { UserError } from './errors.js';

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;

// El servidor abre enlaces que le llegan de fuera: nunca debe alcanzar su propia red.
const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
]) blocked.addSubnet(net, bits, 'ipv4');
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
// Rangos que pueden encapsular una dirección IPv4 privada.
const tunnelV6 = new BlockList();
tunnelV6.addSubnet('2002::', 16, 'ipv6');
tunnelV6.addSubnet('2001::', 32, 'ipv6');

export function isPublicAddress(ip) {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  if (family === 6) return publicV6.check(ip, 'ipv6') && !tunnelV6.check(ip, 'ipv6');
  return false;
}

// Se comprueba la misma IP a la que se conecta, para que el DNS no pueda cambiarla entremedias.
function safeLookup(host, options, callback) {
  dnsLookup(host, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const ok = addresses.filter((a) => isPublicAddress(a.address));
    if (!ok.length) return callback(new Error('Dirección no permitida'));
    if (options.all) callback(null, ok);
    else callback(null, ok[0].address, ok[0].family);
  });
}

const agent = new Agent({ connect: { lookup: safeLookup, timeout: 10_000 } });

export function assertAllowedUrl(url) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(url.protocol) || (isIP(host) && !isPublicAddress(host))) {
    throw new UserError(400, 'Ese enlace no se puede abrir.');
  }
}

export async function fetchPage(address) {
  let url = new URL(address);
  const signal = AbortSignal.timeout(20_000);
  try {
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      assertAllowedUrl(url);
      const res = await fetch(url, {
        dispatcher: agent,
        redirect: 'manual',
        signal,
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; Recetario/0.1)',
          accept: 'text/html,application/xhtml+xml',
          'accept-language': 'es,en;q=0.7',
        },
      });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !/html/i.test(type)) {
        await res.body?.cancel();
        throw new Error(`Respuesta ${res.status} ${type}`);
      }
      return { url: url.href, html: await readText(res, type) };
    }
    throw new Error('Demasiadas redirecciones');
  } catch (err) {
    if (err instanceof UserError) throw err;
    console.warn('No se pudo leer la página:', err.cause?.message ?? err.message);
    throw new UserError(422, 'No he podido abrir esa página. Prueba a compartir una captura o el texto de la receta.');
  }
}

async function readText(res, type) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('Página demasiado grande');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const charset =
    /charset=["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 2048).toString('latin1'))?.[1] ??
    'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}
