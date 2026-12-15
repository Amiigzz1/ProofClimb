"""Draft offline captions or image text from a trusted local file for manual review."""
import argparse
import hashlib
import html
import io
import json
import os
from pathlib import Path
import re


def _stamp(ms):
    seconds, millis = divmod(ms, 1000)
    minutes, seconds = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02}.{millis:03}"


def _vtt(segments):
    parts = []
    last = 0
    for seg in segments:
        start, end = round(seg.start * 1000), round(seg.end * 1000)
        if not last <= start < end <= 900000:
            raise ValueError("Invalid timing or clip exceeds 15 minutes")
        last = start
        text = html.escape(" ".join(seg.text.split()), quote=False)
        if text:
            parts.append(f"{_stamp(start)} --> {_stamp(end)}\n{text}\n")
    return "WEBVTT\n\n" + "\n".join(parts) if parts else ""


def _speech(data, model, language):
    if language and not re.fullmatch("[a-z]{2,3}", language):
        raise ValueError("Expected a Whisper language code")
    # Missing tokenizer.json can trigger a tokenizer download in faster-whisper.
    if not all((model / name).is_file() for name in ("model.bin", "config.json", "tokenizer.json")):
        raise ValueError("Provide a complete local Whisper model directory including tokenizer.json")
    import av
    import numpy as np
    from faster_whisper import WhisperModel

    chunks, samples = [], 0
    with av.open(io.BytesIO(data), options={"protocol_whitelist": "pipe"}) as container:
        if not container.streams.audio or container.format.name not in (
            "wav", "flac", "mp3", "ogg", "mov,mp4,m4a,3gp,3g2,mj2", "matroska,webm"
        ):
            raise ValueError("Expected a supported local file with an audio track")
        converter = av.AudioResampler(format="flt", layout="mono", rate=16000)
        for frame in _frames(container):
            for packet in converter.resample(frame):
                samples += packet.samples
                if samples > 16000 * 900:
                    raise ValueError("Split the input into clips of at most 15 minutes")
                chunks.append(packet.to_ndarray().reshape(-1))
    if not samples:
        raise ValueError("No audio samples")
    engine = WhisperModel(str(model), device="cpu", compute_type="int8", local_files_only=True)
    segments, _ = engine.transcribe(np.concatenate(chunks), language=language)
    return _vtt(segments)


def _frames(container):
    yield from container.decode(audio=0)
    yield None  # Flush the resampler.


def _ocr(data, model, language):
    language = language or "eng"
    if not re.fullmatch("[A-Za-z_]{2,32}", language) or not (model / (language + ".traineddata")).is_file():
        raise ValueError("Provide a local tessdata directory containing the requested language")
    from PIL import Image
    from tesserocr import PyTessBaseAPI

    with Image.open(io.BytesIO(data), formats=["PNG", "JPEG", "WEBP", "BMP", "TIFF"]) as image:
        if image.width * image.height > 16000000 or getattr(image, "n_frames", 1) != 1:
            raise ValueError("Expected one still image up to 16 megapixels")
        with PyTessBaseAPI(path=str(model), lang=language) as reader:
            reader.SetImage(image.convert("RGB"))
            return reader.GetUTF8Text()


def draft(mode, root, source, target, model, language=None):
    root, source, model = (Path(x).resolve(strict=True) for x in (root, source, model))
    path = Path(target)
    dest = path.parent.resolve(strict=True) / path.name
    if not root.is_dir() or not source.is_file() or not source.is_relative_to(root):
        raise ValueError("Choose a trusted local file inside ROOT")
    if not model.is_dir() or model.is_relative_to(root):
        raise ValueError("Choose trusted local model files outside ROOT")
    if mode not in ("speech", "ocr") or dest.suffix.lower() != (".vtt" if mode == "speech" else ".txt"):
        raise ValueError("Use .vtt for speech and .txt for OCR")
    if dest.is_relative_to(root) or dest.is_relative_to(model) or dest.exists() or dest.is_symlink():
        raise ValueError("Choose a new draft outside ROOT and the model directory")
    limit = 64 * 1024 * 1024
    with source.open("rb") as stream:
        data = stream.read(limit + 1)
    if not 0 < len(data) <= limit:
        raise ValueError("Expected a nonempty file up to 64 MiB")
    text = (_speech if mode == "speech" else _ocr)(data, model, language)
    if not text.strip() or "\x00" in text or len(text) > 250000:
        raise ValueError("Missing or oversized transcript. Review the input")
    body = (text.rstrip() + "\n").encode("utf-8")
    with dest.open("xb") as output:
        output.write(body)
    return dict(mode=mode, status="needs-review", source_sha256=hashlib.sha256(data).hexdigest(),
                draft_sha256=hashlib.sha256(body).hexdigest())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("speech", "ocr"))
    parser.add_argument("root", type=Path)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--language")
    args = parser.parse_args()
    os.environ["HF_HUB_OFFLINE"] = "1"
    try:
        print(json.dumps(draft(**vars(args))))
    except (ImportError, OSError, ValueError, RuntimeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
