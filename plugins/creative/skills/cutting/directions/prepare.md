# Prepare the recordings

<purpose>
Read from `SKILL.md` step 1. Make every recording safe to cut: known, steady, in step with its sound, transcribed, and free of anything private. A fault missed here returns in every later version.
</purpose>

## Check

<check>
List each file with `ffprobe -v error -show_entries format=duration:stream=codec_type,width,height,avg_frame_rate,color_transfer <file>`, and look at one still every ten seconds. Note what each file holds, which parts are usable, which files belong to the same moment, and any watermark, recorder control, or date that must stay out of the frame.

Compare the picture's width with the delivered width: a recording twice as wide can be shown at twice the size without softening, and one of the same width at about 1.25 times. An upright cut from a wide 1080-line recording is enlarged 1.8 times: a face still holds on a phone, small screen text does not. Report it, and ask for an upright or 4K recording when there will be another.
</check>

## Convert

<convert>
Convert only what the render script refuses or the table names, at a quality high enough to cut again, and keep the original.

| Problem | Seen as | Repair |
| --- | --- | --- |
| Uneven frame rate, common in screen and phone recordings | The script says a picture is held too long | `ffmpeg -i in.mp4 -vf fps=30 -c:v libx264 -crf 16 -c:a pcm_s16le steady.mov`, at the delivered rate |
| HDR from a phone | The script says so; the picture looks gray | `ffmpeg -i in.mov -vf "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p" -c:v libx264 -crf 16 -c:a pcm_s16le sdr.mov`, then compare a still of the face with the original |
| Voice on one side only | One channel is silent | `ffmpeg -i in.mp4 -vn -af "pan=mono\|c0=c0" -c:a pcm_s24le voice.wav`, with `c1` when the right side holds it |
| Hum, hiss, or fan | Heard by the user, or a room level above about -50 dB in the silences | `highpass=f=80,afftdn=nr=10` on the voice file; stronger settings make the voice sound under water |
</convert>

## Sync separate sound

<sync>
When a microphone, second camera, or screen recorder ran on its own, find how far it is ahead of the camera from the sound both recorded:

```python
# uv run --with numpy sync.py cam.mp4 mic.wav
import subprocess, sys, numpy as np
RATE = 8000
def read(file):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-t", "300", "-i", file, "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)
camera, other = map(read, sys.argv[1:3])
size = len(camera) + len(other)
spectrum = np.fft.rfft(other, size) * np.conj(np.fft.rfft(camera, size))
match = np.fft.irfft(spectrum / (np.abs(spectrum) + 1e-9), size)
shift = int(np.argmax(match))
shift -= size if shift > size // 2 else 0
print(f"starts {shift / RATE:.3f} s before the camera; peak {match.max() / np.abs(match).std():.0f} times the noise")
```

Give the file the camera's clock and name it as the camera's `sound` in `cut.json`: `ffmpeg -ss 1.240 -i mic.wav -c:a pcm_s24le cam-voice.wav` when it starts before the camera, or `-af "adelay=1240:all=1"` when it starts after. A peak below about 20 times the noise is a guess: check it against a clap or the first hard consonant. A recorder's clock can drift, so run it again on the last minutes of recordings longer than about ten minutes and correct a difference above one picture with `atempo`.

A silent screen recording has nothing to match: use the click or clap both recordings show, or a moment the speaker names.
</sync>

## Transcribe

<transcribe>
Cutting needs the time of every word and every "um". Transcribe the file whose clock the cut uses, once, and keep the raw result beside it as `<name>.words.json`. The scripts read a top-level `words` list or `segments` that hold `words`.

| Service, as of December 2026 | Word times | Hesitations |
| --- | --- | --- |
| ElevenLabs `scribe_v3` (default) | Yes, also laughter, speakers, and up to 1,000 `keyterms` for product and people's names | Kept unless `no_verbatim` is on, so leave it off. The [ElevenLabs `speech-to-text` skill](https://github.com/elevenlabs/skills/blob/main/speech-to-text/SKILL.md) owns the call |
| OpenAI | Only `whisper-1`, which shuts down on 26 February 2027 | Often dropped |
| Whisper or WhisperX on this machine | Yes, with JSON output and word timestamps on | Often dropped, and repeated words merged; nothing leaves the machine |

Then print it for reading:

```bash
bun run "<loaded-cutting-root>/scripts/list-speech.ts" cam.words.json
```

Each line is a phrase with its start and end. Silences stand between the lines, `{braces}` mark hesitations and words said twice, and `<opens like …>` points to other takes of the line. Correct misheard names in your notes, not in the times.

Word times are off by up to about 0.1 s. Where a long silence hides inside a word, or a word is missing that the sentence needs, trust the sound: put an edge there, and the render script names the quiet moments around it.

Without a transcript and without permission or a service to make one, only silences can be cut: say so and ask for one of the two.
</transcribe>

## Look for what must not be shown

<privacy>
Read stills of every screen recording at full size: one a second, and one at every sudden change, because a notification can be there for less than a second. List the changes with their times:

```bash
ffmpeg -hide_banner -i screen.mp4 -vf "select='gt(scene,0.003)',showinfo" -f null - 2>&1 | grep -o "pts_time:[0-9.]*"
```

The threshold is low enough for a small notification on a wide screen; raise it when typing or scrolling fills the list. A slow change, such as a spinner that starts, stays below it. Look for names, addresses, messages, customer data, keys and tokens, browser tabs, other products. Read reflections, whiteboards, and screens behind a presenter too. Write down the seconds and the place.

Repair in this order: another take; a part of the recording without it; a framing that leaves it out at every moment of the move; a solid box, because blurred text can sometimes be read back:

```bash
ffmpeg -i screen.mp4 -vf "drawbox=x=1880:y=30:w=660:h=150:color=0xF4F5F8:t=fill:enable='between(t,5.9,9.1)'" -c:v libx264 -crf 16 -c:a copy screen-clean.mp4
```

Take the color from the still beside the box, and let the box reach about 10 pixels past the text and a few pictures past its time: compression leaves traces of letters around them.

When it is unclear whether something may be shown, ask; when the user is away, leave it out and report it.
</privacy>
