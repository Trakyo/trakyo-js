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
    inject({ host, src });
  }, [host, src]);
  return null;
}

/** The visitor id once the script has set it, else null. */
export function useTrakyoId(timeoutMs?: number): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void getTrakyoId(timeoutMs).then((v) => { if (live) setId(v); });
    return () => { live = false; };
  }, [timeoutMs]);
  return id;
}
