import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { Handler } from "../core/proxy.ts";
import { toNodeListener } from "./listener.ts";

let server: Server | undefined;

afterEach(
  () => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())),
);

async function serve(handler: Handler): Promise<number> {
  server = createServer(toNodeListener(handler));
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/** A raw request, so the path reaches the server exactly as written. */
function send(
  port: number,
  method: string,
  path: string,
  body?: string,
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ port, method, path, host: "127.0.0.1" }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString(),
        }),
      );
    });
    req.on("error", reject);
    req.end(body);
  });
}

describe("toNodeListener", () => {
  it("hands the handler the method, path, query, headers and streamed body", async () => {
    let seen: { method: string; url: string; length: string | null; body: string } | undefined;
    const port = await serve(async (req) => {
      seen = {
        method: req.method,
        url: req.url,
        length: req.headers.get("content-length"),
        body: await req.text(),
      };
      return new Response("done", { status: 201, headers: { ETag: '"e"' } });
    });
    const res = await send(port, "PUT", "/bucket/a%20b?X-Amz-Signature=abc", "hello");

    expect(seen).toEqual({
      method: "PUT",
      url: "http://proxy/bucket/a%20b?X-Amz-Signature=abc",
      length: "5",
      body: "hello",
    });
    expect(res.status).toBe(201);
    expect(res.headers.etag).toBe('"e"');
    expect(res.body).toBe("done");
  });

  it("never reads a path starting with // as a host name", async () => {
    let url = "";
    const port = await serve(async (req) => {
      url = req.url;
      return new Response(null, { status: 404 });
    });
    await send(port, "GET", "//evil.test/bucket/key");

    expect(new URL(url).host).toBe("proxy");
    expect(new URL(url).pathname).toBe("//evil.test/bucket/key");
  });

  it("answers 400 when the handler throws", async () => {
    const port = await serve(async () => {
      throw new Error("bad");
    });

    expect((await send(port, "GET", "/x")).status).toBe(400);
  });
});
