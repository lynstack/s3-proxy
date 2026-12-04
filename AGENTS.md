# s3-proxy — Agent Instructions

## Overview

A proxy that forwards pre-signed S3 requests from a custom domain to the storage's own endpoint,
for networks that block it. It runs on Cloudflare Workers, Node, Bun, Deno, Netlify and Vercel,
and several apps can share one deployment, one bucket each. The README says what it accepts and
answers, how to deploy it and how an app uses it; this file says how to work on it. Read both
before a change.

The code is generic. Everything about one deployment lives in its `BUCKETS` setting and its
platform's config, never in this repository: `wrangler.jsonc` and `compose.yaml` hold examples.

## Commands

- Node 24 (`.nvmrc`), pnpm (version pinned in `packageManager`). `pnpm install` after cloning.
- `pnpm check` runs typecheck, formatting and unit tests: what CI runs. Run it before every commit.
- `pnpm test:e2e` signs real URLs and sends them through every runtime to MinIO. It needs Docker
  and Bun. Run it after any change to an adapter or to what the core forwards.
- Releases: push a tag `vX.Y.Z` on `main`. CI publishes the Docker image to GHCR and a GitHub
  release with generated notes.

## Structure

| Path                 | Content                                                                             |
| -------------------- | ----------------------------------------------------------------------------------- |
| `src/core/config.ts` | `parseConfig`: reads and validates `BUCKETS`                                        |
| `src/core/proxy.ts`  | The proxy: request checks, target URL, CORS, response headers. Web APIs only        |
| `src/node/`          | The `node:http` upstream and server listener, shared by Node-based runtimes         |
| `src/platforms/`     | One entry per platform: its upstream, its config source, its server                 |
| `api/`, `netlify/`   | The files Vercel and Netlify require at fixed paths; they re-export `src/platforms` |
| `test/e2e.test.ts`   | Real signatures through every runtime against MinIO                                 |

Each platform supplies an `Upstream`: it sends the request to the endpoint, keeps an upload's
`Content-Length` (S3 refuses chunked uploads), never follows a redirect and never decodes a
compressed body. Runtimes differ on all three; the e2e test is what proves an upstream right.

## Rules

These hold everywhere. A change that needs to break one is a design change: ask the maintainer
first.

- **The proxy holds no secret and decides nothing about access.** The storage checks every
  signature. Never add credentials, a storage binding or authorization logic.
- **Only pre-signed object reads and writes reach the storage**: `GET`, `HEAD`, `PUT` on
  `/<bucket>/<key>` of a configured bucket, with only `X-Amz-*` (any case), `response-*` and
  `x-id` query parameters. Bucket operations and other S3 sub-resources stay refused.
- **The request reaches exactly the URL the app signed**: the bucket's endpoint, the path (minus
  the bucket for virtual-hosted style) and the query, byte for byte.
- **Only the headers a request needs are passed on**: on `PUT`, `Content-Type` and the headers the
  URL signs, with the body's length kept; on reads, `Range` and the conditional headers. Never
  forward cookies, `Origin` or headers the URL does not sign.
- **Every response to an allowed origin carries CORS**, errors included, so apps see the storage's
  real status. Origins are per bucket: one app's origin never reaches another app's bucket.
- **Nothing is logged about a request** but one line on a 502: the endpoint's host and the error's
  code. URLs carry signatures and object keys, and error messages can quote them; never log a path,
  query, header, body or message. Keep Workers observability off.
- **Stored files never render as pages** on the shared host: `nosniff` and a `sandbox` CSP on
  every forwarded response.
- **The core stays platform-free.** `src/core` uses Web-standard APIs only; anything that
  differs between runtimes goes in an adapter.
- **No runtime dependencies.** Node, Bun and Deno run the source directly, and the Docker image
  copies only `src`.

## Adding a platform

1. Add `src/platforms/<name>.ts` with its upstream (reuse `nodeUpstream` if the runtime's
   `node:http` keeps `Content-Length` on a streamed body) and its entry.
2. Add the runtime to `test/e2e.test.ts` and make it pass, including the 3 MB upload.
3. Document it in the README's platform table and deploy section, with its limits.

## Language and style

- Code, comments, commit messages and docs are in American English.
- Comment only when the code can't say it: one line on _why_ (a constraint, a security reason, a
  platform quirk), never what the code does, and no history ("used to", "now").
- TypeScript `strict`, erasable syntax only (Node strips the types). Imports use `.ts`
  extensions. No `any`, no `@ts-ignore`, no non-null `!` without a guard beside it.
- Keep facts in one place: when the README, this file, a comment and the code state the same
  thing, change them together.

## Testing

- Every rule above has a test that fails when the rule breaks. When adding a check, make sure a
  test fails without it (try removing the check).
- A bug fix starts with a test that reproduces the bug.
- Tests stub globals with `vi.stubGlobal` and restore them in `afterEach`.

## Git and dependencies

- One logical change per commit, straight to `main` or through a pull request. Messages follow
  [Conventional Commits](https://www.conventionalcommits.org): `type: subject`, with `feat`,
  `fix`, `docs`, `test`, `refactor`, `ci` or `chore`, and `!` after the type for a change that
  breaks deployments or apps (a `BUCKETS` format change, a refused request that used to pass).
  The subject is a short imperative in lower case with no trailing period.
- Add a dev dependency only when it clearly earns its cost, at its latest stable version that
  passes pnpm's `minimumReleaseAge`.
- Use only current, non-deprecated platform APIs; check each platform's docs first.

## Boundaries

- ✅ **Always:** `pnpm check` before every commit; `pnpm test:e2e` after an adapter change.
- ⚠️ **Ask first:** any change to what the proxy forwards or accepts, a new platform, a
  `BUCKETS` format change, a new dependency, and anything that publishes (tags, releases).
- 🚫 **Never:** log a request URL, header, body or error message, turn observability on, hold a secret, forward a header
  the URL does not sign (besides `Content-Type` and the read headers above), add a runtime
  dependency, or weaken a test to get past a failure.
