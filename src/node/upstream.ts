import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable, pipeline } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { Upstream } from "../core/proxy.ts";

/** Headers about one connection, never about the object. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
]);
const NO_BODY_STATUSES = new Set([204, 205, 304]);

function toResponse(method: string, incoming: IncomingMessage): Response {
  const headers = new Headers();
  const raw = incoming.rawHeaders;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    if (!HOP_BY_HOP.has(raw[i].toLowerCase())) headers.append(raw[i], raw[i + 1]);
  }
  const status = incoming.statusCode ?? 0;
  if (method === "HEAD" || NO_BODY_STATUSES.has(status)) {
    incoming.resume();
    return new Response(null, { status, headers });
  }
  return new Response(Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, headers });
}

/**
 * The upstream for runtimes with `node:http`. Unlike their `fetch`, it sends a streamed body
 * with its `Content-Length` rather than chunked, which S3 refuses on PUT, and leaves compressed
 * bodies as they are.
 */
export const nodeUpstream: Upstream = ({ url, method, headers, body, contentLength }) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const outgoing: Record<string, string> = Object.fromEntries(headers);
    if (contentLength !== null) outgoing["content-length"] = String(contentLength);

    const request = send(target, { method, headers: outgoing }, (incoming) => {
      try {
        resolve(toResponse(method, incoming));
      } catch (error) {
        incoming.destroy();
        reject(error);
      }
    });
    request.on("error", reject);
    if (body) {
      // A failed upload errors `request`, which rejects above.
      pipeline(Readable.fromWeb(body as NodeReadableStream), request, () => {});
    } else {
      request.end();
    }
  });
