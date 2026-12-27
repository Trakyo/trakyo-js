# Trakyo + Next.js

Track visits, tie each signup to the visit that brought it, and report it from your server.

```bash
npx trakyo init          # a free test workspace; writes TRAKYO_API_KEY to .env.local
npm install && npm run dev
```

- `app/layout.tsx`: `<Analytics />` loads the tracking script on every page.
- `app/page.tsx`: the signup form sends the visitor id (`trakyo_id`) with the email.
- `app/api/signup/route.ts`: reports the signup from the server with the `trakyo` SDK, keyed on
  that visitor id, so the signup is credited to the link or ad that earned it.

Set `NEXT_PUBLIC_TRAKYO_HOST` to your own tracking domain once you have one (see Custom domains in
Trakyo); until then the script loads from `trakyo.link`.
