# Attachments

For inline README playback, upload the video to the PR description and read back the permanent GitHub attachment URL:

```bash
gh pr edit 123 --attach ./demo.mp4
gh pr view 123 --json body --jq .body
```

Keep the new `https://github.com/user-attachments/assets/…` URL on its own line in both the description and README. Reuse an existing upload of the same video. Verify GitHub renders a player in both places. A repository file link can trigger a download.

Place local references where the media belongs within the validated PR body (`pr-body.md`):

```markdown
Before the fix:
![Before](./before.png)

After the fix:
![After](./after.png)

Demonstration:
[Video](./demo.mp4)
```

```bash
gh pr edit 123 --body-file pr-body.md \
  --attach ./before.png --attach ./after.png --attach ./demo.mp4
```

`gh` replaces the local references with uploaded URLs in place; unreferenced attachments are appended.
