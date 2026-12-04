/** Runs the proxy on Bun: `bun src/platforms/bun.ts`. */
import { parseConfig } from "../core/config.ts";
import { createProxy, type Upstream } from "../core/proxy.ts";

declare const Bun: {
  serve(options: {
    port: number;
    hostname: string;
    idleTimeout: number;
    maxRequestBodySize: number;
    fetch: (request: Request) => Promise<Response>;
  }): { port: number };
};

/**
 * Bun sends a streamed body chunked whatever its `Content-Length`, which S3 refuses, both from
 * `node:http` and from fetch. Only a body whose length Bun knows itself keeps it, so each upload is
 * read into memory first. `decompress: false` keeps compressed bodies as they are.
 */
export const bunUpstream: Upstream = async ({ url, method, headers, body, contentLength }) => {
  const outgoing = new Headers(headers);
  let bytes: Uint8Array | null = null;
  if (contentLength !== null) {
    bytes = body ? new Uint8Array(await new Response(body).arrayBuffer()) : new Uint8Array(0);
    if (bytes.length !== contentLength)
      throw new Error("upload length differs from Content-Length");
    outgoing.set("content-length", String(contentLength));
  }
  const init: RequestInit & { decompress: boolean } = {
    method,
    headers: outgoing,
    body: bytes,
    redirect: "manual",
    decompress: false,
  };
  return fetch(url, init);
};

const handler = createProxy(parseConfig(process.env), bunUpstream);
const server = Bun.serve({
  port: Number(process.env.PORT ?? 8080),
  hostname: process.env.HOST ?? "0.0.0.0",
  // Large uploads on slow links; put limits in front of the proxy.
  idleTimeout: 0,
  maxRequestBodySize: Number.MAX_SAFE_INTEGER,
  fetch: handler,
});
console.log(`s3-proxy listening on port ${server.port}`);
