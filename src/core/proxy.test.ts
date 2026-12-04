import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "./config.ts";
import { createProxy, type Upstream, type UpstreamRequest } from "./proxy.ts";

const config = parseConfig({
  BUCKETS: {
    photos: {
      endpoint: "https://account.r2.test",
      origins: ["https://app.test", "http://localhost:3000"],
    },
    other: { endpoint: "https://account.r2.test", origins: ["https://other.test"] },
    hosted: {
      endpoint: "https://s3.eu-west-1.amazonaws.test",
      style: "virtual",
      origins: ["https://app.test"],
    },
  },
});

const KEY = "clip/file.bin";
const SIGNED = "?X-Amz-Signature=abc&X-Amz-Expires=900&X-Amz-SignedHeaders=host";
const OBJECT_URL = `https://files.test/photos/${KEY}${SIGNED}`;
const UPSTREAM_URL = `https://account.r2.test/photos/${KEY}${SIGNED}`;
const ORIGIN = { Origin: "https://app.test" };

const upstream = vi.fn<Upstream>();
const proxy = createProxy(config, upstream);

beforeEach(() => {
  upstream.mockReset();
  upstream.mockImplementation(async () => {
    return new Response("bytes", {
      status: 200,
      headers: { "Content-Disposition": "attachment", "Access-Control-Allow-Origin": "*" },
    });
  });
});

function call(url: string, init?: RequestInit) {
  return proxy(new Request(url, init));
}

function forwarded(): UpstreamRequest {
  const [request] = upstream.mock.calls[0];
  return request;
}

describe("reads", () => {
  it("forwards a signed download to the endpoint with its query intact", async () => {
    const res = await call(OBJECT_URL, { headers: ORIGIN });

    expect(forwarded().url).toBe(UPSTREAM_URL);
    expect(forwarded().method).toBe("GET");
    expect(forwarded().body).toBeNull();
    expect(forwarded().contentLength).toBeNull();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("bytes");
    expect(res.headers.get("Content-Disposition")).toBe("attachment");
  });

  it("forwards a virtual-hosted bucket to its own host name, without the bucket in the path", async () => {
    await call(`https://files.test/hosted/${KEY}${SIGNED}`, { headers: ORIGIN });

    expect(forwarded().url).toBe(`https://hosted.s3.eu-west-1.amazonaws.test/${KEY}${SIGNED}`);
  });

  it("keeps the endpoint's scheme and port", async () => {
    const local = createProxy(
      parseConfig({ BUCKETS: { box: { endpoint: "http://127.0.0.1:9000", origins: [] } } }),
      upstream,
    );
    await local(new Request(`https://files.test/box/${KEY}${SIGNED}`));

    expect(forwarded().url).toBe(`http://127.0.0.1:9000/box/${KEY}${SIGNED}`);
  });

  it("passes on conditional and range headers, and nothing else", async () => {
    await call(OBJECT_URL, {
      headers: { ...ORIGIN, Range: "bytes=0-9", "If-None-Match": '"e"', Cookie: "a=b" },
    });

    const { headers } = forwarded();
    expect(headers.get("Range")).toBe("bytes=0-9");
    expect(headers.get("If-None-Match")).toBe('"e"');
    expect(headers.has("Cookie")).toBe(false);
    expect(headers.has("Origin")).toBe(false);
  });

  it("accepts the extra parameters AWS SDK v3 signs into its URLs", async () => {
    const sdk =
      "&x-id=PutObject&x-amz-checksum-crc32=AAAAAA%3D%3D&x-amz-sdk-checksum-algorithm=CRC32";
    const res = await call(`${OBJECT_URL}${sdk}`, { headers: ORIGIN });

    expect(res.status).toBe(200);
    expect(forwarded().url).toBe(`${UPSTREAM_URL}${sdk}`);
  });

  it("forwards HEAD", async () => {
    await call(OBJECT_URL, { method: "HEAD", headers: ORIGIN });
    expect(forwarded().method).toBe("HEAD");
  });
});

describe("uploads", () => {
  const signedPut = (signedHeaders: string) =>
    `https://files.test/photos/${KEY}?X-Amz-Signature=abc&X-Amz-SignedHeaders=${signedHeaders}`;

  it("forwards the body with its declared length", async () => {
    await call(signedPut("content-length%3Bhost"), {
      method: "PUT",
      headers: { ...ORIGIN, "Content-Type": "application/json", "Content-Length": "5" },
      body: "hello",
    });

    const { method, headers, body, contentLength } = forwarded();
    expect(method).toBe("PUT");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.has("Content-Length")).toBe(false);
    expect(contentLength).toBe(5);
    expect(await new Response(body).text()).toBe("hello");
  });

  it("forwards an empty upload", async () => {
    await call(signedPut("host"), { method: "PUT", headers: { "Content-Length": "0" } });

    expect(forwarded().contentLength).toBe(0);
  });

  it("passes on the headers the URL signs and drops the rest", async () => {
    await call(signedPut("host%3Bx-amz-meta-owner"), {
      method: "PUT",
      headers: { ...ORIGIN, "Content-Length": "5", "X-Amz-Meta-Owner": "me", "X-Extra": "no" },
      body: "hello",
    });

    const { headers } = forwarded();
    expect(headers.get("X-Amz-Meta-Owner")).toBe("me");
    expect(headers.has("X-Extra")).toBe(false);
    expect(headers.has("Host")).toBe(false);
  });

  it.each([[null], ["abc"], ["-1"], ["1e3"], ["99999999999999999999"]])(
    "refuses an upload whose length is %j",
    async (length) => {
      const req = new Request(signedPut("host"), { method: "PUT", body: "hello" });
      if (length === null) req.headers.delete("Content-Length");
      else req.headers.set("Content-Length", length);
      const res = await proxy(req);

      expect(res.status).toBe(411);
      expect(upstream).not.toHaveBeenCalled();
    },
  );
});

describe("CORS", () => {
  it("answers a preflight from an origin the bucket allows", async () => {
    const res = await call(OBJECT_URL, {
      method: "OPTIONS",
      headers: { ...ORIGIN, "Access-Control-Request-Headers": "content-type,x-extension" },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://app.test");
    expect(res.headers.get("Access-Control-Allow-Methods")).toBe("GET, HEAD, PUT");
    expect(res.headers.get("Access-Control-Allow-Headers")).toBe("content-type,x-extension");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("refuses a preflight from an origin of another bucket", async () => {
    const res = await call(OBJECT_URL, {
      method: "OPTIONS",
      headers: { Origin: "https://other.test" },
    });

    expect(res.status).toBe(403);
    expect(res.headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  it("lets the caller read the endpoint's refusals instead of a CORS error", async () => {
    upstream.mockResolvedValue(new Response("<Error/>", { status: 403 }));
    const res = await call(OBJECT_URL, { headers: ORIGIN });

    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://app.test");
  });

  it("answers 502 with CORS when the endpoint can't be reached", async () => {
    upstream.mockRejectedValue(new TypeError("network"));
    const res = await call(OBJECT_URL, { headers: ORIGIN });

    expect(res.status).toBe(502);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://app.test");
  });

  it("keeps the endpoint's Vary and adds Origin to it", async () => {
    upstream.mockResolvedValue(new Response("bytes", { headers: { Vary: "Accept-Encoding" } }));
    const res = await call(OBJECT_URL, { headers: ORIGIN });

    expect(res.headers.get("Vary")).toBe("Accept-Encoding, Origin");
  });

  it("doesn't repeat Origin when the endpoint already varies on it", async () => {
    upstream.mockResolvedValue(new Response("bytes", { headers: { Vary: "origin" } }));
    const res = await call(OBJECT_URL, { headers: ORIGIN });

    expect(res.headers.get("Vary")).toBe("origin");
  });

  it("replaces the endpoint's CORS headers with its own", async () => {
    const res = await call(OBJECT_URL, { headers: { Origin: "https://evil.test" } });

    expect(res.headers.has("Access-Control-Allow-Origin")).toBe(false);
  });
});

describe("what it refuses", () => {
  it.each([
    ["a bucket it doesn't serve", `https://files.test/secret/${KEY}${SIGNED}`],
    ["a bucket-level request", `https://files.test/photos${SIGNED}`],
    ["a bucket listing", `https://files.test/photos/${SIGNED}`],
    ["a key with an empty segment", `https://files.test/photos/a//b${SIGNED}`],
  ])("%s, with 404", async (_, url) => {
    const res = await call(url, { headers: ORIGIN });

    expect(res.status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it.each([
    ["an unsigned request", `https://files.test/photos/${KEY}`],
    ["an S3 sub-resource", `https://files.test/photos/${KEY}${SIGNED}&uploadId=1`],
    ["an ACL request", `https://files.test/photos/${KEY}${SIGNED}&acl`],
  ])("%s, with 403", async (_, url) => {
    const res = await call(url, { headers: ORIGIN });

    expect(res.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("refuses methods other than GET, HEAD and PUT", async () => {
    const res = await call(OBJECT_URL, { method: "DELETE", headers: ORIGIN });

    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("GET, HEAD, PUT, OPTIONS");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("never lets a stored file render as a page", async () => {
    const res = await call(OBJECT_URL, { headers: ORIGIN });

    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toMatch(/^sandbox/);
  });
});

describe("health check", () => {
  it("answers /healthz without calling the endpoint", async () => {
    const res = await call("https://files.test/healthz");

    expect(res.status).toBe(200);
    expect(upstream).not.toHaveBeenCalled();
  });
});

describe("502 log", () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

  afterEach(() => consoleError.mockClear());

  /** An error as Node's `node:http` raises it, with its code and a message naming the URL. */
  function nodeError(code: string): Error {
    return Object.assign(new Error(`connect ${code} ${UPSTREAM_URL}`), { code });
  }

  it("names the endpoint's host and the error code", async () => {
    upstream.mockRejectedValue(nodeError("ECONNREFUSED"));
    await call(OBJECT_URL);

    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls[0].join(" ")).toBe(
      "s3-proxy: 502, account.r2.test unreachable: ECONNREFUSED",
    );
  });

  it("names the virtual-hosted host the request went to", async () => {
    upstream.mockRejectedValue(nodeError("ENOTFOUND"));
    await call(`https://files.test/hosted/${KEY}${SIGNED}`);

    expect(consoleError.mock.calls[0].join(" ")).toBe(
      "s3-proxy: 502, hosted.s3.eu-west-1.amazonaws.test unreachable: ENOTFOUND",
    );
  });

  it("falls back to the error's name when it has no code", async () => {
    upstream.mockRejectedValue(new TypeError("Network connection lost."));
    await call(OBJECT_URL);

    expect(consoleError.mock.calls[0].join(" ")).toBe(
      "s3-proxy: 502, account.r2.test unreachable: TypeError",
    );
  });

  it("never logs the path, the query or the error's message", async () => {
    upstream.mockRejectedValue(nodeError("ECONNRESET"));
    await call(OBJECT_URL);

    const line = consoleError.mock.calls[0].join(" ");
    expect(line).not.toContain(KEY);
    expect(line).not.toContain("photos");
    expect(line).not.toContain("X-Amz");
    expect(line).not.toContain("connect");
  });

  it("logs nothing for a request that succeeds or that the endpoint refuses", async () => {
    await call(OBJECT_URL);
    upstream.mockResolvedValue(new Response(null, { status: 403 }));
    await call(OBJECT_URL);

    expect(consoleError).not.toHaveBeenCalled();
  });
});
