import { Analytics } from "@trakyo/analytics/react";
import type { ReactNode } from "react";

export const metadata = { title: "Trakyo example" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Analytics host={process.env.NEXT_PUBLIC_TRAKYO_HOST} />
      </body>
    </html>
  );
}
