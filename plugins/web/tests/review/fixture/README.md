# Walkthrough review fixture

Cairnfile is a small fictional product site used to measure the `web:review` walkthrough action: a reviewer visits it as a person would, and its findings are scored against a key kept outside this repository. The site has a home page, docs with a quickstart, search, a two-step trial signup that stores fake data only in the browser, and a not-found page. It makes no external requests.

Two variants render from the same page sources. `variants.ts` holds the settings that differ between them; `serve.ts` renders either one.

## Serve it

```bash
bun plugins/web/tests/review/fixture/serve.ts --variant seeded --port 4310
bun plugins/web/tests/review/fixture/serve.ts --variant clean --port 4311
```

Each command serves on `http://localhost:<port>` until stopped. Unknown addresses answer with status 404, and images arrive 1.5 seconds after their request, as they would over a real connection.
