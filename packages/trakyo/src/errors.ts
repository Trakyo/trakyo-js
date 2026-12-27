/** The `error` object every Trakyo API error carries. @see https://trakyo.io/docs/errors */
export interface ApiErrorBody {
  type?: string;
  code: string;
  message: string;
  doc_url?: string;
  request_id?: string;
  param?: string;
  details?: unknown;
  [extra: string]: unknown;
}

/** Base class: every error this SDK throws is a TrakyoError. */
export class TrakyoError extends Error {
  override name = "TrakyoError";
  /**
   * The Idempotency-Key the failed request carried, when it had one. A timeout or a dropped
   * connection may still have been stored: re-send with this same key (the `idempotencyKey`
   * option) and the write can never be counted twice.
   */
  idempotencyKey?: string;
}

/** The API answered with an error status. `code` is stable; switch on it, not on `message`. */
export class TrakyoAPIError extends TrakyoError {
  override name = "TrakyoAPIError";
  readonly status: number;
  readonly code: string;
  readonly type: string | undefined;
  readonly requestId: string | undefined;
  readonly docUrl: string | undefined;
  readonly param: string | undefined;
  readonly body: ApiErrorBody;
  readonly headers: Headers;

  constructor(status: number, body: ApiErrorBody, headers: Headers) {
    super(`${status} ${body.code}: ${body.message}`);
    this.status = status;
    this.code = body.code;
    this.type = body.type;
    this.requestId = body.request_id ?? headers.get("x-request-id") ?? undefined;
    this.docUrl = body.doc_url;
    this.param = body.param;
    this.body = body;
    this.headers = headers;
  }
}

export class BadRequestError extends TrakyoAPIError { override name = "BadRequestError"; }
export class AuthenticationError extends TrakyoAPIError { override name = "AuthenticationError"; }
export class PermissionDeniedError extends TrakyoAPIError { override name = "PermissionDeniedError"; }
export class NotFoundError extends TrakyoAPIError { override name = "NotFoundError"; }
export class ConflictError extends TrakyoAPIError { override name = "ConflictError"; }
export class UnprocessableEntityError extends TrakyoAPIError { override name = "UnprocessableEntityError"; }
export class RateLimitError extends TrakyoAPIError { override name = "RateLimitError"; }
export class InternalServerError extends TrakyoAPIError { override name = "InternalServerError"; }

/** No HTTP answer at all: DNS, TCP, TLS or a dropped connection. */
export class TrakyoConnectionError extends TrakyoError {
  override name = "TrakyoConnectionError";
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

/** The request took longer than `timeoutMs`. */
export class TrakyoTimeoutError extends TrakyoConnectionError {
  override name = "TrakyoTimeoutError";
}

export function errorFor(status: number, body: ApiErrorBody, headers: Headers): TrakyoAPIError {
  const C =
    status === 400 ? BadRequestError
    : status === 401 ? AuthenticationError
    : status === 403 ? PermissionDeniedError
    : status === 404 ? NotFoundError
    : status === 409 ? ConflictError
    : status === 422 ? UnprocessableEntityError
    : status === 429 ? RateLimitError
    : status >= 500 ? InternalServerError
    : TrakyoAPIError;
  return new C(status, body, headers);
}
