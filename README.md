# s3-proxy

Serve pre-signed S3 URLs from your own domain.

Some networks (offices, schools, whole countries) block storage hosts such as `*.r2.cloudflarestorage.com` or `*.amazonaws.com`, so browser uploads and downloads through pre-signed URLs fail there. s3-proxy is a small proxy on a host name you own, say `files.example.com`, that passes those requests on to the storage endpoint unchanged. Your app keeps signing URLs exactly as it does today and only swaps the host name it hands to the browser.

It works with any S3-compatible storage that signs with SigV4: AWS S3, Cloudflare R2, Backblaze B2, Wasabi, DigitalOcean Spaces, MinIO and others.

- **Holds no secret.** The storage still checks every signature, expiry and signed header. The proxy cannot grant access to anything.
- **Serves several apps.** Each bucket has its own endpoint and its own list of allowed browser origins.
- **Safe on a shared host.** Stored files can never render as pages, and nothing is logged.
- **Runs where you do.** Cloudflare Workers, Docker, Node, Bun and Deno, plus experimental Netlify and Vercel adapters.

## How it works

```
browser ── https://files.example.com/<bucket>/<key>?X-Amz-… ──▶ s3-proxy
s3-proxy ── https://s3.eu-west-1.amazonaws.com/<bucket>/<key>?X-Amz-… ──▶ S3      (path style)
s3-proxy ── https://<bucket>.s3.eu-west-1.amazonaws.com/<key>?X-Amz-… ──▶ S3      (virtual-hosted style)
```

1. Your server signs a URL for the storage's own host, as usual.
2. It gives the browser that URL rewritten to the proxy: `https://files.example.com/<bucket>/<key>` with the query unchanged.
3. The proxy rebuilds the URL your server signed and forwards the request there. The storage verifies the signature as if the browser had called it directly, and the proxy streams the answer back with CORS headers.

Because the signature covers the storage's host, not the proxy's, anyone who can't get a signed URL from your server can't do anything through the proxy.

## Choose a platform

| Platform                                    | Largest upload        | Notes                                                                           |
| ------------------------------------------- | --------------------- | ------------------------------------------------------------------------------- |
| [Cloudflare Workers](#cloudflare-workers)   | 100 MB (Free and Pro) | Free tier: 100,000 requests a day. Nothing to run yourself.                     |
| [Docker](#docker) (Fly.io, Railway, a VPS…) | No limit              | Published image, multi-arch. Bring your own TLS and rate limit.                 |
| [Node](#node-bun-and-deno)                  | No limit              | Node 24 or later, no dependencies, no build step.                               |
| [Bun](#node-bun-and-deno)                   | Your memory           | Bun holds each upload in memory before sending it. Prefer Node for large files. |
| [Deno](#node-bun-and-deno)                  | No limit              |                                                                                 |
| [Netlify](#netlify-and-vercel-experimental) | About 4.5 MB          | Experimental. Check what the platform logs first.                               |
| [Vercel](#netlify-and-vercel-experimental)  | 4.5 MB                | Experimental. Check what the platform logs first.                               |

Pick a host name for the proxy on a domain the networks you care about can reach. Shared platform domains (`*.workers.dev`, `*.vercel.app`, `*.netlify.app`, `*.fly.dev`) are often blocked by the same filters that block storage hosts.

## Configure

Every platform reads one setting, `BUCKETS`: a JSON object mapping each bucket name to its endpoint and the browser origins allowed to call it.

```json
{
  "app-uploads": {
    "endpoint": "https://s3.eu-west-1.amazonaws.com",
    "style": "virtual",
    "origins": ["https://app.example.com"]
  },
  "media": {
    "endpoint": "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
    "origins": ["https://app.example.com", "http://localhost:3000"]
  }
}
```

| Field      | Value                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint` | The storage's S3 endpoint as an origin: scheme and host, plus a port if it isn't the default. No path, no trailing slash.                                     |
| `style`    | `"path"` (default) if your app signs `<endpoint>/<bucket>/<key>`, or `"virtual"` if it signs `<bucket>.<endpoint host>/<key>`. Use what your signer produces. |
| `origins`  | The exact origins browsers send: scheme, host and port only, lower case, no trailing slash. An empty list allows only non-browser clients.                    |

Common endpoints:

| Storage             | `endpoint`                                                                             |
| ------------------- | -------------------------------------------------------------------------------------- |
| AWS S3              | `https://s3.<region>.amazonaws.com`                                                    |
| Cloudflare R2       | `https://<account-id>.r2.cloudflarestorage.com` (`<account-id>.eu.r2…` for EU buckets) |
| Backblaze B2        | `https://s3.<region>.backblazeb2.com`                                                  |
| Wasabi              | `https://s3.<region>.wasabisys.com`                                                    |
| DigitalOcean Spaces | `https://<region>.digitaloceanspaces.com`                                              |
| MinIO               | Your server's URL, e.g. `https://minio.internal.example.com:9000`                      |

The proxy checks `BUCKETS` when it starts and refuses to run with a mistake in it, naming the bucket and field at fault.

## Deploy

### Cloudflare Workers

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/lynstack/s3-proxy)

The button copies this repository into your GitHub account and deploys it with the example settings. Then, in your copy:

1. In `wrangler.jsonc`, set `BUCKETS`, add your own host name under `routes` (a host name in a zone on the same Cloudflare account, with no DNS record yet: deploying creates it with its certificate), and set `workers_dev` to `false`.
2. Push. Cloudflare redeploys on every push.

Or from a clone: edit `wrangler.jsonc` the same way, then

```sh
pnpm install
pnpm check                 # validates your wrangler.jsonc too
pnpm exec wrangler login   # once per machine
pnpm deploy
```

**Add a rate limit.** Every request counts toward your account's Workers quota, refused ones included, so anyone could exhaust it by flooding the proxy. In the Cloudflare dashboard, open your zone, then **Security → Security rules → Rate limiting rules**, and add a rule matching `http.host eq "files.example.com"` that blocks an IP after, for example, 50 requests in 10 seconds. Requests it blocks never reach the Worker and cost no quota.

If a deploy breaks something, `pnpm exec wrangler rollback` returns to the previous version in seconds.

### Docker

```sh
docker run -d --name s3-proxy -p 8080:8080 \
  -e BUCKETS='{"my-bucket":{"endpoint":"https://s3.us-east-1.amazonaws.com","origins":["https://app.example.com"]}}' \
  ghcr.io/lynstack/s3-proxy:0.1
```

[`compose.yaml`](compose.yaml) does the same with Docker Compose. The image listens on `PORT` (default `8080`), runs as a non-root user, and answers `GET /healthz` for health checks.

The container speaks plain HTTP. Put it behind something that terminates TLS for your host name and rate-limits by IP: Caddy, nginx, Traefik, or your platform's load balancer. Fly.io, Railway and Render all run the image as is: point them at `ghcr.io/lynstack/s3-proxy`, set `BUCKETS`, and attach your domain.

Tags follow semantic versioning: `0.1` follows the patches of `0.1`, `0.1.0` is one exact release, and `latest` is the newest release.

### Node, Bun and Deno

From a clone, with `BUCKETS` in the environment:

```sh
node src/platforms/node.ts                                      # Node 24 or later
bun src/platforms/bun.ts
deno run --allow-net --allow-env src/platforms/deno.ts
```

None of them needs `pnpm install`: the proxy has no runtime dependencies, and all three run its TypeScript directly. They listen on `PORT` (default `8080`) and `HOST` (default `0.0.0.0`), and need TLS and a rate limit in front, like the Docker image.

Bun reads each upload into memory before sending it on, because it can't stream a body with a fixed length, which S3 requires. Use Node or Docker if uploads can be large.

### Netlify and Vercel (experimental)

These adapters pass their tests but haven't been checked against the live platforms yet; reports are welcome.

- Both cap request bodies at about 4.5 MB.
- Both keep request logs that the proxy can't turn off. Check whether they record full URLs, and with them signatures and object keys, before you trust them with your files.

**Netlify:** create a site from your copy of this repository and set `BUCKETS` under **Site configuration → Environment variables**. `netlify.toml` and `netlify/functions/s3-proxy.ts` route every path to the proxy.

**Vercel:** import your copy of this repository as a project and set `BUCKETS` under **Settings → Environment Variables**. `vercel.json` rewrites every path to `api/proxy.ts`.

### Keep your settings private

Your settings (host name, account ID, bucket names) don't need to live in a public fork. A private repository can hold only its own `wrangler.jsonc` and use this one as a dependency:

```jsonc
// package.json
{ "devDependencies": { "s3-proxy": "github:lynstack/s3-proxy#v0.1.0", "wrangler": "^4" } }
```

```jsonc
// wrangler.jsonc
{
  "name": "files",
  "main": "node_modules/s3-proxy/src/platforms/cloudflare.ts",
  "compatibility_date": "2026-11-16",
  "workers_dev": false,
  "routes": [{ "pattern": "files.example.com", "custom_domain": true }],
  "observability": { "enabled": false },
  "vars": { "BUCKETS": { "…": "…" } },
}
```

To upgrade, change the tag and deploy. For Docker, the settings are just the environment you start the container with.

## Use it from an app

Sign URLs for the storage's own host, exactly as you would without the proxy, then rewrite them for the browser. With the AWS SDK v3:

```ts
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const s3 = new S3Client({ region: "eu-west-1", credentials: { accessKeyId, secretAccessKey } });
const signed = await getSignedUrl(s3, new PutObjectCommand({ Bucket: "app-uploads", Key: key }), {
  expiresIn: 300,
});

/** Points a pre-signed URL, path-style or virtual-hosted, at the proxy. */
function toProxyUrl(signed: string, proxy: string, bucket: string): string {
  const url = new URL(signed);
  const path = url.hostname.startsWith(`${bucket}.`) ? `/${bucket}${url.pathname}` : url.pathname;
  return `${proxy}${path}${url.search}`;
}

const url = toProxyUrl(signed, "https://files.example.com", "app-uploads"); // give this to the browser
```

Any SigV4 signer works the same way (aws4fetch, boto3, your own). Set the bucket's `style` to match what your signer produces: the AWS SDK signs virtual-hosted URLs by default, and path-style ones with `forcePathStyle: true`.

Don't point the signer at the proxy. The signature must cover the storage's host, because that is the host the proxy calls.

Then, in the app:

- Allow the proxy in your CSP: `connect-src` for `fetch` uploads and downloads, plus `img-src` or `media-src` if you embed files.
- Keep a way back to the storage's own host, such as a setting that turns the rewrite off. Every app on one deployment fails together if the proxy breaks.

Calls from your server can keep going to the storage directly; only browsers need the proxy.

## What it accepts and answers

**Accepted:**

- `GET`, `HEAD` and `PUT` on `/<bucket>/<key>` for a bucket in `BUCKETS`, with a pre-signed query: `X-Amz-*` in any case, `response-*`, and AWS SDK v3's `x-id`.
- Everything else is refused: bucket operations, unsigned requests and other S3 sub-resources (`?acl`, `?uploadId`, …). Multipart uploads are therefore not supported.

**Headers passed on:**

- On `PUT`: the body with its `Content-Length` kept (a URL may sign it), `Content-Type`, and the headers named in `X-Amz-SignedHeaders`.
- On `GET` and `HEAD`: `Range`, `If-Match`, `If-None-Match`, `If-Modified-Since` and `If-Unmodified-Since`.
- Every other request header, including cookies and `Origin`, is dropped.

**Answered:**

- The storage's response, status and headers unchanged, plus `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`, so no stored file can run as a page on your domain. Redirects are passed back, never followed.
- CORS headers for the bucket's own origins on every response, the storage's errors included, so your app sees the real status instead of a CORS failure. One app's origin is never allowed on another app's bucket, and preflights from other origins get 403.
- The proxy's own answers: 200 on `/healthz`, 404 for a bucket it doesn't serve, 403 for a refused query, 405 for another method, 411 for a `PUT` without a valid `Content-Length`, and 502 when the storage can't be reached.

The proxy logs nothing about requests: their URLs carry signatures and object keys. The one exception is a 502, which writes a line to stderr naming only the endpoint's host and the error's code, such as `s3-proxy: 502, s3.us-east-1.amazonaws.com unreachable: ECONNREFUSED`. Check that your platform and anything in front of the proxy don't log URLs either.

## Limits

- **Keys:** a key with `.` or `..` path segments, or an empty segment, can't pass through; URL normalization changes the path and breaks the signature.
- **Preflights:** each pre-signed URL is unique, so browsers can't reuse a cached preflight. An upload that needs one costs two requests.
- **Bucket names with dots** can't use virtual-hosted style: they fall outside the endpoint's TLS certificate. Sign them path-style.

## Development

| Command           | What it does                                                               |
| ----------------- | -------------------------------------------------------------------------- |
| `pnpm install`    | Installs dependencies                                                      |
| `pnpm check`      | Typecheck, formatting and unit tests: what CI runs on every push           |
| `pnpm test:e2e`   | Real signatures through every runtime against MinIO (needs Docker and Bun) |
| `pnpm test:watch` | Unit tests in watch mode                                                   |
| `pnpm format`     | Fixes formatting                                                           |
| `pnpm start`      | Runs the Node server                                                       |
| `pnpm dev`        | Runs the Worker locally with `wrangler dev`                                |

The core is `src/core/proxy.ts`; each platform's adapter is in `src/platforms`. [`AGENTS.md`](AGENTS.md) has the rules for changing them, and [`SECURITY.md`](SECURITY.md) says how to report a vulnerability.

## License

[MIT](LICENSE)
