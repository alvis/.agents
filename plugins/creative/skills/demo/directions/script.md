# Write the script

<purpose>
Read from `SKILL.md` step 5 for a recorded video. Turn the path into lines a person can say and pictures that prove them, in a [take sheet](../templates/take-sheet.md).
</purpose>

## Shape

<shape>
| Part | Its job | 30 s | 90 s | 3 min |
| --- | --- | --- | --- | --- |
| `open` | The viewer's situation in the words they would use | 0–4 s | 0–10 s | 0–15 s |
| `result` | The finished result on the real screen | 4–9 s | 10–20 s | 15–30 s |
| `path` | How it got there from the start state, one action a line | 9–22 s | 20–65 s | 30–130 s |
| `proof` | The result again with its measure, answering the first doubt | 22–26 s | 65–80 s | 130–165 s |
| `ask` | One next step | 26–30 s | 80–90 s | 165–180 s |

These are starting allocations; scale them in proportion for a length in between. Three things hold at every length:

- No greeting, company history, logo animation, or "in this video". The opening is where viewers decide to stay.
- The result appears in the first half, because the average viewer of a short product video leaves about halfway through.
- The product is on screen for more than half of the running time; it is what the viewer came to see.

Open on the result itself when it needs no introduction, and swap the first two parts. Above two minutes, give each chapter its own result, and a title that states the claim.
</shape>

## Lines

<lines>
One row of the take sheet is one thought over one picture. It is the unit the presenter repeats and the editor moves.

- Say what it means for the viewer; the screen already shows what is being clicked.
- Name a thing just before it appears, so the viewer is looking at the right place, then stop talking while it changes.
- After a change, hold still long enough to find it and read it: about one second, plus one second for every three words they must read, which is the pace of comfortable subtitles.
- Speak to one person as "you". Use contractions, short words, and the viewer's own terms.
- Write numbers and symbols as they are said ("four hundred receipts"), so nobody stalls on them and the timing is right. Spell a hard name the way it sounds, in square brackets after it.
- Replace "easy", "powerful", "seamless", and "just" with the thing that would make a viewer say it.

| Weak | Better | Reason |
| --- | --- | --- |
| "Now I'll click on Import and select my file." | "This is every receipt from March, straight off my phone." | The click is visible; the meaning is not |
| "Our powerful engine intelligently matches records." | "It found the coffee I'd paid for twice." | A picture the viewer can check |
| "As you can see, it's really easy to use." | *(silence while it finishes)* | The viewer decides that |
| "We're excited to announce our new reconciliation module." | "It's the last day of the month, and you're still looking for one receipt." | The viewer's day, not the company's |
</lines>

## Suggest lines to the presenter

<suggestions>
- Build lines from the phrases collected in the interview; a presenter sounds natural in words they have already used.
- For the opening and the ask, offer three wordings that differ in approach, such as a moment, a question, and a sourced number. Put the best in the take sheet and the others under Other wordings. The other lines get one wording each.
- Have them read each line aloud without rehearsing. Change the line, not the person, wherever they trip, run out of breath, or put it differently; their version usually wins.
- Put a cue in square brackets inside the line, such as `[smile]`, or `[beat]` for a pause of about a second, which the timing check counts. Put at most one stressed word in capitals. More marks make people perform the marks.
- Never write a personal story, feeling, or credential the presenter did not give you.
</suggestions>

## Who is on screen

<camera>
| Camera | Shows | Use for |
| --- | --- | --- |
| `face` | The presenter alone | The opening, a judgement or a promise, the ask |
| `inset` | The screen, with the presenter small in a corner | A long path that needs a human guide, when nothing under the corner matters |
| `screen` | The screen alone, with voice or silence | Anything the viewer must read or check |
| `card` | A still title or end card | The next step, held long enough to read, or a chapter title |

A face earns trust and attention, and competes with anything that must be read at the same moment. Bring it in where a person makes the difference, and change over at the end of a thought. When nobody wants to be on camera, use `screen` with a human voice.
</camera>

## Check the timing

<timing>
Run the check from this skill's root whenever the lines change. `--length` is the target in seconds; `--pace` is words a minute and defaults to 150, the middle of ordinary speech. Replace it with the presenter's own pace: time them reading one minute of the script.

```bash
bun run "<loaded-demo-root>/scripts/take-sheet.ts" check take-sheet.md --length 90 --pace 150
```

It lists each line's start and speaking time, when the result first appears, and how much of the time shows the product, then the findings, and exits 1 when there are any. Exit 2 means that the table could not be read, so nothing was checked. When a line does not fit, cut words before adding seconds, and never plan to talk faster.

Print the presenter's text once the check passes. It puts the lines spoken on camera first and the voice-only lines after them, because they are separate recording set-ups:

```bash
bun run "<loaded-demo-root>/scripts/take-sheet.ts" prompter take-sheet.md > prompter.txt
```

[The example](../examples/take-sheet.md) shows a finished script with its recordings filled in.
</timing>
