import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable, pipeline } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { Handler } from "../core/proxy.ts";

function toRequest(incoming: IncomingMessage): Request {
  // A fixed base keeps a path such as `//other.host/x` from becoming a host name.
  const url = new URL(`http://proxy${incoming.url ?? "/"}`);
  const headers = new Headers();
  const raw = incoming.rawHeaders;
  for (let i = 0; i + 1 < raw.length; i += 2) headers.append(raw[i], raw[i + 1]);
  const method = incoming.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(url, {
    method,
    headers,
    body: hasBody ? (Readable.toWeb(incoming) as ReadableStream<Uint8Array>) : null,
    // Required by Node for a streamed request body.
    duplex: "half",
  });
}

/** Serves a Web-standard handler from `node:http`. */
export function toNodeListener(handler: Handler) {
  return async (incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> => {
    let response: Response;
    try {
      response = await handler(toRequest(incoming));
    } catch {
      response = new Response(null, { status: 400 });
    }
    const headers: [string, string][] = [];
    response.headers.forEach((value, name) => headers.push([name, value]));
    outgoing.writeHead(response.status, headers.flat());
    if (!response.body || incoming.method === "HEAD") {
      outgoing.end();
      return;
    }
    pipeline(Readable.fromWeb(response.body as NodeReadableStream), outgoing, () => {});
  };
}
