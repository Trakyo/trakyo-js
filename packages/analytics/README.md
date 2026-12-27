# @trakyo/analytics

Trakyo's tracking script for apps: load it, report conversions, identify visitors, and read the
visitor id to send with server-side conversions. Includes a React component. Works with Next.js,
Remix, Vite and plain JavaScript; it does nothing on the server.

```bash
npm install @trakyo/analytics
```

```tsx
// app/layout.tsx (Next.js) or your root component
import { Analytics } from "@trakyo/analytics/react";

<Analytics host="go.yoursite.com" />
```

`host` is your tracking domain from Trakyo (Custom domains). Without one the script loads from
`trakyo.link`. Page changes in a single-page app are tracked by the script itself.

```ts
import { getTrakyoId, identify, trackConversion, inject } from "@trakyo/analytics";

inject({ host: "go.yoursite.com" });            // without React

const visitorId = await getTrakyoId();          // save it on the user or order
await identify({ email: "buyer@company.com" }); // after a custom form or sign-in
await trackConversion({ value: 49, currency: "USD", orderId: "cs_test_…" });
```

None of these throw. `trackConversion` resolves with `{ error: "trakyo_not_loaded" }` when the
script could not load (an ad blocker, say), so report sales from your server where you can: send
`visitorId` as `identity.trakyo_id` with the [`trakyo`](https://www.npmjs.com/package/trakyo) SDK.

**Booking or form embeds** (Calendly, Typeform, HubSpot…): put the plain tag in `<head>` on those
pages instead, so it runs before the embed does:

```html
<script src="https://go.yoursite.com/api/js/latest.js"></script>
```

**Several domains** (a site on one, checkout on another): list the other domain in Trakyo, or with
the SDK (`trakyo.sites.add("checkout.example.com")`); visitors then keep one id across both.

The script stays hosted rather than bundled, so fixes reach your site without a redeploy.

MIT licensed.
