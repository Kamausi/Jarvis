"""Run an offline Transcribe 2 Nano benchmark on an operator's labelled WAV set."""
import argparse
import json
import os
from pathlib import Path
import re
import resource
import statistics
import sys
import time
import wave

def words(value):
    return re.findall(r"\w+", value.casefold())

def distance(expected, observed):
    row = list(range(len(observed) + 1))
    for i, word in enumerate(expected, 1):
        previous, row = row, [i]
        for j, other in enumerate(observed, 1):
            row.append(min(row[-1] + 1, previous[j] + 1, previous[j - 1] + (word != other)))
    return row[-1]

def evaluate(manifest, transcribe, repeats):
    records = json.loads(manifest.read_text(encoding="utf8"))
    if not isinstance(records, list) or not 1 <= len(records) <= 200:
        raise ValueError("Use 1 to 200 labelled WAV clips.")
    groups = {}
    root = manifest.resolve().parent
    for case in records:
        group = case["group"]
        if group not in ("command", "noisy", "paused", "dictation", "interrupted"):
            raise ValueError("Choose a documented audio group.")
        audio = (root / case["wav"]).resolve(strict=True)
        if not audio.is_file() or not audio.is_relative_to(root):
            raise ValueError("Use clips under the dataset directory.")
        with wave.open(str(audio)) as stream:
            if (stream.getnchannels(), stream.getsampwidth(), stream.getframerate()) != (1, 2, 16000) or not 1 <= stream.getnframes() <= 480000:
                raise ValueError("Use mono 16 kHz PCM16 clips up to 30 seconds.")
        expected = words(case["reference"])
        if not expected or len(expected) > 500:
            raise ValueError("Supply a nonempty reference of up to 500 words.")
        scores = groups.setdefault(group, {"edits": 0, "words": 0, "exact": 0, "times": []})
        for _ in range(repeats):
            start = time.perf_counter()
            result = words(transcribe(str(audio)))
            scores["times"].append(round(1000 * (time.perf_counter() - start), 2))
            scores["edits"] += distance(expected, result)
            scores["words"] += len(expected)
            scores["exact"] += int(result == expected)
    for group in groups.values():
        times = group.pop("times")
        group.update(samples=len(times), word_error_rate=group["edits"] / group["words"],
                     exact_rate=group["exact"] / len(times), median_ms=statistics.median(times))
    return groups

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("model", type=Path)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--repeats", type=int, choices=range(1, 11), default=3)
    args = parser.parse_args()
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor
    import torch
    model_dir = args.model.resolve(strict=True)
    start = time.perf_counter()
    processor = AutoProcessor.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False)
    model = AutoModelForSpeechSeq2Seq.from_pretrained(model_dir, local_files_only=True, trust_remote_code=False)
    model.eval()
    load_seconds = time.perf_counter() - start
    def transcribe(audio):
        with torch.inference_mode():
            inputs = processor.apply_transcription_request(audio, language="en").to(model.device, dtype=model.dtype)
            outputs = model.generate(**inputs)
            return processor.decode(outputs, skip_special_tokens=True, audio_chunk_index=inputs["audio_chunk_index"])[0]
    scores = evaluate(args.manifest, transcribe, args.repeats)
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    print(json.dumps({"model": model_dir.name, "load_seconds": load_seconds, "groups": scores,
                      "peak_process_rss_bytes": peak if sys.platform == "darwin" else peak * 1024}, indent=2))

if __name__ == "__main__":
    main()
