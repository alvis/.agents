# TYP-CORE-05: `const` by Default

## Intent

Use `const` wherever a `const` form exists. A `let` that only carries a value out of a `try`, `if` or loop is a violation: bind the value where it is produced.

## Fix

```typescript
const userId = "user-123";
const config = { apiUrl: "https://api.example.com" };
const users = await fetchUsers();
```

### Values Out of `try`, `if` and Loops

```typescript
// ❌ BAD: let only carries the response out of the try
let response: Response;
try {
  response = await fetch(url);
} catch (cause) {
  throw new NetworkError("request failed", { cause });
}
```

```typescript
// ✅ GOOD: .catch() on the awaited call
const response = await fetch(url).catch((cause: unknown) => {
  throw new NetworkError("request failed", { cause });
});

// ✅ GOOD: a small function returns the value, where .catch() cannot apply
const parsePayload = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch (cause) {
    throw new PayloadError("invalid JSON", { cause });
  }
};
const payload = parsePayload(raw);

// ✅ GOOD: ternary instead of assigning in if/else
const timeout = isSlow ? SLOW_TIMEOUT : DEFAULT_TIMEOUT;

// ✅ GOOD: find instead of assigning in a loop
const owner = members.find((member) => member.isOwner);
```

### Functional Approach Instead of Mutation

```typescript
// ✅ GOOD: functional approach instead of mutation
const processedUsers = users.map((user) => ({ ...user, processed: true }));
const validUsers = users.filter((user) => user.isActive);
const total = items.reduce((sum, item) => sum + item.value, 0);

// ✅ GOOD: the next iteration reads what this one assigned; recursion would only hide the loop
let cursor: string | undefined;
do {
  const page = await listPage(cursor);
  await handle(page.items);
  cursor = page.nextCursor;
} while (cursor !== undefined);

// ❌ BAD: let when const would work
let baseUrl = "https://api.example.com"; // never reassigned
let userCount = users.length; // never reassigned

// ❌ BAD: unnecessary mutation
let processedUsers = [];
for (const user of users) {
  processedUsers.push({ ...user, processed: true });
}
```

Most accumulation patterns can use `reduce()`, conditionals can use ternary, multi-step transforms can use method chaining.

## Checking a Change

- A `let` on a line the change adds or edits is a finding unless no `const` form exists.
- A `let` the change leaves alone is no finding and fails no file in review.
- A review lists each scanner hit on added or edited lines that it dismisses, with file, line and reason, in the `TYP-CORE-05` rule evidence, which the published review prints.

## Edge Cases

- A writer about to add behavior beside a never-reassigned `let`, such as ❌ `let baseUrl = "https://api"`, makes it `const` first.

## Related

TYP-CORE-01, TYP-CORE-07
