import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chooseSubtitles, createVideoReader, isVideoUrl, subtitlesToText } from '../src/video.js';

test('reconoce enlaces de vídeo y no los que se les parecen', () => {
  for (const u of ['https://youtu.be/a', 'https://m.youtube.com/shorts/a', 'https://vm.tiktok.com/a/']) assert.ok(isVideoUrl(u), u);
  for (const u of ['http://youtube.com/a', 'https://noyoutube.com/a', 'https://youtube.com.example/a']) assert.ok(!isVideoUrl(u), u);
});

test('elige los subtítulos del autor y el idioma original', () => {
  const automatic_captions = { en: [], es: [], 'es-orig': [], fr: [] };
  assert.equal(chooseSubtitles({ language: 'es', subtitles: { en: [], 'es-ES': [] }, automatic_captions }), 'es-ES');
  assert.equal(chooseSubtitles({ language: 'es', subtitles: { en: [] }, automatic_captions }), 'es-orig');
  assert.equal(chooseSubtitles({ subtitles: { 'eng-US': [], 'spa-ES': [] } }), 'spa-ES');
  assert.equal(chooseSubtitles({ subtitles: { live_chat: [] } }), null);
});

test('limpia los subtítulos automáticos repetidos', () => {
  const vtt = 'WEBVTT\nKind: captions\n\n00:00.000 --> 00:02.000 align:start\n \nvamos<00:00.500><c> a</c> batir\n\n00:02.000 --> 00:02.010\nvamos a batir\n \n\n00:02.010 --> 00:04.000\nvamos a batir\ndos huevos &amp; sal\n';
  assert.equal(subtitlesToText(vtt), 'vamos a batir\ndos huevos & sal');
});

test('reúne descripción, subtítulos y comentarios del autor', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ytdlp-'));
  const fake = join(dir, 'yt-dlp');
  const info = {
    title: 'Tortilla', description: '2 huevos', language: 'es', uploader_id: 'u1', thumbnail: 'https://i.example/t.jpg',
    automatic_captions: { 'es-orig': [{}] },
    comments: [{ text: 'Añadid sal', author_is_uploader: true }, { text: '¡Qué rica!', author_id: 'u2' }, { text: 'Fuego medio', author_id: 'u1' }],
  };
  writeFileSync(fake, `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--load-info-json')) require('fs').writeFileSync('subs.es-orig.vtt', 'WEBVTT\\n\\n00:00.000 --> 00:01.000\\nbate los huevos\\n');
else if (args.at(-1).includes('privado')) { console.error('ERROR: login required'); process.exit(1); }
else console.log(${JSON.stringify(JSON.stringify(info))});
`);
  chmodSync(fake, 0o755);
  try {
    const read = createVideoReader({ command: fake });
    assert.deepEqual(await read('https://youtu.be/a'), {
      title: 'Tortilla', description: '2 huevos', comments: ['Añadid sal', 'Fuego medio'], subtitles: 'bate los huevos', transcript: '', audioFailed: false, frames: [], image: 'https://i.example/t.jpg',
    });
    assert.equal(await read('https://youtu.be/privado'), null);
    assert.equal(await createVideoReader({ command: join(dir, 'no-existe') })('https://youtu.be/a'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
