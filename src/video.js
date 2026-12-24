import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MEDIA_SCRIPT = fileURLToPath(new URL('../media/leer_video.py', import.meta.url));
// Lo que dura una receta corta de Instagram o TikTok; los vídeos más largos suelen traer subtítulos.
const MAX_WATCH_SECONDS = 300;
const HOSTS = ['youtube.com', 'youtu.be', 'tiktok.com', 'instagram.com', 'facebook.com', 'fb.watch'];

export function isVideoUrl(address) {
  const { protocol, hostname } = new URL(address);
  return protocol === 'https:' && HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`));
}

// Los códigos varían según la web: es, es-ES, spa-ES…
const LANGUAGES = { spa: 'es', eng: 'en', cat: 'ca', glg: 'gl', eus: 'eu', fra: 'fr', fre: 'fr', ita: 'it', por: 'pt', deu: 'de', ger: 'de' };
const base = (code) => {
  const short = String(code ?? '').toLowerCase().split(/[-_]/)[0];
  return LANGUAGES[short] ?? short;
};

// Mejor los subtítulos escritos por el autor que los automáticos, y mejor el idioma original que una traducción.
export function chooseSubtitles(info) {
  const manual = Object.keys(info.subtitles ?? {}).filter((k) => !/live_chat|danmaku|rechat/.test(k));
  const automatic = Object.keys(info.automatic_captions ?? {});
  const find = (keys, language) => language && (keys.find((k) => k === language) ?? keys.find((k) => base(k) === base(language)));
  const original = automatic.find((k) => k.endsWith('-orig'));
  const spoken = info.language ?? original?.replace(/-orig$/, '');
  return (
    find(manual, spoken) ?? original ?? find(automatic, info.language) ??
    find(manual, 'es') ?? find(manual, 'en') ?? manual[0] ??
    find(automatic, 'es') ?? find(automatic, 'en') ?? null
  );
}

// Deja solo lo que se dice. Los subtítulos automáticos repiten cada línea al desplazarse.
export function subtitlesToText(vtt) {
  const lines = [];
  for (const block of vtt.replace(/\r/g, '').split(/\n{2,}/)) {
    const rows = block.split('\n');
    const time = rows.findIndex((row) => row.includes('-->'));
    if (time < 0) continue;
    for (const row of rows.slice(time + 1)) {
      const text = row.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
      if (text && text !== lines.at(-1)) lines.push(text);
    }
  }
  return lines.join('\n');
}

export function authorComments(info) {
  const author = info.uploader_id ?? info.channel_id;
  return (info.comments ?? [])
    .filter((c) => c.author_is_uploader || c.is_pinned || (author && c.author_id === author))
    .map((c) => c.text?.trim())
    .filter(Boolean);
}

// Lee la ficha de un vídeo sin descargarlo. Devuelve null si no se puede, para probar entonces con la página.
// python y whisperDir sirven para ver y escuchar los vídeos cortos; sin ellos solo se lee el texto.
export function createVideoReader({ command = 'yt-dlp', python, whisperDir } = {}) {
  // De uno en uno: transcribir ocupa mucha memoria.
  let queue = Promise.resolve();
  const oneAtATime = (work) => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };

  const common = ['--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-playlist', '--js-runtimes', `node:${process.execPath}`,
    '--ignore-no-formats-error', '--skip-download', '--socket-timeout', '15'];
  const options = { maxBuffer: 64 * 1024 * 1024, killSignal: 'SIGKILL' };

  // audio dice cómo ha ido la escucha: ok, sin voz, incompleto, memoria o fallo; null si no hacía falta.
  async function watch(dir, language, needsAudio) {
    const failed = { frames: [], transcript: '', audio: needsAudio ? 'fallo' : null };
    try {
      await run(command, [
        ...common.filter((o) => o !== '--skip-download' && o !== '--ignore-no-formats-error'),
        '--load-info-json', 'info.json', '--format', 'b[height<=960]/b/ba/bv*', '--max-filesize', '150M', '--output', 'video.%(ext)s',
      ], { ...options, cwd: dir, timeout: 45_000 });
      const file = (await readdir(dir)).find((name) => /^video\.(?!.*part$)/.test(name));
      if (!file) return failed;
      const args = [MEDIA_SCRIPT, file, needsAudio && whisperDir ? whisperDir : '-', ...(language ? [language] : [])];
      // Si se agota el tiempo al transcribir, se aprovecha lo que ya se haya visto y oído.
      const { stdout, stderr } = await oneAtATime(() => run(python, args, { ...options, cwd: dir, timeout: 300_000 }))
        .catch((err) => ({ stdout: err.stdout ?? '', stderr: err.stderr || reason(err) }));
      if (stderr.trim()) console.warn('Lectura parcial del vídeo:', stderr.trim().split('\n').at(-1));
      // Solo líneas acabadas: la última puede haberse cortado a medias.
      const lines = stdout.split('\n').slice(0, -1).filter(Boolean).map((line) => JSON.parse(line));
      const transcript = lines.map((line) => line.say).filter(Boolean).join('\n');
      let audio = null;
      if (needsAudio && whisperDir) {
        audio = lines.find((line) => line.audio)?.audio ?? (transcript ? 'incompleto' : 'fallo');
        if (audio === 'ok' && !transcript) audio = 'sin voz';
      }
      const names = (await readdir(dir)).filter((name) => /^fotograma-\d+\.jpg$/.test(name)).sort();
      const frames = await Promise.all(names.map(async (name) => ({ mediaType: 'image/jpeg', data: (await readFile(join(dir, name))).toString('base64') })));
      return { frames: frames.filter((f) => f.data), transcript, audio };
    } catch (err) {
      console.warn('No se pudo ver el vídeo:', reason(err));
      return failed;
    }
  }

  return async function readVideo(url, progress = () => {}) {
    const dir = await mkdtemp(join(tmpdir(), 'video-'));
    try {
      const { stdout } = await run(command, [
        ...common, '--dump-single-json', '--write-comments',
        '--extractor-args', 'youtube:max_comments=80,50,30,3;comment_sort=top',
        '--', url,
      ], { ...options, cwd: dir, timeout: 60_000 });
      const info = JSON.parse(stdout);
      if (!info || typeof info !== 'object') return null;

      const image = /^https?:\/\//.test(info.thumbnail ?? '') ? info.thumbnail : null;
      progress({ ...(info.title && { title: info.title.slice(0, 200) }), image });

      let subtitles = '';
      await writeFile(join(dir, 'info.json'), stdout);
      const language = chooseSubtitles(info);
      if (language) {
        try {
          await run(command, [
            ...common, '--load-info-json', 'info.json', '--write-subs', '--write-auto-subs',
            '--sub-langs', language.replace(/[^\w-]/g, '\\$&'), '--sub-format', 'vtt', '--output', 'subs',
          ], { ...options, cwd: dir, timeout: 25_000 });
          const file = (await readdir(dir)).find((name) => name.startsWith('subs') && /\.(vtt|srt)$/.test(name));
          if (file) subtitles = subtitlesToText(await readFile(join(dir, file), 'utf8'));
        } catch (err) {
          console.warn('No se pudieron leer los subtítulos:', reason(err));
        }
      }
      const short = !(info.duration > MAX_WATCH_SECONDS) && !info.is_live;
      const spoken = base(info.language);
      const { frames, transcript, audio = null } = python && short
        ? await watch(dir, /^[a-z]{2}$/.test(spoken) ? spoken : null, !subtitles)
        : { frames: [], transcript: '' };
      return {
        title: info.title ?? '',
        description: info.description ?? '',
        comments: authorComments(info),
        subtitles,
        transcript,
        audio,
        frames,
        image,
      };
    } catch (err) {
      console.warn('No se pudo leer el vídeo:', reason(err));
      return null;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}

const reason = (err) => (err.killed ? 'tardó demasiado' : (err.stderr?.trim().split('\n').at(-1) || err.message)).slice(0, 300);
