import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { cloudflareUpstream } from "./cloudflare.ts";

/** Node lacks Workers' FixedLengthStream; this stand-in records each one and its length. */
class FakeFixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  static created: { length: number; stream: FakeFixedLengthStream }[] = [];
  constructor(length: number) {
    super();
    FakeFixedLengthStream.created.push({ length, stream: this });
  }
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  FakeFixedLengthStream.created = [];
  vi.stubGlobal("FixedLengthStream", FakeFixedLengthStream);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(new Response("ok"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("cloudflareUpstream", () => {
  it("sends an upload through a FixedLengthStream of its length", async () => {
    await cloudflareUpstream({
      url: "https://s3.test/b/k",
      method: "PUT",
      headers: new Headers({ "content-type": "text/plain" }),
      body: new Response("hello").body,
      contentLength: 5,
    });

    const [url, init] = fetchMock.mock.calls[0];
    const [fixed] = FakeFixedLengthStream.created;
    expect(url).toBe("https://s3.test/b/k");
    expect(init?.method).toBe("PUT");
    expect(fixed.length).toBe(5);
    expect(init?.body).toBe(fixed.stream.readable);
    expect(await new Response(init?.body).text()).toBe("hello");
  });

  it("sends an empty upload as a closed stream of length 0", async () => {
    await cloudflareUpstream({
      url: "https://s3.test/b/k",
      method: "PUT",
      headers: new Headers(),
      body: null,
      contentLength: 0,
    });

    const [, init] = fetchMock.mock.calls[0];
    expect(FakeFixedLengthStream.created[0].length).toBe(0);
    expect(await new Response(init?.body).text()).toBe("");
  });

  it("never follows a redirect", async () => {
    for (const contentLength of [null, 0]) {
      await cloudflareUpstream({
        url: "https://s3.test/b/k",
        method: contentLength === null ? "GET" : "PUT",
        headers: new Headers(),
        body: null,
        contentLength,
      });
    }

    expect(fetchMock.mock.calls.map(([, init]) => init?.redirect)).toEqual(["manual", "manual"]);
  });
});

describe("worker", () => {
  it("reads BUCKETS from the Worker's vars", async () => {
    const env = {
      BUCKETS: { photos: { endpoint: "https://s3.test", origins: ["https://app.test"] } },
    };
    const res = await worker.fetch(
      new Request("https://files.test/photos/k?X-Amz-Signature=abc", {
        headers: { Origin: "https://app.test" },
      }),
      env,
    );

    expect(fetchMock.mock.calls[0][0]).toBe("https://s3.test/photos/k?X-Amz-Signature=abc");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://app.test");
  });
});
