/**
 * Forwards pre-signed S3 requests from the proxy's own host name to the bucket's S3 endpoint, for
 * networks that block the endpoint. It holds no secret: the endpoint checks each URL's signature,
 * expiry and signed headers as if the browser had called it directly.
 *
 * Only Web-standard APIs here; each platform supplies an `Upstream` in `src/platforms`.
 */

import type { Bucket, Config } from "./config.ts";

/** A request for the S3 endpoint. */
export interface UpstreamRequest {
  url: string;
  method: string;
  headers: Headers;
  /** On PUT, the body and its length, which must reach the endpoint unchanged; null otherwise. */
  body: ReadableStream<Uint8Array> | null;
  contentLength: number | null;
}

/**
 * Sends a request to the S3 endpoint and returns its response as is. It must never follow a
 * redirect, which would carry the signature to another host, nor decode a compressed body, whose
 * `Content-Encoding` the browser decodes itself.
 */
export type Upstream = (request: UpstreamRequest) => Promise<Response>;

export type Handler = (request: Request) => Promise<Response>;

const METHODS = ["GET", "HEAD", "PUT"];
const CONDITIONAL_READ_HEADERS = [
  "range",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
];
/** Signed headers the upstream sets itself, or that only describe the connection. */
const SET_BY_UPSTREAM = new Set(["host", "content-length"]);

/** The bucket name of an object request (`/<bucket>/<key>`), or null for anything else. */
function objectBucket(url: URL): string | null {
  const [, bucket, ...key] = url.pathname.split("/");
  if (!bucket || key.length === 0 || key.some((segment) => segment === "")) return null;
  return bucket;
}

/** Only pre-signed object reads and writes: no bucket operations, no other S3 sub-resources. */
function isPresignedObjectQuery(url: URL): boolean {
  if (!url.searchParams.has("X-Amz-Signature")) return false;
  // AWS SDK v3 signs in `x-id` and its hoisted `x-amz-*` headers in lower case.
  return [...url.searchParams.keys()].every(
    (name) =>
      name.toLowerCase().startsWith("x-amz-") || name.startsWith("response-") || name === "x-id",
  );
}

/** The URL the app signed, rebuilt from the proxy's `/<bucket>/<key>` path and query. */
function targetUrl(name: string, bucket: Bucket, url: URL): string {
  const { protocol, host, origin } = bucket.endpoint;
  if (bucket.style === "path") return `${origin}${url.pathname}${url.search}`;
  const key = url.pathname.slice(name.length + 1);
  return `${protocol}//${name}.${host}${key}${url.search}`;
}

function corsHeaders(request: Request, origins: string[]): Headers {
  const headers = new Headers({ Vary: "Origin" });
  const origin = request.headers.get("Origin");
  if (origin && origins.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", METHODS.join(", "));
    headers.set("Access-Control-Expose-Headers", "ETag, Content-Length, Content-Range");
    headers.set("Access-Control-Max-Age", "3600");
  }
  return headers;
}

function reply(status: number, cors: Headers, extra: Record<string, string> = {}): Response {
  const headers = new Headers(cors);
  for (const [name, value] of Object.entries(extra)) headers.set(name, value);
  return new Response(null, { status, headers });
}

/** The declared length of an upload, which a URL may sign; null when missing or malformed. */
function contentLength(request: Request): number | null {
  const declared = request.headers.get("Content-Length");
  if (declared === null || !/^\d+$/.test(declared)) return null;
  const length = Number(declared);
  return Number.isSafeInteger(length) ? length : null;
}

/** Headers to pass on: conditional reads, or an upload's type and the headers its URL signs. */
function forwardedHeaders(request: Request, url: URL): Headers {
  const names =
    request.method === "PUT"
      ? [
          "content-type",
          ...(url.searchParams.get("X-Amz-SignedHeaders") ?? "")
            .split(";")
            .filter((name) => name && !SET_BY_UPSTREAM.has(name)),
        ]
      : CONDITIONAL_READ_HEADERS;
  const headers = new Headers();
  for (const name of names) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return headers;
}

/** Adds `Origin` to a response's `Vary` without dropping what the endpoint varies on. */
function varyOnOrigin(headers: Headers): void {
  const vary = (headers.get("Vary") ?? "").split(",").map((name) => name.trim().toLowerCase());
  if (!vary.includes("origin") && !vary.includes("*")) headers.append("Vary", "Origin");
}

/** An error's code (Node's `ECONNREFUSED`, Bun's `ConnectionRefused`), or else its name. */
function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  return "code" in error && typeof error.code === "string" ? error.code : error.name;
}

/** Only the host and the code: the path, query and message can carry the key and signature. */
function logUnreachable(target: string, error: unknown): void {
  console.error(`s3-proxy: 502, ${new URL(target).host} unreachable: ${errorCode(error)}`);
}

export function createProxy(config: Config, upstream: Upstream): Handler {
  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname === "/healthz" && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(request.method === "GET" ? "ok\n" : null);
    }

    const name = objectBucket(url);
    const bucket = name === null ? undefined : config.get(name);
    if (name === null || !bucket) return reply(404, new Headers());
    const cors = corsHeaders(request, bucket.origins);

    if (request.method === "OPTIONS") {
      if (!cors.has("Access-Control-Allow-Origin")) return reply(403, cors);
      // Only signed headers reach the endpoint, so any the browser asks for may be allowed.
      const asked = request.headers.get("Access-Control-Request-Headers");
      return reply(204, cors, asked ? { "Access-Control-Allow-Headers": asked } : {});
    }
    if (!METHODS.includes(request.method)) {
      return reply(405, cors, { Allow: [...METHODS, "OPTIONS"].join(", ") });
    }
    if (!isPresignedObjectQuery(url)) return reply(403, cors);

    const isUpload = request.method === "PUT";
    const length = isUpload ? contentLength(request) : null;
    if (isUpload && length === null) return reply(411, cors);

    const target = targetUrl(name, bucket, url);
    let response: Response;
    try {
      response = await upstream({
        url: target,
        method: request.method,
        headers: forwardedHeaders(request, url),
        body: isUpload ? request.body : null,
        contentLength: length,
      });
    } catch (error) {
      logUnreachable(target, error);
      // Without CORS headers the browser would report the user's own connection as down.
      return reply(502, cors);
    }

    const headers = new Headers(response.headers);
    for (const header of [...headers.keys()]) {
      if (header.startsWith("access-control-")) headers.delete(header);
    }
    for (const [header, value] of cors) {
      if (header !== "vary") headers.set(header, value);
    }
    varyOnOrigin(headers);
    // Every bucket shares this host: never let a stored file render as a page on it.
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
    return new Response(response.body, { status: response.status, headers });
  };
}
