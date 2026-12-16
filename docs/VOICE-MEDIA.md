# Narration and timed dubbing

For English personal projects, the included voice works offline with no server or credentials. Use Node 24.24 from the project root.

```sh
node scripts/voice-media.mjs --portable --purpose personal docs/voice-sample.txt sample.wav
```

The `--portable` option uses the included Flite engine, including for batch and timed output. It is disabled for commercial export. For MP4 output, install FFmpeg and FFprobe locally.

## VoiceStudio mode

Run the command from the project root on the machine hosting JARVIS. [Configure the voice host](VOICE-HOST.md) first and start the Node server. Use an authenticated JARVIS token in the environment as `JARVIS_VOICE_TOKEN` or `JARVIS_DEV_TOKEN`. Keep VoiceStudio credentials on the server.

The exporter calls only `127.0.0.1` on `JARVIS_PORT` (default 3000). It sends each piece of text to the JARVIS speech route, which uses the configured VoiceStudio service. A configured LAN provider receives that text. Script files, video streams and output files stay on the exporting machine.

## Read a script

Save the script in a UTF-8 text file. Run this command to generate mono PCM16 audio using the host's configured voice.

```sh
node scripts/voice-media.mjs --purpose personal script.txt narration.wav
```

Batch several tracks by adding input and output pairs. JARVIS checks the whole list first, then renders in order. If rendering stops, completed tracks remain available and the failed track stays unpublished.

```sh
node scripts/voice-media.mjs --purpose personal intro.txt intro.wav outro.txt outro.wav
```

Long scripts are divided into pieces of up to 320 UTF-16 units, preferring sentence and word breaks. The exporter adds a 120 ms pause between pieces and stops if the speech engine changes its sample rate mid-track.

## Dub a video

Provide plain, numbered SubRip subtitles in the language you want spoken. The exporter reads the supplied words. Translate and review the subtitles before rendering if you want a different language.

```srt
1
00:00:01,000 --> 00:00:05,000
Good evening. The system is ready.

2
00:00:06,500 --> 00:00:10,000
Your briefing is waiting.
```

Generate a WAV aligned to each cue for use in an editor.

```sh
node scripts/voice-media.mjs --purpose personal narration.srt timed.wav
```

To create a new MP4, install local FFmpeg and FFprobe and use one SRT pair with `--video`. The following example requests a commercial export.

```sh
node scripts/voice-media.mjs --purpose commercial --video footage.mp4 narration.srt dubbed.mp4
```

The MP4 copies the first video stream and replaces all audio with the new AAC track. The original file remains intact. For music or effects, export the timed WAV and mix it in your editor. Gaps are silent. If speech overruns a cue, the exporter identifies it so you can shorten the text or extend the timing. It never clips a spoken word to fit.

## Permissions and limits

- Declare one purpose per batch. Use `commercial` for paid work or monetized content. The server refuses commercial export without an explicitly approved engine and voice. OmniVoice is blocked for this purpose. A refusal stops the job without retrying under another purpose. The operator remains responsible for rights to each input, model and voice.
- Choose new output names in a writable directory on a filesystem that supports hard links. Temporary files are staged beside their output, then linked into place without overwriting another file.
- Use up to 16 input/output pairs, 128 KiB per UTF-8 input, 512 total speech requests and 30 minutes per track. Provide regular files. MP4 input is limited to 4 GiB and 30 minutes.
- Keep cues in order without overlap. The last cue must fit inside the video. Each response must contain valid PCM16 mono WAV data with a sample rate of 8–48 kHz and fit within 16 MiB.
- Run `node --test test/voice-media.test.js` for local fixture checks. The MP4 test runs when both media tools are installed. No downloaded model is required for the tests.
