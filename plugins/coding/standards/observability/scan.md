# Observability: Violation Scan

Any single violation blocks submission by default. Protocol: `essential:directions/standards.md`.

> **During linting**: Only apply a rule's fix if it is a mechanical correction — formatting, naming, documentation, casing, import ordering, or field/function reordering. If the fix would add new logic, change control flow, introduce runtime validation, or alter program behavior, report the violation without fixing it.

> **Scanner-backed rules**: `ERR-HAND-02` has advisory mechanical scanner support (`plugins/coding/scripts/scanners/`). The scanner surfaces candidates only — always re-verify each hit against the rule guide before flagging.

## Quick Scan

- DO NOT bypass the selected language's required failure representation, hierarchy, or the project's established error-handling contract; within those constraints, evaluate a built-in first, then reuse a codebase or installed core/error-library type with its supported code or reason and any required cause, before choosing a durably approved fallback; do not add a dependency merely to satisfy the reuse lookup [`ERR-HAND-01`]
- DO NOT swallow errors silently, such as `catch { return }` without rethrow or typed failure [`ERR-HAND-02`]
- DO NOT drop error context chains [`ERR-HAND-03`]
- DO NOT use conditional branching on base `Error` in catch blocks instead of casting [`ERR-HAND-04`]
- DO NOT use console logging in app/runtime flow [`LOG-OPER-01`]
- DO NOT use log levels that do not match outcome severity, such as `logger.info("payment failed")` [`LOG-OPER-02`]
- DO NOT write log messages without clear action/outcome, such as `logger.info("payment")` [`LOG-OPER-03`]
- DO NOT omit required structured log context fields [`LOG-OPER-04`]
- DO NOT use inconsistent domain terminology [`LOG-OPER-05`]
- DO NOT write a known sensitive value, such as a token, password, or auth header, into a log or an error message [`LOG-RISK-01`]
- DO NOT skip audit logging for security-relevant actions [`LOG-RISK-02`]
- DO NOT omit timing/threshold signals for long operations [`LOG-RISK-03`]
- DO NOT mask, rewrite, drop, or otherwise guard a raw error message, cause, log line, or URL on the presumption that it may hold a sensitive value [`LOG-RISK-04`]

## Rule Matrix

| Rule ID | Violation | Bad Examples |
|---|---|---|
| `ERR-HAND-01` | Selected failure or established project contract bypassed, compliant existing error bypassed, dependency added merely for reuse, supported discriminator or cause omitted, or fallback conflicts with selected rules or lacks durable user approval | bare `RangeError` bypassing project `ValidationError` middleware; bare `ValueError` for a Python domain failure; throw-only flow for an expected recoverable TypeScript failure; new error package added only for reuse; wrapped failure passed to a type with no supported cause; `throw new Error("not found")` where `ERR-HAND-02` requires a domain error or without a linked approval record |
| `ERR-HAND-02` | Error is swallowed silently | `catch { return }` |
| `ERR-HAND-03` | Error context chain is not preserved | `logger.error(error.message)` |
| `ERR-HAND-04` | Conditional branching on base `Error` in catch instead of casting | `error instanceof Error ? error.message : String(error)` |
| `LOG-OPER-01` | Console logging used in app flow | `console.log("processing")`; `console.log("This is wrong")` |
| `LOG-OPER-02` | Log level does not match outcome | `logger.info("payment failed")` |
| `LOG-OPER-03` | Message lacks action/outcome clarity | `logger.info("payment")`; `logger.error("Error: " + error.message)` |
| `LOG-OPER-04` | Logs omit structured context fields | `logger.info("done")` |
| `LOG-OPER-05` | Domain terminology is inconsistent | `logger.info("client login failed")` |
| `LOG-RISK-01` | Sensitive data appears in logs or error messages | `logger.info("token", { token })`; `logger.warn("auth failed", { password })` |
| `LOG-RISK-02` | Security-relevant action not audited | `updateUserRole(data)` |
| `LOG-RISK-03` | Long operation has no timing signal | `generateInvoice(data); // no duration metric/log` |
| `LOG-RISK-04` | Raw text guarded on presumption | `new SyncError("sync failed") // cause dropped in case it holds a token`; `logger.error(maskSecrets(error.message))`; `logger.info("calling endpoint", { url: stripQuery(url) })` |
