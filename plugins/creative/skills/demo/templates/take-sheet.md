# Take sheet

The script of a recorded demo, and its log once it is recorded. `scripts/take-sheet.ts` reads the Script and Other wordings tables, so keep their column names. The editor starts from the finished sheet.

- **Line**: a unique number, said aloud before each take.
- **Part**: `open`, `result`, `path`, `proof`, or `ask`.
- **Say**: the exact words, with cues in square brackets. Write `—` for a silent line.
- **Screen**: what happens on the product. Write `—` when only the presenter or a card is seen.
- **Must see**: the click, change, or words the viewer may not miss, which the editor holds on. Before the screen has been walked, write what you expect and end it with `(unverified)`.
- **Camera**: `face`, `inset`, `screen`, or `card`.
- **Seconds**: planned length, including the hold after a change.
- **File**, **In**, **Out**: the chosen take and its start and end in seconds inside the file. For picture and voice from two files, give the picture first, then `;`, then the voice.
- **Alternates**: other usable takes as `file in–out`.

Write a `|` inside a cell as `\|`.

```markdown
# ⟨Demo title⟩: take sheet

Length: ⟨seconds⟩ · Pace: ⟨words a minute⟩ · Shape: ⟨16:9 | 9:16 | 1:1⟩

## Script

| Line | Part | Say | Screen | Must see | Camera | Seconds | File | In | Out | Alternates |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | open | ⟨words⟩ | — | — | face | ⟨5⟩ | | | | |
| 2 | result | ⟨words⟩ | ⟨action⟩ | ⟨change⟩ | screen | ⟨6⟩ | | | | |

## Other wordings

| Line | Say |
| --- | --- |
| 1 | ⟨a different approach to the same line⟩ |

## Recordings

| File | Set-up | Size and frame rate | Sync at | Room tone |
| --- | --- | --- | --- | --- |
| ⟨name⟩ | ⟨camera, screen, or microphone⟩ | ⟨3840×2160, 30⟩ | ⟨seconds⟩ | ⟨in–out⟩ |
```
