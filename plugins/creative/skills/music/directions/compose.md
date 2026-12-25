# Compose to a plan

<purpose>
Read from `SKILL.md` steps 3 and 4. Turn the idea and words into a sectioned plan that a music model can follow, then generate from it.
</purpose>

## Lock the grid

<grid>
Choose a tempo from the mood's range and 4/4 unless the style says otherwise; one bar lasts `240 / BPM` seconds in 4/4. Every section lasts whole bars. While a storyboard is still being finalized, move its boundaries onto bars rather than bending the tempo; a move over half a bar means the moment needs re-pacing, so raise it with whoever owns the picture. A finished cut or narration keeps its times, and tempo and bar counts are chosen to fit it. [Scoring](scoring.md#tempo-arithmetic) holds the arithmetic for fixed lengths and frame rates.
</grid>

## Fit the words

<words>
- Draft two or three versions of each sung section, each a different angle on the same idea (cheekier, warmer, another language mix) in the same bars, so the user picks or mixes instead of approving the only draft they saw. Keep them all in `lyrics.md` with the chosen one first.
- One or two bars per sung line and about one stressed syllable per beat, so the model neither rushes nor stretches.
- Open the section with the strongest first downbeat with the hook.
- Plain words, consistent rhyme, no artist names, no copyrighted lyrics.
</words>

## Write the plan

<plan>
One chunk per musical section:

- `text` holds a `[Section]` label, its lyric lines, and cues such as `{drum fill}` or `{drop}`.
- `duration_ms` is bars times bar length, and at least 3,000, ElevenLabs' minimum. Merge a shorter section into its neighbour and mark the change with a cue.
- The first chunk's `positive_styles` carries genre, instruments, vocal character, `<BPM> BPM`, and mood; each later chunk's carries that section's tone and rhythm.
- `negative_styles` carries exclusions. Name the wanted instruments in the positive styles and list the generic default here (`generic synth pads`), because an unnamed arrangement comes back as the blandest one the model knows.

For one particular person's singing voice, use a route that documents consented singing-voice reference ([tools](../references/tools.md)) and have the user judge the likeness separately from the words. A cloned speaking voice does not sing, and a style reference does not carry the singer over.

For several singers, describe voices far apart in pitch (a high bright woman, a low warm man) and give each whole lines before they sing together. Close voices come back as one singer. ElevenLabs documents no way to assign a line to a singer, so give each solo passage its own chunk, with that voice alone in its `positive_styles`, and check who sang on the take. Keep singer names out of `text`, where they may be sung.

Save the plan beside the takes as the music's source of truth.
</plan>

## Generate

<generate>
| Sound | Path |
| --- | --- |
| Instrumental bed for a finished draft, no section control | The video-to-music endpoint, with mood as description and tags. It cannot regenerate one section, so when a section fails, switch to a plan instead of retrying |
| Everything else: vocals, lyrics, or named hits | The plan |

When a needed control may be missing, check [tools](../references/tools.md) before choosing a provider. Clear the checks in [takes](takes.md) before any paid call. Compose with the detailed streaming call, word timestamps enabled, the latest model the ElevenLabs `music` skill names, a fixed `seed`, and `store_for_inpainting` on, because a take that was not stored cannot be repaired in place later. If the account rejects storing, tell the user that every repair will mean a new take. The seed traces a take but does not replay it exactly, so the saved bytes are the only copy. Save them with the returned plan, metadata, and any timestamps.
</generate>
