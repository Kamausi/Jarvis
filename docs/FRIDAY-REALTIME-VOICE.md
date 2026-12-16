# Local realtime voice and text

JARVIS can send a selected WAV to a configured llama.cpp realtime server, return the transcript to the caller for review, or submit a text turn that returns a reply and any proposed actions. The model service runs separately on a host you configure. JARVIS opens a new WebSocket for each turn.

## Configure the Node host

Start a llama.cpp build and model that support the realtime operation you want. Streaming ASR requires a transcription-capable model. Text conversation requires a conversational realtime model. Match `JARVIS_REALTIME_MODEL` to the model ID the server includes in `session.created`. Setting up this route does not choose a different backend for ordinary JARVIS Chat.

The optional companion uses Python 3.11 or newer and the Python websockets package. Install it with the Python interpreter the JARVIS host runs. A virtual environment can supply that interpreter by starting JARVIS with the environment activated.

```sh
python3 -m pip install -r runtime/voice/requirements.txt
export JARVIS_REALTIME_ORIGIN=http://127.0.0.1:8080
export JARVIS_REALTIME_MODEL='your-realtime-model-alias'
npm run start:integrated
```

For a model behind private service authentication, set `JARVIS_REALTIME_KEY` on that host. The origin must be loopback, private IPv4 or unique-local IPv6. Plain HTTP uses WS and trusted HTTPS uses WSS. The companion disables proxy discovery, rejects redirects, and checks the model ID before sending user content. A configured LAN service receives the audio or text that you submit. JARVIS keeps audio in memory for the request.

## Transcribe a selected recording

Open **Operations → Device** on the connected JARVIS app and choose one recording to transcribe. The authenticated API takes raw `audio/wav` bytes at `POST /api/voice/transcribe`. Acceptable WAVs are little-endian RIFF, uncompressed mono 16-bit PCM, 8–48 kHz, up to 30 seconds and 3 MiB. An existing recording is sufficient. Only PCM samples are forwarded, with container metadata removed. The response includes transcript, model, submitted sample rate and duration. Selecting a recording does not authorize sending its transcript to Chat.

To use the same routes in a terminal, set the normal local development token and launch from the source directory. The CLI sends only to the Node service on loopback. It honors the local `JARVIS_PORT`.

```sh
node scripts/realtime-voice.mjs --wav ./selected-recording.wav
node scripts/realtime-voice.mjs --text "Propose the next step in this task"
```

Text uses `POST /api/voice/text` with a JSON `message` of 1–4000 characters. Outputs are text and bounded, unexecuted proposals. The returned function name and argument strings are available for inspection. No tool result is sent, and a response cannot schedule work, execute a command, or create an approval. Browser, desktop and mobile clients can authenticate to these routes using the existing JARVIS mechanism.

## Wire behavior and limits

The companion opens `/v1/realtime?intent=transcription&model=…` for audio and `/v1/realtime?model=…` for text. It checks the model, negotiates the sample rate through the session update, sends bounded base64 PCM chunks, and marks the final audio commit. It consumes the completed transcript. For text it creates a user item and requests a response with a 512-token budget. One turn at a time can use the configured service, with bounded messages, output and time and cancellation on client disconnect. The private status endpoint `GET /api/voice/status` reports configuration and upload limits. A successful live request establishes service availability. [llama.cpp server protocol](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md#websocket-v1realtime-realtime-transcription)

The integration test exchanges WebSocket frames with a local protocol fixture, verifies the exact PCM samples, rejects an unexpected model and checks that a returned function proposal receives no execution result. Speech accuracy, dialect handling, live hardware latency and quality require a real model and representative recordings. No microphone listener runs in the background.
