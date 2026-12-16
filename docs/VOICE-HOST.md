# JARVIS voice host

The private website serves the dashboard. To generate audio with a downloaded VoiceStudio voice or transcribe a recording with VoiceStudio, open the dashboard served by your local JARVIS Node host. Both browser requests use the existing JARVIS sign-in. The VoiceStudio connection belongs to the host.

## Desktop quick start

1. Install [VoiceStudio](https://github.com/debpalash/VoiceStudio) on the JARVIS host. In VoiceStudio, install the desired speech model and an ASR model for transcription. Generate one test clip there first. Check the voice, consent, model terms and history settings. The desktop app may initiate a model download on first use and retain generation history.
2. Start VoiceStudio and check its local API address. The usual origin is `http://127.0.0.1:3900`. Set the JARVIS environment below in a private shell. Keep an existing development token if one is already configured.
3. Open [local JARVIS](http://127.0.0.1:3000/) on that computer and connect with the JARVIS token. For a separate phone, use your trusted HTTPS JARVIS host address. Loopback on a phone points to the phone itself.

```sh
npm ci --omit=optional
export JARVIS_VOICESTUDIO_ORIGIN=http://127.0.0.1:3900
export JARVIS_DEV_TOKEN="${JARVIS_DEV_TOKEN:-$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')}"
# Print once in a private terminal to paste into the JARVIS sign-in prompt.
printf '%s\n' "$JARVIS_DEV_TOKEN"
npm start
```

In another private terminal, set the same JARVIS_DEV_TOKEN, then check the host configuration and render a test clip. The status records configuration, so the render is the actual connectivity check.

```sh
curl -fsS -H "Authorization: Bearer $JARVIS_DEV_TOKEN" http://127.0.0.1:3000/api/voice/status
curl -fsS -H "Authorization: Bearer $JARVIS_DEV_TOKEN" -H 'Content-Type: application/json' \
  --data '{"text":"Good evening. All systems are ready.","purpose":"conversation"}' \
  http://127.0.0.1:3000/api/voice/speech --output jarvis-test.wav
```

## Choose a consistent voice

Create an original profile in VoiceStudio and audition it before saving. A starting direction is a mature, calm British male voice with precise diction, measured pacing and a hint of dry humour. Save the profile and use its ID as `JARVIS_VOICESTUDIO_VOICE` in your host environment. Keep the same profile across sessions. No reference voice or custom model comes bundled with JARVIS.

All options below use the prefix `JARVIS_VOICESTUDIO_`. Restart the Node host after changing them.

| Suffix | Meaning |
|---|---|
| ORIGIN | Loopback HTTP(S) origin without path, credentials or query. Unset disables the bridge. |
| TRANSPORT | `rest` by default. Use `mcp` for Streamable HTTP with tool discovery. |
| DEVICE | `desktop` by default. Use `phone` only when the upstream VoiceStudio server runs on a phone. |
| MODEL | Desktop REST speech engine ID, default `tts-1` for the engine selected in VoiceStudio. Omit for MCP and phone. |
| VOICE | Desktop REST preset or saved profile ID. Desktop MCP uses the agent voice for `jarvis-os` by default, or the specified profile ID. Phone uses the voice chosen on its API screen. |
| KEY | Optional upstream bearer token. Required for phone mode. Separate from JARVIS authentication. |
| PIN | Optional VoiceStudio sharing PIN sent as `X-OmniVoice-Pin`. |
| ALLOW_LAN | Set to `1` only for a trusted private IP with KEY or PIN configured. Redirects and public destinations are blocked. |
| ALLOW_HTTP | Set to `1` to allow unencrypted private LAN traffic. This exposes text, audio and credentials to interception. Prefer HTTPS or desktop loopback. |
| TRANSCRIBE | Defaults to `1`. Set to `0` for speech-only services. |
| APPROVED_COMMERCIAL | Exact reviewed `engine_id/voice_id` pair for a commercial render, with the restrictions below. Defaults to none. |

### Commercial media

Commercial exports fail closed unless an operator has reviewed the exact weights, voice, consent and asset rights and pinned the reviewed model and voice in the host settings. The allowlist recognizes explicit desktop REST IDs `kittentts`, `kokoro` or `piper` only where the installed server supports that exact engine ID and voice. It rejects default voices, common aliases, dynamic model selection, phone, MCP and OmniVoice. The allowlist records a human decision. It cannot inspect upstream weight provenance or detect a model silently replaced behind an ID. Revoke approval before changes and use a server that honours explicit engine requests without fallback. Never label commercial material as personal. See [VoiceStudio licensing](https://github.com/debpalash/VoiceStudio/blob/main/LICENSE-NOTICE.md).

### Mobile and MCP limits

Phone service requires an active Phone speech API screen. Leaving the screen ends the server and the next start rotates its token. For a single phone in Safari, use device speech or run VoiceStudio on a separate host.

MCP uses only `generate_speech` (phone `speak`) and `transcribe`. Keep VoiceStudio in its inline-audio mode, `OMNIVOICE_MCP_OUTPUT_MODE=resources`. Host-side file paths, result URLs and cloning tools are excluded. An interrupted request closes the upstream connection and releases the JARVIS slot. VoiceStudio may finish a render already submitted.

## Wire contract and verification

- `GET /api/voice/status` reports the existing realtime state and the new `studio` configuration independently.
- `POST /api/voice/speech` takes JSON with `text` up to 2,000 UTF-16 units and optional `purpose` of `conversation`, `personal` or `commercial`. Output is a validated mono PCM16 WAV, 8–48 kHz, up to 16 MiB. Metadata is removed.
- `POST /api/voice/studio-transcribe` accepts `audio/wav` containing up to 30 seconds of 16 kHz mono PCM16, up to 1 MiB. It returns `{"transcript":"…"}`. Desktop uses multipart form data. Phone uses a base64 JSON envelope.
- The bridge has one request slot per JARVIS server and a 60-second upstream deadline. Errors do not include raw upstream responses. The bridge does not persist recordings.
- Run `node --test test/voice-studio.test.js test/realtime-voice.test.js` for local wire fixtures. Test actual devices separately with the selected models installed.

[Speech API](https://voicestudio.sh/docs/text-to-speech) · [Transcription API](https://voicestudio.sh/docs/transcription) · [MCP guide](https://github.com/debpalash/VoiceStudio/blob/main/docs/mcp.md) · [Mobile guide](https://github.com/debpalash/VoiceStudio/blob/main/docs/mobile.md)
