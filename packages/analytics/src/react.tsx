"use client";
import { useEffect, useState } from "react";
import { type InjectOptions, getTrakyoId, inject } from "./index.js";

export * from "./index.js";

/**
 * Loads Trakyo's tracking script on every page of a React app. Put it once, near the root:
 *
 * ```tsx
 * <Analytics host="go.yoursite.com" />
 * ```
 *
 * Page changes in a single-page app are tracked by the script itself.
 */
export function Analytics(props: InjectOptions): null {
  const { host, src } = props;
  useEffect(() => {
    try {
      inject({ host, src });
    } catch (e) {
      // A bad host must never take the page down: say so and skip tracking.
      console.error(e);
    }
  }, [host, src]);
  return null;
}

/** The visitor id once the script has set it, else null. */
export function useTrakyoId(timeoutMs?: number): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    void getTrakyoId(timeoutMs, ac.signal).then((v) => { if (!ac.signal.aborted) setId(v); });
    return () => ac.abort(); // stop polling on unmount
  }, [timeoutMs]);
  return id;
}
