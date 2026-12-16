#!/usr/bin/env python3
"""JARVIS adapter for a locally installed Clipstral snapshot. No model downloads."""
import argparse
import hashlib
import hmac
import io
import json
import math
import os
import re
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MODEL = 'mistralai/Mistral-Multimodal-Embed-1B'
DIMENSIONS = 1024
CAPS = {'text/plain': 16 * 1024, 'image/png': 8 << 20, 'image/jpeg': 8 << 20,
        'image/webp': 8 << 20, 'video/mp4': 32 << 20}


def identify_snapshot(folder):
    # Include the deployed model code, config, processors, tokenizer and every weight shard.
    files = sorted(p for p in folder.rglob('*') if p.is_file() and
                   not any(n.startswith('.') or n == '__pycache__' for n in p.relative_to(folder).parts))
    if not files:
        raise ValueError('Empty model snapshot')
    digest = hashlib.sha256()
    for file in files:
        digest.update(file.relative_to(folder).as_posix().encode() + b'\0')
        with file.open('rb') as stream:
            digest.update(hashlib.file_digest(stream, 'sha256').digest())
    return digest.hexdigest()


class Encoder:
    name = MODEL
    dimensions = DIMENSIONS
    types = tuple(CAPS)

    def __init__(self, model_dir):
        import torch
        from transformers import AutoModel, AutoTokenizer, AutoImageProcessor
        self.torch = torch
        self.device = 'cuda' if torch.cuda.is_available() else 'cpu'
        self.dtype = torch.bfloat16 if self.device == 'cuda' else torch.float32
        self.revision = identify_snapshot(model_dir)
        options = {'trust_remote_code': True, 'local_files_only': True}
        self.model = AutoModel.from_pretrained(model_dir, dtype=self.dtype, **options).eval().to(self.device)
        self.tokenizer = AutoTokenizer.from_pretrained(model_dir, **options)
        self.image_processor = AutoImageProcessor.from_pretrained(model_dir, **options)
        self.video_processor = AutoImageProcessor.from_pretrained(model_dir, size=224, **options)

    def video(self, data):
        import cv2
        from PIL import Image
        # Only the MP4 demuxer should see these bytes. Reject playlists and external media references.
        if data[4:8] != b'ftyp':
            raise ValueError('Expected an MP4 container')
        with tempfile.TemporaryDirectory() as dirname:
            source = Path(dirname) / 'clip.mp4'
            source.write_bytes(data)
            reader = cv2.VideoCapture(str(source), cv2.CAP_FFMPEG)
            try:
                count = int(reader.get(cv2.CAP_PROP_FRAME_COUNT))
                fps = reader.get(cv2.CAP_PROP_FPS)
                width = int(reader.get(cv2.CAP_PROP_FRAME_WIDTH))
                height = int(reader.get(cv2.CAP_PROP_FRAME_HEIGHT))
                if (count < 1 or not math.isfinite(fps) or fps <= 0 or count / fps > 60
                        or width <= 0 or height <= 0 or width * height > 3840 * 2160):
                    raise ValueError('Expected a short MP4 up to 60 seconds and 4K resolution')
                frames = []
                for i in range(16):
                    target = round((count - 1) * i / 15)
                    if not reader.set(cv2.CAP_PROP_POS_FRAMES, target):
                        raise ValueError('Cannot select video frame')
                    ok, bgr = reader.read()
                    if not ok:
                        raise ValueError('Invalid video frame')
                    # Preprocess each frame immediately so raw 4K frames do not accumulate.
                    image = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
                    frames.append(self.video_processor([image])['pixel_values'][0])
            finally:
                reader.release()
        clip = self.torch.stack(frames).to(device=self.device, dtype=self.dtype)
        return self.model.get_video_features([clip])

    def encode(self, mime, data, role='document'):
        from PIL import Image
        with self.torch.inference_mode():
            if mime == 'text/plain':
                text = data.decode('utf-8')
                if not text.strip():
                    raise ValueError('Empty text')
                tok = self.tokenizer([text], padding=True, return_tensors='pt')
                if tok.input_ids.shape[1] > 4096:
                    raise ValueError('Text exceeds the service budget of 4096 tokens')
                value = self.model.get_text_features(tok.input_ids.to(self.device), tok.attention_mask.to(self.device))
            elif mime == 'video/mp4':
                value = self.video(data)
            else:
                with Image.open(io.BytesIO(data)) as source:
                    if source.format not in ('JPEG', 'PNG', 'WEBP') or source.width * source.height > 20_000_000 or getattr(source, 'n_frames', 1) != 1:
                        raise ValueError('Unsupported image')
                    pixels = self.image_processor([source.convert('RGB')])['pixel_values']
                value = self.model.get_image_features([p.to(device=self.device, dtype=self.dtype) for p in pixels])
        if tuple(value.shape) != (1, DIMENSIONS):
            raise ValueError('Incompatible model output shape')
        output = value[0].float().cpu().tolist()
        if not all(math.isfinite(v) for v in output) or math.hypot(*output) == 0:
            raise ValueError('Invalid embedding')
        return output


def build_handler(encoder, token):
    gate = threading.Lock()
    metadata = {'model': encoder.name, 'revision': encoder.revision, 'dimensions': encoder.dimensions, 'types': list(encoder.types)}

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(15)

        def reply(self, status, data):
            body = json.dumps(data, allow_nan=False, separators=(',', ':')).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body)

        def authorized(self):
            # Browsers talk to JARVIS. This service accepts server requests only.
            bearer = self.headers.get('Authorization', '').encode()
            allowed = not self.headers.get('Origin') and (not token or hmac.compare_digest(bearer, ('Bearer '+token).encode()))
            if not allowed:
                self.reply(403, {'error': 'forbidden'})
            return allowed

        def do_GET(self):
            if self.authorized():
                if self.path == '/health':
                    self.reply(200, metadata)
                else:
                    self.reply(404, {'error': 'unknown_route'})

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != '/embed':
                return self.reply(404, {'error': 'unknown_route'})
            mime = self.headers.get('Content-Type', '').split(';')[0]
            length = self.headers.get('Content-Length', '')
            if mime not in encoder.types:
                return self.reply(415, {'error': 'unsupported_input'})
            if not re.fullmatch(r'[0-9]{1,9}', length) or not 0 < int(length) <= CAPS[mime]:
                return self.reply(413, {'error': 'invalid_size'})
            if not gate.acquire(blocking=False):
                return self.reply(429, {'error': 'busy'})
            try:
                data = self.rfile.read(int(length))
                if len(data) != int(length):
                    return self.reply(400, {'error': 'incomplete_input'})
                try:
                    role = self.headers.get('X-Jarvis-Embedding-Role', 'document')
                    if role not in ('query', 'document'):
                        raise ValueError('Invalid role')
                    vector = encoder.encode(mime, data, role)
                except (ValueError, OSError, RuntimeError, UnicodeError):
                    return self.reply(422, {'error': 'unsupported_input'})
                self.reply(200, {**metadata, 'embedding': vector})
            finally:
                gate.release()

        def log_message(self, *_):
            pass

    return Handler


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--model-dir', required=True, type=Path, help='Trusted local snapshot of the selected encoder')
    parser.add_argument('--encoder', choices=('clipstral','embeddinggemma2'), default='clipstral')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=28420)
    args = parser.parse_args()
    if not args.model_dir.is_dir():
        parser.error('Provide an installed model snapshot directory')
    token = os.environ.get('JARVIS_EVIDENCE_TOKEN', '')
    if args.host not in ('localhost', '127.0.0.1') and not token:
        parser.error('Set JARVIS_EVIDENCE_TOKEN for LAN operation')
    os.environ['HF_HUB_OFFLINE'] = '1'
    # The decoder gets an isolated temporary MP4 file and local file protocols only.
    os.environ['OPENCV_FFMPEG_CAPTURE_OPTIONS'] = 'protocol_whitelist;file'
    if args.encoder == 'embeddinggemma2':
        from embeddinggemma2 import GemmaEncoder
        model = GemmaEncoder(args.model_dir)
    else:
        model = Encoder(args.model_dir)
    server = ThreadingHTTPServer((args.host, args.port), build_handler(model, token))
    print(f'{model.name} ready on {args.host}:{args.port} ({model.device})', flush=True)
    server.serve_forever()
