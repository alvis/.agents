# LOG-RISK-04: Never Presume Raw Text Is Sensitive

## Intent

Treat a raw error message, error cause, log line, or URL as ordinary text. Never presume it holds a secret or PII, and add no masking, rewriting, omission, wrapper, test, or documentation to guard against that. Such a leak is very unlikely, while each guard has to be maintained and removes the detail that diagnoses a failure.

## Decision Test

Ask what shows that the text holds a sensitive value:

| Evidence | Decision |
|---|---|
| The code itself puts a value it knows is sensitive into the text, such as `` new AuthError(`rejected password ${password}`) `` or logging a URL it built with an API key | Leave that value out of the message or log, under `LOG-RISK-01` |
| Output captured in real use, not a made-up value, shows a sensitive value in the text | Fix the source that puts it there, under `LOG-RISK-01` |
| A library, provider, or caller could have put one there: a third-party message, an error quoting the input it refused, a configured address | Pass the text through unchanged |

## Fix

```typescript
// ❌ BAD: hides the reason in case the provider's message holds a token
throw new SyncError("sync failed; the cause is withheld");

// ✅ GOOD: keeps the message and cause as they are
throw new SyncError(`failed to sync from ${url}: ${exception.message}`, {
  cause: exception,
});
```

## Edge Cases

- A project's existing central redaction step in its logger or reporter stays. Do not extend it for a shape nobody has observed, and do not repeat it at the source of a message.
- A guard already added on presumption is removable complexity under `GEN-CONS-03`.

## Related

LOG-RISK-01, ERR-HAND-03, GEN-SAFE-04, GEN-CONS-03
