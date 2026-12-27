# Production delivery and operations

Splatfield is a **local-first static application**, not a multi-tenant cloud GPU service. Deploy the static delivery layer independently of the renderer. It does not need credentials or receive scene uploads; it cannot store per-user project records or bill customers.

## Deployment

For local development run `npm start`. It binds to `127.0.0.1:4174`. Set `HOST` to the literal address `127.0.0.1`, `::1`, `0.0.0.0` or `::` only; `PORT` accepts 0–65535 (0 selects a temporary port for tests).

Build the Docker image from the repository. It copies only the static application and server, runs as Node's non-root user on port 4174 and includes a liveness check.

```sh
docker build -t splatfield .
docker run -d --name splatfield --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -p 127.0.0.1:4174:4174 splatfield
curl -fsS http://127.0.0.1:4174/healthz
```

The local host port is intentionally loopback-only; a reverse proxy on the host can safely forward HTTPS traffic to it. If proxying from a separate container instead, use a private container network and do not publish the application port. Configure TLS, certificate renewal, rate limits, request logging/retention and resource limits in the gateway; do not expose a raw public HTTP port. Example mapping, not a complete proxy configuration:

```text
HTTPS :443 -> reverse proxy -> http://127.0.0.1:4174
                       |
                       +-- health probe GET /healthz
```

Serve browser traffic over HTTPS (or the secure browser loopback context) for Web Crypto scene fingerprints. Direct network HTTP access may function, but fingerprints can be unavailable. No HSTS header is set by the HTTP server; the HTTPS terminator should set it according to the site's TLS policy. The host sends no raw user agent/GPU identity telemetry.

## Server contract

- `GET/HEAD` serve an exact allowlist of static routes and `/healthz`; all other methods return 405, and request bodies are rejected. There is no upload API, directory listing, filesystem lookup from a URL or outbound network integration.
- Assets are read and compressed at startup, so missing files fail startup rather than reporting healthy partial deployments. Replace the image/process to deploy changes.
- Text assets may serve gzip when acceptable; ETags identify the selected representation. Stable filenames use revalidation rather than long-lived immutable caching. PNG is served unchanged. Health and error responses are not cached.
- The Content Security Policy permits same-origin scripts and the dedicated local selection worker; it prohibits outbound fetches, remote scripts/workers, inline scripts/styles, frames, objects and form submissions. HTTP also sets no-sniff, no-referrer, same-origin resource, restricted browser permissions and frame-denial headers; keep this policy when hosting `web/` elsewhere.
- Header size, request timeouts and socket inactivity are bounded; a gateway should enforce traffic/rate limits and aggregate connection limits. Graceful shutdown stops accepting traffic and allows up to five seconds for established requests. There is no persistent data to flush.
- `/healthz` means the static app is loaded and serving requests, **not** that a user's GPU works or that the renderer meets a latency target.

## Release / review gate

1. `npm run check` verifies the engine, schema/comparator, CLI, numerical tests and actual static HTTP behavior.
2. The CI shader smoke uses Mesa software rendering to compile/rasterize the exact Gaussian shaders. It is not a physical GPU benchmark.
3. The CI container smoke builds the image, starts it with a read-only filesystem and no Linux capabilities, checks HTTP health/assets/security policy and non-root execution, then tests graceful shutdown.
4. The Chrome smoke forces actual WebGL context loss during a capture and verifies CPU-only native/PLY export, preserved prior capture slot and restored editor state. It also exercises actual local file imports, WebGL2 rendering, GPU click picking, reversible edits, binary PLY export, source-lineaged Edit Quality captures and actual CLI report parity, bounded checksummed native project save/open with dirty replacement and preserved lineage, browser measurement capture, report export and cancellation under software SwiftShader. It checks data and UI behavior, not device throughput. Run with Node 22+ and a local Chrome executable.
5. Before a public release, test the browser build on real target devices (including real device GPU recovery, import/capture/cancellation, image comparison and keyboard/touch use); retain actual independent captures and check the CLI budgets. Browser performance is hardware- and browser-dependent. CI success does not validate device throughput.
6. Keep a tested previous image or commit for rollback. Pin/review the base image digest, update Node and scan the exact image in the release pipeline. The checked-in Dockerfile uses a Node 22 slim base tag, not a release-time digest.

## What's intentionally not implemented

There is no account system, encrypted remote project storage, synchronized presets, team workspaces, billing, cloud render queue, or third-party renderer integration. Those require explicit tenancy, authorization, data retention/deletion, resource quotas, and monitoring decisions. A sensible next phase is an **opt-in** report workspace (share only user-selected benchmark JSON with authenticated project ownership), while keeping asset processing on the user's device. Do not describe this host as a completed multi-tenant SaaS or an actual deployed service.
