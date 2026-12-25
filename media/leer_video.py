"""Saca de un vídeo fotogramas distintos y, si se pide, la transcripción de lo que se dice.

Uso: leer_video.py VIDEO CARPETA_MODELO|- [IDIOMA]
Escribe fotograma-NN.jpg en la carpeta actual y, por la salida, un JSON por línea: cada frase en
cuanto se oye ("say") y al final cómo ha ido el audio ("audio": "ok", "memoria" o "fallo").
"""
import json
import sys

import av
import numpy as np

MAX_SECONDS = 300
MAX_FRAMES = 19  # Con la portada, 20: a partir de ahí la IA no admite imágenes grandes.
MIN_FREE_MB = 900


def frames(path):
    """Un fotograma por segundo, sin los casi iguales: así no se escapan los textos que salen un momento."""
    picked, last, next_time = [], None, 0.0
    with av.open(path) as video:
        if not video.streams.video:
            return []
        stream = video.streams.video[0]
        stream.thread_type = "AUTO"
        for frame in video.decode(stream):
            time = frame.time or 0.0
            if time > MAX_SECONDS:
                break
            if time < next_time:
                continue
            next_time = time + 1.0
            small = frame.reformat(width=48, height=48, format="gray").to_ndarray().astype(np.int16)
            if last is not None and np.abs(small - last).mean() < 4:
                continue
            last = small
            scale = min(1.0, 960 / max(frame.width, frame.height))
            size = [max(2, int(n * scale) // 2 * 2) for n in (frame.width, frame.height)]
            picked.append(frame.reformat(width=size[0], height=size[1], format="yuvj420p"))
    if len(picked) > MAX_FRAMES:
        picked = [picked[round(i * (len(picked) - 1) / (MAX_FRAMES - 1))] for i in range(MAX_FRAMES)]
    return picked


def save_jpeg(frame, name):
    with av.open(name, "w", format="mjpeg") as out:
        stream = out.add_stream("mjpeg", rate=1)
        stream.width, stream.height, stream.pix_fmt = frame.width, frame.height, "yuvj420p"
        stream.codec_context.qmin = stream.codec_context.qmax = 4
        frame.pts = None
        for packet in stream.encode(frame):
            out.mux(packet)
        for packet in stream.encode():
            out.mux(packet)


def free_mb():
    with open("/proc/meminfo") as info:
        for line in info:
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) // 1024
    return 0


def say(**data):
    print(json.dumps(data), flush=True)


def transcribe(path, model_dir, language):
    with av.open(path) as video:
        if not video.streams.audio:
            return
    if free_mb() < MIN_FREE_MB:
        raise MemoryError(f"solo hay {free_mb()} MB libres para transcribir y hacen falta {MIN_FREE_MB}")
    from faster_whisper import WhisperModel, decode_audio

    audio = decode_audio(path, sampling_rate=16000)[: MAX_SECONDS * 16000]
    model = WhisperModel(model_dir, device="cpu", compute_type="int8", local_files_only=True)
    segments, _ = model.transcribe(
        audio,
        language=language,
        beam_size=3,
        vad_filter=True,
        condition_on_previous_text=False,
        initial_prompt="Receta de cocina: ingredientes, cantidades, especias (comino, pimentón, cúrcuma, orégano) y pasos."
        if language == "es"
        else None,
    )
    # Frase a frase: si se agota el tiempo, lo ya oído se aprovecha.
    for segment in segments:
        if segment.no_speech_prob < 0.8:
            say(say=segment.text.strip())


def main():
    path, model_dir = sys.argv[1:3]
    language = sys.argv[3] if len(sys.argv) > 3 else None
    count = 0
    # Cada parte puede fallar por su cuenta: lo que sí se haya podido leer sigue siendo útil.
    try:
        for count, frame in enumerate(frames(path), 1):
            save_jpeg(frame, f"fotograma-{count:02}.jpg")
    except Exception as error:
        print(f"fotogramas: {error}", file=sys.stderr)
    say(frames=count)
    if model_dir != "-":
        try:
            transcribe(path, model_dir, language)
            say(audio="ok")
        except Exception as error:
            print(f"audio: {error}", file=sys.stderr)
            say(audio="memoria" if isinstance(error, MemoryError) else "fallo")


main()
