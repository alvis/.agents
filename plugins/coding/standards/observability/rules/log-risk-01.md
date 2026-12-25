# LOG-RISK-01: Never Log Sensitive Data

## Intent

Never write a value known to be a secret or direct PII into a log or an error message: passwords, tokens, API keys, auth headers, credit-card data, sensitive full payloads, or raw email in message strings. Log stable identifiers (`userId`, `orderId`) and sanitized metadata instead.

## Fix

```typescript
action.log.info("created api token", {
  userId,
  tokenId,
  tokenPreview: `${token.slice(0, 4)}***`,
});
```

### Stable identifiers only

```typescript
// log userId, never email or PII
action.log.info("User login successful", {
  operation: "auth:login",
  userId: user.id,
  loginMethod: "oauth",
  provider: "google",
});

// ❌ BAD: includes PII
// console.log(`User ${user.email} logged in`);
```

## Never Log

- Passwords or tokens
- PII (Personal Identifiable Info)
- Credit card numbers
- API keys or secrets
- Full request bodies with sensitive data
- User email addresses in messages (use `userId` instead)

## Edge Cases

- When existing code matches prior violation patterns such as ❌ `logger.info("token", { token })` or ❌ `logger.warn("auth failed", { password })`, refactor before adding new behavior.
- Redact or omit an attribute by what its field holds, such as a password, token, or email, never because a value inside it might be sensitive. `LOG-RISK-04` covers raw error messages, causes, log lines, and URLs.

## Related

LOG-RISK-02, LOG-RISK-03, LOG-RISK-04, LOG-OPER-01
