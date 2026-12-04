import { parseConfig } from "../core/config.ts";
import { createProxy, type Handler, type Upstream } from "../core/proxy.ts";

/** Workers' stream that makes `fetch` send its body with a `Content-Length` instead of chunked. */
declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(length: number);
}

interface Env {
  BUCKETS?: unknown;
}

export const cloudflareUpstream: Upstream = ({ url, method, headers, body, contentLength }) => {
  // Workers' fetch leaves compressed bodies as they are; `manual` stops redirects.
  const init = { method, headers, redirect: "manual" } as const;
  if (contentLength === null) return fetch(url, init);
  const { readable, writable } = new FixedLengthStream(contentLength);
  // A failed pipe also errors `readable`, so the upstream fetch reports it.
  void (body ? body.pipeTo(writable) : writable.close()).catch(() => {});
  return fetch(url, { ...init, body: readable });
};

const handlers = new WeakMap<Env, Handler>();

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    let handler = handlers.get(env);
    if (!handler) {
      handler = createProxy(parseConfig(env), cloudflareUpstream);
      handlers.set(env, handler);
    }
    return handler(request);
  },
};
