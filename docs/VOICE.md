# JARVIS OS · Voice

## Hands-free English

From **Dashboard → Open Chat**, tap **Start hands-free**. Leave the question field empty. Wait for **LISTENING** before speaking. Allow microphone access when the browser asks. The first use downloads about 46 MB of English recognition files from JARVIS. On devices without a suitable installed local voice, the first reply can download another 14.5 MB for Portable English. Neither download starts on dashboard load.

Try **“What is eighteen times twenty-four?”** Pause for the answer, then say **“Divide that by six.”** JARVIS should answer 432 and then 72. Ask **“What time is it?”**, **“Convert ten kilometres to metres”** or **“Repeat that”**. A visible question preview helps catch misheard words. The current Chat contains the full equations and replies.

- Speak during a reply to interrupt it. JARVIS listens for sustained speech, keeps a short audio buffer for the first syllable and asks the browser for echo cancellation. A loud speaker, another person talking or a noisy room may interrupt a reply. Headphones can help.
- Say **“Stop listening”**, tap **End Session** or the **Mic On** badge, or press Escape. Leaving the dashboard, hiding the page, opening navigation or losing the input also ends the session. The session expires after 40 seconds of idle listening, 20 answers or five minutes. Each question can last up to 24 seconds. Starting a new conversation requires another tap.
- Audio is processed in memory on the device. Playback in this mode uses installed or portable voices. The speech engine runs in a dedicated worker that closes with the session. An available browser cache can reuse verified speech files. The service worker only handles the exact versioned decoder script. It leaves the private dashboard, API and user data out of its cache. Opening or refreshing the private website still requires connectivity.
- The private website handles time, date, arithmetic, follow-ups and supported unit conversions. For general conversation, use the dashboard served by your authenticated JARVIS host with a local model ready and AI enabled. Only text from that voice session goes to the model. Each host request includes up to four earlier model exchanges. No raw microphone audio goes to the host in hands-free mode.
- Detected requests for accounts, weather, task changes or other tools stop the microphone and open a draft in Chat. Check the text before sending. In this mode the host only generates text. The request cannot run tools, read files, retrieve project memory or approve changes. Voice messages stay in the current on-screen chat, excluded from the history endpoint and ordinary model context. Host model services may have their own logging settings.
- Hands-free is optional. **Dictate** remains the existing review-first input mode. Its host routing and support requirements are separate. When hands-free is unavailable, check microphone permission and open the website over HTTPS or localhost. Opening the HTML in a file preview cannot load the worker.

### Verification

After installing the repository dependencies, run the voice tests with Node. For the mobile browser tests, install Python Playwright and its Chromium and WebKit browsers. The tests serve the built dashboard on loopback and feed synthesised speech through a browser media stream. They never use a real microphone.

```sh
npm run test:voice
python3 tests/browser_hands_free.py --offline
python3 tests/browser_hands_free.py --engine webkit
```

For a physical iPhone check, speak through the phone microphone while a long reply is playing. Verify the first words are heard and that tapping **End Session** or switching apps releases the microphone. Actual speaker feedback and audio route changes depend on the device.

[Speech engine sources and notices](vosk/VOSK-NOTICE.txt) · [Apache 2.0](vosk/APACHE-2.0.txt)

## Single questions and dictation

Open **Dashboard → Open Chat → Hear sample**. The dialog closes while the neural core responds to speech. Tap **Stop voice** to interrupt. The microphone stays off. To try a complete conversation, enter “What's 18 × 24?” in that dialog and choose **Ask & listen**. The answer also appears in Chat.

In **Chat**, tap **Read aloud** below a completed answer. The microphone button creates an editable draft. Speak, then pause or tap the microphone again. Check the words before sending. Dictating a message never approves a change. To cancel, use the stop control, press Escape, switch away from the app or start a new chat.

In **Operations → Voice → Voice preferences**, choose an installed voice, Portable English or Automatic. Set when replies are read. Your choice stays in this browser when storage is available. Automatic prefers a configured VoiceStudio profile on a connected host, then an installed British English voice, then another installed voice. Without a suitable system voice, the website can use Portable English. A saved VoiceStudio profile is configured on the host. [Host setup and profile guide](VOICE-HOST.md)

## What runs where

| Feature | Private website | Local Node host |
|---|---|---|
| Device speech | Uses voices the browser identifies as local | Same |
| Portable English | On-demand 14 MB Flite download from JARVIS | Included in the source package |
| Hands-free English | On-device Vosk recognition and local answers | Also supports text conversation with a model on the host |
| Dictation | Requires browser support and an installed offline speech pack. Keyboard dictation is also available on many phones. | Can use VoiceStudio or the existing llama.cpp realtime service |
| VoiceStudio speech | Use the local host to reach your service | Desktop or foreground phone service through REST or MCP |
| Media export | Use the command in the source package | Batch WAV narration and timed SRT dubbing, with optional MP4 muxing |

The hosted page needs connectivity to open. Its portable engine runs locally in a Web Worker after the first download and can reuse the cached asset where supported. The cache contains the compressed engine only. It can be cleared by the browser. A standalone HTML file opened with a file URL relies on installed voices. Browser-provided dictation may be unavailable in Safari. If Dictate offers a typing hint, use the iPhone keyboard microphone or type the request. The keyboard follows your device's own dictation settings.

## Playback and privacy

- By default, typed Chat messages stay quiet. Use **Read aloud** for a single reply. Dictated turns read their answer after you send. **Keep quiet** suppresses that reply.
- Task changes, approval prompts, sign-in requests, streaming drafts and interrupted turns do not play automatically. Personal lookups such as tasks, calendar and inbox wait for **Read aloud** and use device playback. Audio from VoiceStudio uses only the final answer text. Chat history, tool schemas and credentials stay outside the speech payload.
- The dashboard mic meter and dictation are separate. Dictation starts on a tap. The recorder stops after a spoken pause, explicit finish, cancellation or 28 seconds of recording. A configured transcription service receives a 16 kHz mono WAV. The reviewed draft is sent through normal chat only when you submit it.
- VoiceStudio and Portable English animate the existing core from measured audio. Installed voices use speech start, word boundaries when available, and end events. No microphone is required for playback. Reduced motion disables reactive pulses.
- Automatic routing prefers device playback under reported low battery, serious thermal load or high memory use. These readings depend on platform support. The browser does not estimate missing hardware data.
- Speech output omits fenced code and replaces links. For a reply longer than 6,000 characters, playback reads the beginning and directs you to Chat. Media export supports longer scripts.
- Tap the microphone or send a new message to interrupt playback. JARVIS does not leave an always-listening microphone open.

## Offline media example

From the extracted source directory, using Node 24.24 or later in the Node 24 series, run the following command to produce an English WAV with the included speech engine.

```sh
node scripts/voice-media.mjs --portable --purpose personal docs/voice-sample.txt sample.wav
```

[Listen to an example rendered with Portable English](portable-english.wav). The portable export path needs no server, account, model download or npm installation. For other voices, commercial project checks, batch jobs and subtitles, see [Narration and timed dubbing](VOICE-MEDIA.md).

## Verification and attribution

Run `npm ci --omit=optional`, then `npm run test:voice`. For the complete Node suite use `npm test`. Regenerate all three HTML files after editing browser modules with `python3 scripts/build-theta-ui.py`.

The included English voice uses the AWB voice in [Flite](https://github.com/festvox/flite), via [@echogarden/flite-wasi 0.1.1](https://www.npmjs.com/package/@echogarden/flite-wasi/v/0.1.1). The original module is unchanged, compressed with gzip for delivery. [Upstream notices](../dist/speech/COPYING.txt) accompany the asset. The browser verifies the asset before running it. No VoiceStudio source, model weights, personal recordings or cloned voices are bundled.
