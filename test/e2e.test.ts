/**
 * Real signatures through each runtime: a MinIO server stands in for S3, and every runtime the
 * proxy supports runs it as a separate process. Needs Docker, Bun and network access to pull
 * images. Run with `pnpm test:e2e`.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { AwsClient } from "aws4fetch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "..");
const MINIO_PORT = 19000;
const MINIO = `minio-s3-proxy-e2e-${process.pid}`;
const ORIGIN = "https://app.test";
const PATH_BUCKET = "path-bucket";
const VIRTUAL_BUCKET = "virtual-bucket";

const s3 = new AwsClient({
  accessKeyId: "e2e-access-key",
  secretAccessKey: "e2e-secret-key",
  service: "s3",
  region: "us-east-1",
});

interface Runtime {
  name: string;
  /** The endpoint as this runtime reaches MinIO, which is the host the app signs. */
  endpoint: string;
  virtual: boolean;
  start(port: number, buckets: string): ChildProcess;
}

const containers: string[] = [MINIO];
const processes: ChildProcess[] = [];

const runtimes: Runtime[] = [
  {
    name: "node",
    endpoint: `http://localhost:${MINIO_PORT}`,
    virtual: true,
    start: (port, buckets) =>
      spawn("node", ["src/platforms/node.ts"], {
        cwd: ROOT,
        detached: true,
        env: { ...process.env, PORT: String(port), BUCKETS: buckets },
      }),
  },
  {
    name: "bun",
    endpoint: `http://localhost:${MINIO_PORT}`,
    virtual: true,
    start: (port, buckets) =>
      spawn("bun", ["src/platforms/bun.ts"], {
        cwd: ROOT,
        detached: true,
        env: { ...process.env, PORT: String(port), BUCKETS: buckets },
      }),
  },
  {
    name: "deno",
    endpoint: `http://host.docker.internal:${MINIO_PORT}`,
    virtual: false,
    start: (port, buckets) => {
      const name = `deno-s3-proxy-e2e-${process.pid}`;
      containers.push(name);
      return spawn(
        "docker",
        [
          "run",
          "--rm",
          "--name",
          name,
          "--add-host=host.docker.internal:host-gateway",
          "-p",
          `${port}:8080`,
          "-e",
          `BUCKETS=${buckets}`,
          "-v",
          `${ROOT}/src:/app/src:ro`,
          "denoland/deno:latest",
          "run",
          "--allow-net",
          "--allow-env",
          "/app/src/platforms/deno.ts",
        ],
        { detached: true },
      );
    },
  },
  {
    name: "workerd",
    endpoint: `http://localhost:${MINIO_PORT}`,
    virtual: true,
    start: (port, buckets) =>
      spawn(
        "pnpm",
        ["exec", "wrangler", "dev", "--port", String(port), "--var", `BUCKETS:${buckets}`],
        { cwd: ROOT, detached: true, env: { ...process.env, CI: "1" } },
      ),
  },
];

async function waitFor(url: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${url} did not come up`);
}

/** The app's side: point a signed URL, path-style or virtual-hosted, at the proxy. */
function toProxyUrl(signed: string, proxy: string, bucket: string): string {
  const url = new URL(signed);
  const path = url.hostname.startsWith(`${bucket}.`) ? `/${bucket}${url.pathname}` : url.pathname;
  return `${proxy}${path}${url.search}`;
}

function objectUrl(endpoint: string, bucket: string, key: string, virtual: boolean): string {
  const { protocol, host } = new URL(endpoint);
  return virtual ? `${protocol}//${bucket}.${host}/${key}` : `${endpoint}/${bucket}/${key}`;
}

async function presign(url: string, method: string, expires = 300): Promise<string> {
  const signed = await s3.sign(`${url}?X-Amz-Expires=${expires}`, {
    method,
    aws: { signQuery: true },
  });
  return signed.url;
}

beforeAll(async () => {
  execFileSync("docker", [
    "run",
    "-d",
    "--rm",
    "--name",
    MINIO,
    "-p",
    `${MINIO_PORT}:9000`,
    "-e",
    "MINIO_ROOT_USER=e2e-access-key",
    "-e",
    "MINIO_ROOT_PASSWORD=e2e-secret-key",
    "-e",
    `MINIO_DOMAIN=localhost`,
    "cgr.dev/chainguard/minio:latest",
    "server",
    "/data",
  ]);
  await waitFor(`http://localhost:${MINIO_PORT}/minio/health/live`);
  for (const bucket of [PATH_BUCKET, VIRTUAL_BUCKET]) {
    const res = await s3.fetch(`http://localhost:${MINIO_PORT}/${bucket}`, { method: "PUT" });
    expect(res.status).toBe(200);
  }
}, 120_000);

afterAll(() => {
  for (const child of processes) {
    // A negative pid signals the whole group: wrangler's workerd outlives its parent otherwise.
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
  for (const name of containers) {
    try {
      execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    } catch {
      // Already gone.
    }
  }
});

runtimes.forEach((runtime, index) => {
  describe(runtime.name, () => {
    const port = 18080 + index;
    const proxy = `http://localhost:${port}`;
    const styles = runtime.virtual ? (["path", "virtual"] as const) : (["path"] as const);

    beforeAll(async () => {
      const buckets = JSON.stringify({
        [PATH_BUCKET]: { endpoint: runtime.endpoint, origins: [ORIGIN] },
        [VIRTUAL_BUCKET]: { endpoint: runtime.endpoint, style: "virtual", origins: [ORIGIN] },
      });
      // A server left over from an earlier run would answer in place of this one.
      await expect(fetch(`${proxy}/healthz`)).rejects.toThrow();
      processes.push(runtime.start(port, buckets));
      await waitFor(`${proxy}/healthz`, 120_000);
    }, 180_000);

    for (const style of styles) {
      const bucket = style === "path" ? PATH_BUCKET : VIRTUAL_BUCKET;
      const signedUrl = (key: string, method: string) =>
        presign(objectUrl(runtime.endpoint, bucket, key, style === "virtual"), method);

      it(`uploads and downloads through a ${style}-style signature`, async () => {
        const key = `${runtime.name}/${style}/file with space.bin`;
        const body = randomBytes(3 * 1024 * 1024 + 7);

        const put = await fetch(toProxyUrl(await signedUrl(key, "PUT"), proxy, bucket), {
          method: "PUT",
          headers: { Origin: ORIGIN },
          body,
        });
        expect(put.status).toBe(200);
        expect(put.headers.get("access-control-allow-origin")).toBe(ORIGIN);

        const get = await fetch(toProxyUrl(await signedUrl(key, "GET"), proxy, bucket), {
          headers: { Origin: ORIGIN },
        });
        expect(get.status).toBe(200);
        expect(get.headers.get("content-security-policy")).toMatch(/^sandbox/);
        expect(Buffer.from(await get.arrayBuffer()).equals(body)).toBe(true);

        const range = await fetch(toProxyUrl(await signedUrl(key, "GET"), proxy, bucket), {
          headers: { Range: "bytes=0-9" },
        });
        expect(range.status).toBe(206);
        expect(Buffer.from(await range.arrayBuffer()).equals(body.subarray(0, 10))).toBe(true);
      }, 60_000);

      it(`uploads an empty file through a ${style}-style signature`, async () => {
        const key = `${runtime.name}/${style}/empty`;
        const put = await fetch(toProxyUrl(await signedUrl(key, "PUT"), proxy, bucket), {
          method: "PUT",
          body: "",
        });
        expect(put.status).toBe(200);
      });

      it(`passes on the endpoint's refusal of a tampered ${style}-style signature`, async () => {
        const signed = new URL(await signedUrl(`${runtime.name}/${style}/x`, "GET"));
        signed.searchParams.set("X-Amz-Signature", "0".repeat(64));
        const res = await fetch(toProxyUrl(signed.href, proxy, bucket), {
          headers: { Origin: ORIGIN },
        });

        expect(res.status).toBe(403);
        expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
      });
    }
  });
});
