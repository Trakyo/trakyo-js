# Trakyo for JavaScript

Open-source client libraries for [Trakyo](https://trakyo.io): attribution that tells you which
link, video or ad earned each signup and sale.

| Package | What it is |
| --- | --- |
| [`trakyo`](packages/trakyo) | TypeScript SDK for the [Trakyo API](https://trakyo.io/docs/api), and the `npx trakyo` CLI |
| [`@trakyo/analytics`](packages/analytics) | The tracking script for apps, with a React component |
| [`examples/nextjs`](examples/nextjs) | A Next.js signup that is tracked end to end |

Start with a free test workspace, no account needed:

```bash
npx trakyo init
```

## Develop

```bash
npm install
npm test && npm run typecheck && npm run build
npm run generate   # refresh spec/openapi.json from api.trakyo.io and regenerate the types
```

The SDK's types are generated from `spec/openapi.json`, the spec the API publishes. A daily job
checks it against the live API and fails when they differ.

MIT licensed. Issues and pull requests are welcome.
