# Finish

<purpose>
Read from `SKILL.md` step 6, after the user accepted the preview or, when they are away, after the review passed. Mixing and captioning a cut that still changes is work done twice.
</purpose>

## Render

<render>
Render at full size with `--out preview/cut.mp4`, one name for each shape, and run the commands below in `preview/`. The script writes the joined voice as `cut.wav` and the captions as `cut.srt` beside it, encodes the picture once, and joins the sound before encoding it: joining clips that were encoded one by one adds a little silence each time, and lips drift from the voice after a few dozen cuts. The steps below change only the sound, so the picture stays as it is.
</render>

## Voice and music

<mix>
1. Measure the voice and the music:

   ```bash
   ffmpeg -hide_banner -nostats -i cut.wav -af ebur128=peak=true:dualmono=true:framelog=quiet -f null - 2>&1 | grep -E "I:|Peak:"
   ```

2. Turn the voice up to about -14 LUFS, near which the large platforms play everything back; a louder file is only turned down. Broadcast and some clients name another number: theirs wins.
3. Put music at least 20 dB under the voice, the difference that keeps speech clear for people with hearing loss. It may rise where nobody speaks. Leave it out under a testimonial's key line, and out altogether when nobody asked for it.
4. Mix, and catch the remaining peaks at -2 dBTP, because encoding adds up to about 1 dB. For a voice measured at -24 LUFS and music at -30, in a cut of 20.2 s:

   ```bash
   ffmpeg -i cut.wav -i music.wav -filter_complex "[0:a]highpass=f=80,volume=10dB[v];[1:a]volume=-4dB,afade=t=in:d=0.5,afade=t=out:st=18.2:d=2[m];[v][m]amix=inputs=2:duration=first:normalize=0,aresample=192000,alimiter=limit=0.794:level=false:latency=true,aresample=48000[a]" -map "[a]" -c:a pcm_s24le mix.wav
   ffmpeg -i cut.mp4 -i mix.wav -map 0:v -map 1:a -c:v copy -c:a aac -b:a 256k -movflags +faststart ../final/harbor-1920x1080.mp4
   ```

   Without music:

   ```bash
   ffmpeg -i cut.wav -af "highpass=f=80,volume=10dB,aresample=192000,alimiter=limit=0.794:level=false:latency=true,aresample=48000" -c:a pcm_s24le mix.wav
   ```
5. Measure the finished file again. The limiter takes some loudness back: raise `volume` by what is missing until the result is within 0.5 LU, less than anyone hears. When the voice needs more than about 6 dB of limiting to get there, even out loud and quiet clips with `gain` in `cut.json` first; a limiter working that hard is heard.

Music that carries feeling or timing, or that has to end with the cut, belongs to `creative:music`, which gets the finished cut and its spoken windows.
</mix>

## Captions

<captions>
- Always deliver the captions as a file: many people watch without sound, and some cannot hear it. A web player takes `.vtt`: `ffmpeg -i captions.srt captions.vtt`.
- Each render writes `cut.srt` anew, so correct a copy, `captions.srt`, against the paper edit: names and terms, which the recognizer misspells most often, and web addresses, written as addresses instead of as spoken.
- Captions follow the words as cut. Keep two lines at most, broken where the sentence breathes, and never leave a name split from its title or a number from its unit.
- Draw them into the picture with `--burn captions.srt` where the video plays muted and shows no captions of its own, as in most feeds. When that is unknown, as for a website, deliver it with and without. The drawn-in version is a second render, so correct the words first.
- For an upright clip render with `--caption-words 4`, which writes short groups that follow the voice. For larger type or a brand font convert them and set the script to the delivered size, so that font size, outline, and margins are pixels:

  ```bash
  ffmpeg -i captions.srt plain.ass
  sed -e 's/^PlayResX:.*/PlayResX: 1080/' -e 's/^PlayResY:.*/PlayResY: 1920/' -e 's/^Style: Default.*/Style: Default,Arial,84,\&H00FFFFFF,\&H00FFFFFF,\&H00101010,\&H00000000,-1,0,0,0,100,100,0,0,1,6,0,2,130,130,440,1/' plain.ass > captions.ass
  ```

  The last eight numbers are border, outline, shadow, position at the bottom center, the left, right, and bottom margins, and the encoding. Over a light screen the outline is not enough: a border of `3` with an outline of `20` puts the words on a box.
- Captions never cover the mouth, the proof on screen, or a name title. Look at one still for each layout.
</captions>

## Deliver

<deliver>
Deliver one video for each shape with its captions, named after the piece and the shape, such as `harbor-1920x1080.mp4` and `.srt`, each looked at on its own and compared with its preview in length. Record the recordings, licences, consent, and each delivered file through `creative:motion-design` `track` when the project keeps an asset manifest. Upload or publish only when the user asks for that step.
</deliver>
