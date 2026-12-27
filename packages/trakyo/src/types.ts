import type { paths } from "./generated/openapi.js";

export type { paths };
export type HttpMethod = "get" | "post" | "put" | "patch" | "delete";

/** Every path that has an operation for method `M`. */
export type PathsFor<M extends HttpMethod> = {
  [P in keyof paths]: paths[P][M] extends { responses: unknown } ? P : never;
}[keyof paths];

type Op<P extends keyof paths, M extends HttpMethod> = NonNullable<paths[P][M]>;
type Params<O> = O extends { parameters: infer X } ? X : {};

/** `{ path: … }` when required, `{ path?: … }` when optional, nothing when the operation has none. */
type ParamPart<O, K extends "path" | "query"> =
  Params<O> extends { [k in K]: infer X }
    ? [X] extends [never] ? {} : { [k in K]: X }
    : Params<O> extends { [k in K]?: infer X }
      ? [NonNullable<X>] extends [never] ? {} : { [k in K]?: NonNullable<X> }
      : {};

type BodyPart<O> =
  O extends { requestBody: { content: { "application/json": infer B } } }
    ? { body: B }
    : O extends { requestBody?: { content: { "application/json": infer B } } }
      ? { body?: B }
      : {};

export interface CommonOptions {
  /** Extra headers. `X-Trakyo-Account` here overrides the client's `account`. */
  headers?: Record<string, string>;
  /** Makes a retried write safe. The SDK makes one for you on endpoints that honor it. */
  idempotencyKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
}

export type RequestOptions<P extends keyof paths, M extends HttpMethod> =
  ParamPart<Op<P, M>, "path"> & ParamPart<Op<P, M>, "query"> & BodyPart<Op<P, M>> & CommonOptions;

/** Options are optional when nothing in them is required. */
export type OptionsArg<P extends keyof paths, M extends HttpMethod> =
  {} extends RequestOptions<P, M> ? [options?: RequestOptions<P, M>] : [options: RequestOptions<P, M>];

type Json<R> = R extends { content: { "application/json": infer B } } ? B : undefined;
type Success<R> = { [C in keyof R]: C extends 200 | 201 | 202 | 204 ? Json<R[C]> : never }[keyof R];

/** The JSON a successful call returns. */
export type ResponseBody<P extends keyof paths, M extends HttpMethod> = Success<Op<P, M>["responses"]>;
