# Run paid music jobs

<purpose>
Read from `SKILL.md` step 4 before submitting any paid generation, and again before comparing takes or handing over the accepted one.

Choose the workflow by what must survive the next revision. Explore with complete takes while the direction is open; once a hook, voice, or timing is approved, switch to a route that preserves it ([refine](refine.md)). The ElevenLabs `music` skill owns call shapes; this direction owns the job discipline around them.
</purpose>

## Admit each paid call deliberately

<paid-calls>
Before every paid call, confirm:

- **Permission**: the user approved this spend. Generation, fine-tuning, and publication are separate permissions; an official connector grants none of them.
- **Inputs**: lyrics, reference audio, and voices are owned or permitted for this use, and the receipt says how that is known.
- **Model**: an exact model ID the account can use, never a default that may silently change.
- **Candidate count**: count outputs, not requests; some providers return two songs per request by default and bill each ([tools](../references/tools.md)).
- **Budget**: projected cost fits the remaining budget after reserving in-flight jobs; reject new work when it does not.
- **Secrets**: the API key lives in the environment or a secret store, never in the project, receipts, or logs.
</paid-calls>

## Submit, reconcile, persist

<submit-persist>
1. Write the request to a receipt file before sending it, so an interrupted call still leaves a record.
2. Send it once. Never retry a paid create automatically: on a timeout or an uncertain response, check the provider's history or status for the job before resubmitting. Use an idempotency key only where the provider documents its scope and retention.
3. Follow the provider's actual contract: direct audio, an asynchronous task to poll, or a stream. Record every returned job or song ID in the receipt.
4. ElevenLabs' detailed music stream is server-sent events with CRLF line endings: normalise line endings before splitting events, or the parser misses every boundary. Audio arrives as base64 chunks: decode each, concatenate the bytes, then remux (`ffmpeg -i raw.mp3 -c copy take.mp3`) to get a valid file; the raw concatenation is not one. Observed in an October 2026 run.
5. Save audio and stems at once: signed download URLs expire, and a seed or job ID is not an archive. Keep the provider's original encoded file beside any working WAV; converting lossy audio to WAV restores nothing.
6. Save the raw stream before decoding it: ElevenLabs publishes no field list for its events, and a parsing mistake must not cost a second call.
7. Keep paid calls out of any later build. Work that uses the music reads the saved local file and never fetches or generates audio itself.
</submit-persist>

## Store and name

<storage>
- Keep a `music` folder beside the work it serves, holding `plan.json`, `lyrics.md`, `timing.json`, `receipts/`, and `takes/`. Keep the audio bytes out of Git.
- Name files by project, role, and revision: `<slug>_take-03_original.mp3`, `<slug>_audio-timing_v03.wav`, `<slug>_audio-final_v03.wav`.
- Each receipt holds provider, model, account and access route, request, inputs and their rights, job IDs, candidate count, estimated and billed cost, output hash, measured duration, and the accept or reject decision with its reason. When the calling work keeps its own asset record, as `creative:motion-design` does, provenance and rights go there and the receipt points to it.
- Keep rejected takes' receipts: they explain the cost and why the accepted take won.
</storage>

## Check a take without hearing it

<validate>
Run these before anyone listens:

- **File**: `ffprobe` for duration and format, `ffmpeg -af silencedetect` for unintended silence, `ffmpeg -af ebur128=peak=true` for clipping and true peak.
- **Words**: speech recognition on the take, compared with the lyrics for meaning rather than word for word. A reworded or dropped line is fine while its section still carries the idea and the hook is sung.
- **Singers**: in a duet, separate the voice from the band with a stem tool ([tools](../references/tools.md#stems) or a local separator such as Demucs) and measure the median pitch in each singer's own lines. A second singer whose median matches the first's was probably sung by the same voice.
- **Shape**: every planned section, gap, and silence is present, as [measure](measure.md) finds them.

Then the user listens, with the picture when there is one, for words, pronunciation, voice continuity, motif, emotional fit, and transitions. An agent's description of audio is not listening evidence.
</validate>

## Compare takes

<compare-takes>
- Freeze the words, brief, and constraints before generating, and give each variant the same number of outputs; tuning one variant repeatedly while another keeps its first attempt is not a comparison.
- Apply hard gates before preference: permitted use, usable export, the hook and each section's idea sung, sections within half a bar of the approved plan, authorised references.
- Loudness-match takes before the user compares them, because the louder take reliably sounds better. Play them unlabelled when practical.
- Judge preference, constraint adherence, revision success, and cost separately. Cost per accepted take counts every rejected output, billed retry, revision, stem operation, and finishing hour; a cheaper first take can cost more to finish.
- For a target language other than English, have a speaker of it review pronunciation; English demos say nothing about it.
- When choosing between providers rather than takes, run the same three briefs through each with three outputs per brief, a sample budget rather than statistical proof; keep every output including failures, then compare each provider's native editing route on one requested change to a protected section.
</compare-takes>

## Hand over a timing-locked version

<handoff>
Hand over one named, timing-locked revision: the accepted master, its hash, the [timing map](measure.md#timing-map) measured from it, any stems, and the saved plan. Its start, duration, and sample rate must match what the map was measured from. A later performance edit reopens what [refine](refine.md#reopen-after-a-change) lists. Publishing is a separate permission from generating.
</handoff>
