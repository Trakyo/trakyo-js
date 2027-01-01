/**
 * Setup checks: `trakyo.setup.verify(url)` (is the tag on the page?) and
 * `trakyo.setup.journey(trakyoId)` (did this visitor's visit, sale and lead get credited to a link?).
 */

/**
 * The journey statuses, from "nothing tracked" to "credited":
 * - `no_visit`: the server has never seen this visitor id.
 * - `visit_not_from_link`: visited, but not through a Trakyo link.
 * - `visit_from_link`: visited through a link; no sale yet.
 * - `converted_unattributed`: a sale arrived, but it is not credited to a link.
 * - `attributed`: a sale is credited to the link that earned it.
 */
export type JourneyStatus =
  | "no_visit"
  | "visit_not_from_link"
  | "visit_from_link"
  | "converted_unattributed"
  | "attributed";

/**
 * The response of `GET /v1/setup/journey`. Not in the published OpenAPI spec yet, so it is typed by hand
 * here; `trakyo.request("get", "/v1/setup/journey", …)` returns it untyped if the shape moves.
 */
export interface SetupJourney {
  object: "setup_journey";
  trakyo_id: string;
  status: JourneyStatus;
  visitor: {
    seen: boolean;
    visits: number;
    first_seen_at: string | null;
    last_seen_at: string | null;
    page_domains: string[];
    via_tracked_link: boolean;
  };
  lead: { id: string } | null;
  conversions: Array<{
    kind: string;
    external_id: string;
    amount: number | string | null;
    currency: string | null;
    created_at: string;
    attributed: boolean;
    reason: string | null;
    content_item_id: string | null;
  }>;
  next_step: string;
}
