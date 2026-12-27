<div align="center">

# Splatfield

**A local Gaussian splat editor and reproducible rendering lab.**

[![Splatfield CI](https://github.com/revankarsushant46-cyber/splatfield/actions/workflows/ci.yml/badge.svg)](https://github.com/revankarsushant46-cyber/splatfield/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-654f76)](LICENSE)
[![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-657485)](package.json)

Inspect the scene. Edit locally. Compare the tradeoff.

[Quick start](#start) · [Editing](#editor-workstation) · [Edit Quality](#edit-quality-gate) · [Regression workflows](#regression-lab-capture-protocol-v1) · [Repeat-run suites](#repeat-run-regression-suites) · [Self-hosting](#self-hosting) · [Tests](#tests)

</div>

![Procedural atrium static reference](web/atrium-reference.png)

<sub>Original procedural atrium, CPU-projected reference used when WebGL2 is unavailable. This is not a live GPU screenshot or benchmark result.</sub>

Splatfield is an offline **experimental Gaussian rendering and performance regression laboratory**. Orbit an original procedural scene, import supported local PLY assets, select and edit the visible geometry, export an edited PLY, and compare independently collected renderer captures using reproducible CI gates.

| Studio | Evidence | Deployment |
| --- | --- | --- |
| WebGL2 anisotropic splats, orbit / pan / zoom, PLY imports | Fixed-camera baseline/candidate capture, 3–9 run suites, budget gates, JSON/HTML export | Zero-runtime-dependency static host, explicit binding, health endpoint, non-root container |
| Stable-ID GPU picking, box selection, affine Gaussian editing and bounded undo/redo | Frame intervals, CPU submission, optional complete GPU timing, coarse image differences | All rendering and comparison stay in the browser or local CLI; no account or upload API |

### How it fits together

```mermaid
flowchart LR
  A["Local PLY or procedural scene"] --> B["Normalize and pack"]
  B --> X["Local edit document + undo history"]
  X --> C["WebGL2 instanced Gaussian renderer"]
  X --> Y["Edited PLY export"]
  C --> D["Fixed orbit capture"]
  D --> E["Capture JSON / repeat suite"]
  E --> F["Browser or CLI gate"]
  F --> G["Pass / fail + JSON / HTML report"]
  H["Static HTTP host"] -. "serves application only" .-> C
```

The host serves immutable-in-process application assets. It does not receive the PLY, camera samples or comparison results. All measurements and files are local. The renderer is experimental, not a complete training or streaming engine; hosted packaging is a production-oriented delivery layer rather than an account-based SaaS.

## What the engine does

WebGL2 renders each Gaussian as an instanced quad. The six unique terms of its symmetric world-space covariance matrix are stored with its center in an RGBA32F texture; an RGBA8 texture stores color/opacity. A vertex shader computes the perspective Jacobian, projects the covariance as **Σ₂D = J R Σ₃D Rᵀ Jᵀ**, determines the ellipse axes and sizes, and expands the quad to three standard deviations. A fragment shader evaluates the Gaussian falloff with alpha blending. The original procedural atrium and ordinary point-cloud imports use isotropic covariance derived from their existing radii.

The CPU sorts submitted centers back-to-front using stable depth buckets on view-direction changes or density changes. v0.5.4 uses relative-origin binary64 depth and reuses five bounded typed arrays per active-count configuration: at 250,000 submitted splats, 3,508,192 bytes retained instead of allocating 2,508,192 bytes on every sort (not a measured speedup). This prevents world-coordinate depth rounding from collapsing small separations after distant edits. Capture renderer version is bumped; recapture paired Edit Quality slots after upgrading. Static textures are not reordered or reuploaded each frame: only a compact stream of uint indices is updated when needed. The shader fetches geometry through that index. This avoids full attribute uploads on camera rotation, **not a demonstrated speed advantage** over the previous point-sprite implementation, which also updated only indices. Quads use four vertices and larger textures, so actual performance and GPU memory demand may be higher than v0.1; this version adds real anisotropic footprints, not claimed GPU speedups.

**Scope:** This is a viewer, not a reconstruction/training pipeline. Trained 3DGS PLY core geometry, normalized quaternions, opacity and zero-degree spherical harmonic colors are supported; higher SH terms are ignored, so view-dependent radiance is not preserved. Global center sorting (rather than per-tile compositing), clipping at the near/far planes and a 768-pixel half-axis cap mean this is an approximate renderer, not a complete production 3DGS rasterizer. No tile renderer, GPU sorting, photogrammetry, streaming, learned radiance or latency guarantee. The synthetic architecture's lighting and materials are procedurally baked.

## Start

Node 20 or newer; no npm dependencies.

```sh
npm start
```

Open http://127.0.0.1:4174. The local server serves an explicit list of application assets and rejects uploads. All data stays local. Browser hardware acceleration and WebGL2 are needed for the interactive viewport; an explicitly labeled static reference made by CPU-projecting the original scene appears if unavailable.

### Self-hosting

The same application can run behind a TLS reverse proxy. No database, authentication tokens, GPU server or npm dependencies are required for this local-first usage model.

```sh
docker build -t splatfield .
docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  -p 127.0.0.1:4174:4174 splatfield
```

Open http://127.0.0.1:4174. The container runs as an unprivileged user and serves `GET /healthz`. Use `HOST=0.0.0.0 PORT=4174 node serve.mjs` only when intentionally binding outside loopback (for example within a container). Public traffic should terminate HTTPS at a reverse proxy. See [production deployment and limits](docs/production.md). Serving the contents of `web/` from your own static host is also supported; replicate the documented security headers.

## Editor workstation

- **Select (S)** uses the actual GPU splat rasterization and current submitted draw order for point picking. **Box (B)** selects submitted splat centers across depth; it is not an occlusion mask. Shift adds, Alt subtracts, Ctrl/⌘ toggles a selection. **Orbit (V)** returns to navigation.
- **Voxel fusion** collapses groups into one weighted-moment Gaussian per occupied cell. Stable highest-alpha representatives retain their ID; remaining rows are retired (deleted in the working document but retained in the native file). The centroid, RGB and full covariance combine original covariance and between-center spread, weighted by opacity bytes (equal weights if all zero); representative alpha remains maximum. Undo restores all exact buffers. This is a geometry approximation, not a radiance or compositing-preserving merge. Use a small voxel and compare visual quality before export.
- **Spatial previews** (radius outliers and voxel thinning) run in a local cancellable Web Worker on transferred copies of visible geometry. The live viewer stays interactive, and selecting/editing/importing/saving/capture setup or leaving the tab cancels or blocks conflicting work. Results apply only to the originating document/revision. Each preview has a 60-second deadline; fusion itself is a separate synchronous undoable edit. No scene bytes are sent to the host.
- **Radius outliers** finds visible centers with fewer than the required other centers inside a chosen Euclidean radius. An exact balanced k-d tree prunes or counts whole subtrees; a bounded search aborts without changing selection if its work budget is exhausted. Coincident centers count as distinct neighbors, hidden/deleted splats do not count. Preview then hide/undo; center spacing is not a visual-importance metric.
- **Voxel thinning** previews an occupancy-based reduction: one visible center per origin-anchored voxel, retaining highest stored opacity then lowest stable ID. Candidates become a selection only; Hide/Undo to inspect the change, or use Edit Quality before final export. This is a deterministic heuristic, not trained simplification or guaranteed visual fidelity.
- **Frame selected (F)** and **Frame all (Shift+F)** refocus edited geometry without altering the document. The viewport fits a conservative Gaussian envelope within its existing camera range and reports oversized spans instead of silently clipping. Portrait pan/move use the renderer’s adaptive vertical field of view.
- **Move (G)** translates the selected centers in the camera-target plane on pointer release. The inspector provides exact numeric translation, positive scale and X→Y→Z extrinsic rotation, centered on the selected geometry by default. Affine shape edits transform the covariance, not just the point positions.
- Recolor and set opacity, hide/show points, or delete a selection; at least one visible point remains. Undo and redo restore document data and selection with bounded sparse history. Local rendering uploads changed scene buffers once per edit, not once per animation frame.
- **Save Project** (Ctrl/⌘+S) and **Open Project** preserve the original core, all working rows including hidden/deleted points, selection and revision in a bounded checksummed `.splatproject` file. The file is local and reopen starts a fresh undo/redo stack; camera settings and benchmark slots are not stored. Save before leaving or replacing a changed document. **Export PLY** remains a separate baked visible asset and does not clear native project dirtiness. Hidden/deleted points are not included. Anisotropic edits export covariance as degree-zero 3DGS scale/quaternion/color/opacity. Higher-order SH, source-world registration and original authoring metadata are **not restored**. Re-import normalizes the scene bounds again; the export is a baked renderable asset, not a full editor session.

**Review cycle:** capture Original in the separate **Edit Quality** workspace before touching the source, edit locally, then capture Edited at the automatically matched camera. Selection highlight is excluded from every benchmark capture. This is an explicit edited-asset quality gate, not an isolated renderer performance claim.

See [editor architecture, native format and fidelity limits](docs/editor.md).

## Studio presentation

The Obsidian Studio workstation uses locally bundled Syne display typography paired with Space Grotesk for dense operational labels (both SIL Open Font License 1.1, see `web/syne-OFL.txt` and `web/space-grotesk-OFL.txt`) and original inline vector instrument symbols. Black optical glass is restricted to selected controls and stationary interface chrome; the Regression lab uses a tinted blurred glass surface while idle, but switches to an opaque unfiltered panel during timed captures; the canvas and recorded comparison buffers retain their neutral background and renderer protocol. No font CDN or external UI assets. Reduced-motion and reduced-transparency preferences are respected.

## Resizable workstation

Drag either vertical divider on desktop, or focus it and use Left/Right (Shift for larger steps), Home/End to resize the associated pane. Side widths are bounded and preserve the central work surface. Very narrow rails adapt their controls; smaller screens stack panes and hide dividers. Only the two layout widths are stored locally, never scene data. Reset layout returns to defaults.

## Graphics recovery

If the browser loses WebGL, Splatfield aborts the current capture and retains the editor's CPU document, selection, history and camera. Save Project and Export PLY remain available without graphics. If the browser restores WebGL, a fresh renderer uploads the same document and editing resumes. If restoration fails, save first before reloading. Pending scene import is cancelled; existing capture slots remain local. This is not a guarantee that browsers will always restore a lost graphics context.

## Controls

- Mouse/touch: drag to orbit; Shift-drag/right-drag to pan; wheel or two-finger pinch to zoom.
- Keyboard: focus the canvas, arrows orbit, Shift-arrows pan, + / - zoom, R reset.
- Density uniformly subsamples original point attributes. Default ~39% desktop and 27% mobile to reduce load; imports up to 1,000 vertices start at full density. Ordinary point clouds/atrium use a modest radius compensation at low densities; imported trained Gaussians retain their intended sizes regardless of density.
- Gaussian footprint scales projected covariance. Raw points shows fixed-size point centers at 95% display alpha, independent of trained opacity or covariance; it is a diagnostic view, not a faithful reconstruction.
- Eco, Balanced and Native select resolution scales, additionally capped at 2.3 MP. Auto orbit is opt-in.
- Page pauses rendering when hidden. Depth sorting recomputes on changed view direction (thresholded) or density, not continuously at rest.

## PLY imports

ASCII 1.0 and binary little-endian 1.0; vertex must be first nonempty element and have scalar numeric x/y/z properties. Limits: 32 MiB, 250,000 vertices and up to 64 scalar vertex properties. Assumes Y-up; the viewer centers vertices and scales the largest vertex-bounds axis to six units. For coincident trained centers, extent is inferred from Gaussian scale. Double-precision source coordinates retain their local spacing during normalization; coordinates are cast to renderer Float32 only after centering/scaling. Source coordinate magnitudes are limited to 1e12. ASCII scalars obey their declared signed/unsigned integer range and decimal float precision (binary32 for float, binary64 for double), consistent with binary PLY, and all scalar vertex attributes must be finite. Non-decimal literals, fractional integer fields, repeated format declarations, and overflowing scalar values are rejected. Face tails are still not rendered.

- Ordinary cloud: optional red/green/blue/alpha (0–255), positive radius; other scalar attributes are discarded, face data not rendered.
- Standard uncompressed 3DGS: float/double `scale_0..2` (natural-log standard deviations), `rot_0..3` (raw w,x,y,z quaternion normalized on import), `opacity` (logit passed through sigmoid), `f_dc_0..2` (DC spherical harmonics mapped to RGB as clamp(0.5 + 0.2820947918 × DC)). Covariance is normalized by the same position scale squared. Higher SH fields (`f_rest_*`) are parsed but not rendered. Malformed or incomplete schemas are rejected; packed or other compressed variants and big-endian files are unsupported. RGB/opacity use 8-bit quantization. Bounded log scales [-30,30] and normalized standard deviation ≤64 guard pathological imports.

Try the included original analytic fixture **`examples/oriented-gaussians.ply`**. Import it in the viewer (six ellipsoids at 100% density), orbit, and toggle Raw points to see the change. It follows the full 62-property degree-3 PLY schema but is synthetic, not trained from photographs. No files ever leave the webpage.

## Measured telemetry

Observed FPS and frame interval use requestAnimationFrame timestamps, not a benchmark or GPU timer. CPU submission measures JavaScript draw work only, which may include sorting; it does not measure completed GPU execution. Submitted splat count is exact for the draw call, not necessarily visible after shader/viewport clipping.

GPU storage estimate counts actual allocated RGBA32F geometry and RGBA8 color texture bytes (including row padding), plus the uploaded active index array; actual driver allocation, JavaScript heap and framebuffer costs are excluded. No API keys, telemetry uploads or remote assets.


## Edit Quality gate

This is a distinct **source-to-edited** workflow, not a relaxation of renderer regression. The browser keeps independent Original/Edited slots; it records optional editor lineage on new captures. An original must be revision zero with the initial rendered-scene fingerprint and point count. Edited must declare the same source, a later positive revision and a changed current fingerprint.

1. Load an asset or procedural scene. Switch to Gaussian mode and **100% density** in the Render inspector, then choose footprint and resolution.
2. Open Regression lab → **Edit Quality**. Capture Original before any edits.
3. Return to the editor, select and edit; do not change footprint, resolution or density. Capture Edited; the original camera is locked.
4. Compare. Export original/edited captures and the image-budget report.

The strict gate also requires actual submitted row count to match visible point count, identical renderer/environment/timer, exact recorded camera coordinates, identical render settings, and an edited timestamp later than the original. It rejects legacy or unrelated metadata instead of guessing. Browser measurement capture still runs independently, but **timing is descriptive only** in this mode.

```sh
node cli/edit-quality.mjs original.json edited.json --json edit-report.json --html edit-report.html
```

Default mean RGB MAE limit 0.03 and worst-frame MAE limit 0.06; override one or both via `--budgets edit-budgets.json`. Optionally set `maxRegionMAE` (0–1; default null) to gate the worst overlapping 8×8 region from all 625 windows per 32×32 snapshot. A summed-area image gives exact composited integer RGB differences before normalization, including changes crossing tile boundaries. Reports always include the worst location and frame, even when this optional budget is off. The paired browser thumbnails outline the worst nonzero region without modifying capture bytes. The report includes visible point-row retention and estimated storage delta alongside descriptive frame/CPU/GPU sample statistics. Exit 0 passes both image budgets, 1 misses an image budget, and 2 means invalid/mismatched captures or an I/O failure. Outputs must be new paths.

Lineage is browser-declared metadata from SHA-256 fingerprints of the rendered core, **not signed provenance, a raw source-file hash, or proof of actual editing history**. Different current fingerprints do not imply a perceptual improvement. The 32×32 samples are coarse and can miss visible defects; manually inspect the edited scene. New versions accept old ordinary capture files; old schema validators may reject the optional editor lineage field in new files. Ordinary renderer comparison and repeated-run gates continue to use their original rules.

## Regression lab (capture protocol v1)

Run repeatable, local baseline/candidate captures from the **Regression lab** in the workspace. Start with your baseline renderer settings and scene, capture Baseline, close the lab, change settings (or import a spatially aligned candidate scene), reopen and capture Candidate. Export each capture as JSON to keep it or compare it on the same machine after changing the renderer. No data is uploaded.

The fixed orbit-v1 protocol runs 12 warm-up frames, then measures 60 actual animation-frame intervals and JavaScript submission samples at an 800 × 450 logical viewport (DPR 1; render scale is configurable). GPU execution samples are obtained asynchronously using `EXT_disjoint_timer_query_webgl2` when supported, never invented. The three image snapshots at frames 0, 20 and 40 are captured separately from the timed pass, composited against a fixed background and downsampled to 32 × 32 RGBA. The reported image metric is normalized mean absolute RGB error; it is not a perceptual metric or a ground-truth reconstruction score.

Compare saved captures in the browser even when WebGL2 is not available. Environment IDs and capture protocols must match, but identical IDs cannot prove hardware equivalence. Run both captures in the foreground on the same device and browser under similar load. The baseline orbit defaults to framing relative to its scene bounds. New captures record the concrete `scene.cameraFrame` (`target` and `distance` in renderer scene coordinates). **Match baseline camera** is enabled by default for candidate capture when a baseline frame is available, including imported baselines; deselect it to use candidate auto-framing. Capture baseline first for an exact matching path. If recorded frames differ, cross-variant image gates become unavailable and the result fails, even if the images appear similar; computed MAE remains visible as diagnostic data. Legacy JSON without a frame stays comparable with an explicit alignment warning. Matching a camera does not align raw input PLY coordinates: imports are normalized individually, so spatial registration of optimized assets remains the developer's responsibility. Capture can use the original or edited visible scene. This path uses Splatfield's own renderer; other applications can export the documented schema, but Spark/SuperSplat adapters are not implemented yet. Use the repeated-run suite CLI below to aggregate independent captures and explicitly gate instability.

### Command-line regression gate

Try the interface and gate without hardware using an explicitly synthetic pair: `node examples/generate-regression-fixtures.mjs ./regression-fixtures`. Import the two generated JSON files in the lab (or pass them to the CLI). These are **not measurements**; the candidate is deliberately worse to show a failed gate.

```sh
node cli/compare.mjs baseline.json candidate.json --json report.json --html report.html
```

Exit 0 means every required budget passed, 1 means a required regression or measurement was unavailable/failed, and 2 means invalid input. Default relative p95 limits: frame interval +20%, CPU draw submission +25%, storage +20%; normalized mean image MAE <=0.03. GPU budget is optional unless set. With a configured GPU budget, both captures must contain all 60 valid non-disjoint orbit-frame samples and positive p95; otherwise the gate fails closed. Partial GPU samples remain descriptive, but their frame coverage is not identified in v1 captures (the built-in timer polls queries in order, so expensive later views may be missing). A partial capture that previously qualified under the 30-sample rule now needs to be recaptured; schema and optional gate behavior are unchanged. A zero CPU p95 similarly cannot pass a CPU submission gate (e.g. browser timer resolution).

Customize a run with `--budgets budgets.json`, e.g.:

```json
{"maxFrameP95RegressionPct":10,"maxCpuP95RegressionPct":15,"maxStorageRegressionPct":10,"maxImageMAE":0.02,"maxGpuP95RegressionPct":15}
```

Generate the JSON/HTML report on the developer's benchmark runner after obtaining genuine comparable browser captures. Running the comparator in CI checks budgets on those captures; it does **not** automatically run a GPU browser benchmark on GitHub-hosted runners. This repo's unit tests exercise the gate using explicitly synthetic data, and the Mesa shader integration checks real shader rasterization separately. GPU-dependent capture, frame throughput and image quality on real devices remain to be measured there.


Both comparator CLIs write reports only to **new paths**. Older single-capture callers that reused an output filename must choose a new name or move the previous report themselves. Existing files, including hardlink/symlink aliases, are never overwritten. All requested paths are reserved before any report bytes are written; on ordinary failure newly reserved files are removed on a best-effort basis. Use a stable output directory: this is not crash-atomic and does not guarantee rollback under concurrent external path replacement. JSON reads validate regular files and byte limits; POSIX named pipes are rejected without waiting for a writer.

## Repeat-run regression suites

Single capture results can be noisy. The new suite format `splatfield.suite.v1` contains **3–9 independent** captures of the same variant. In Regression Lab, choose **Repeated suite**, enter 3–9 runs per variant (default 3), and capture baseline at the current settings. Return to the studio to set the candidate, reopen Regression Lab and capture its suite. A cancelled or failed capture leaves the previous ready slot intact. Single-capture and suite slots are kept separately until page reload. To compare offline, import one suite JSON or select 3–9 independent capture files in the file picker for each variant. Multiple imported captures are packed in UTC timestamp order. Both variants need the same run count. The browser displays the median per-run p95, stability checks and matching thumbnails from the worst cross-run image pair; export the suite, report and budgets for the same CLI gate. Prefer alternating run order and comparable thermal/load conditions; for manually alternating baseline/candidate measurements, use single captures then import the resulting files. Do not edit timestamps or duplicate captures. Suite packing and aggregate comparison are also available via the CLI, with no GPU access needed for comparison itself.

```sh
node cli/suite.mjs pack base-1.json base-2.json base-3.json --json baseline.suite.json
node cli/suite.mjs pack cand-1.json cand-2.json cand-3.json --json candidate.suite.json
node cli/suite.mjs compare baseline.suite.json candidate.suite.json --json suite-report.json --html suite-report.html
```

Outputs must be new files. Exit 0 passes every required gate, exit 1 means a regression/stability/quality gate failed or required data was unavailable, and exit 2 means input or I/O failure. The suite CLI bounds input JSON (2 MiB per capture, 8 MiB per suite) and refuses duplicate timestamps, mixed renderer/scene settings within a suite, unequal run counts across variants, or differing environments. They also require each run to have the same recorded camera frame (or all legacy without a frame). Candidate capture copies the baseline camera for every run when the matching option is enabled. Cross-variant image gates are unavailable for explicitly different frames; the within-variant image repeatability gate remains meaningful. These checks catch consistency mistakes but do not certify independent measurement or hardware identity.

The run, not the frame, is the sampling unit. Each run contributes its own nearest-rank p50/p95; the report takes the median of those values, retains individual p95 values, range and median absolute deviation (MAD), and gates excessive spread as well as performance regression. GPU p95 comparisons require all 60 valid non-disjoint orbit-frame samples and a strictly positive p95 in **every run** of both variants; incomplete runs cannot establish matching view coverage and do not qualify; GPU gates are optional unless configured. CPU p95 must likewise be positive in every run (a zero may reflect unresolved timer resolution). Per-run measurements and aggregate descriptive values remain visible even when a gate is unavailable; a positive median or permissive spread limit cannot mask an unresolved run. The CPU stability gate also requires all runs to be qualified.

The image comparison calculates all cross-variant pairs at matching camera samples. Reported mean MAE weights each pair/frame equally; the worst frame and pair are recorded. A separate within-variant repeatability metric checks the maximum image departure across distinct runs of the same variant. These are coarse 32 × 32 composited color scores, not perceptual or ground-truth reconstruction metrics.

Default suite-only thresholds (plus the single-run budgets above):

| Budget | Default | Interpretation |
| --- | ---: | --- |
| `maxFrameP95SpreadPct` | 35 | Maximum run p95 spread in either variant, (max − min) / median × 100 |
| `maxCpuP95SpreadPct` | 50 | Same stability test for CPU submission |
| `maxImageRepeatabilityMAE` | 0.005 | Maximum within-variant matching-frame color error |
| `maxWorstFrameMAE` | 0.06 | Maximum matching-frame error across any baseline/candidate run pair |

Override thresholds with `--budgets budgets.json` when the asset and device justify it. A stability failure is a reason to repeat controlled measurements, not proof of a renderer bug. Run spread and MAD describe variability; they are not confidence intervals or statistical significance estimates.

New browser captures include a local SHA-256 fingerprint of the **rendered scene attributes** (canonical, length-delimited positions, colors, radii, covariance and trained-state flag); it is not the original file hash or a provenance signature. Web Crypto unavailable or older captures have no fingerprint. Legacy captures remain valid, with an explicit identity warning. A suite rejects differing fingerprints within a variant, while comparisons can intentionally use a changed fingerprint for an optimized asset. The browser uses the reusable `captureSuite` helper to coordinate independent capture callbacks, validating every completed run and discarding an incomplete suite. There is no new Spark/SuperSplat adapter, no automatic hardware runner, and no measured GPU speedup.

Suite unit, browser-controller and CLI tests use explicitly synthetic fixtures, including noisy runs, incomplete GPU measurements, mismatched identity, isolated image artifacts and clobber protection. Local benchmark values must come from actual independent runs. CI validates logic and shaders separately; it does not certify real device throughput.

## Tests

```sh
npm run check
```

Checks the actual HTTP server, compression, conditional caching, request rejection and graceful shutdown. GitHub Actions additionally builds and verifies the container image and runs the browser smoke below. The engine suite covers deterministic original scene generation, camera transforms, world/view-space covariance math, depth sorting, density, viewport limits, ordinary and canonical ASCII/binary PLY, invalid schemas, static HTTP routes, packing and mocked instancing including texture reuse and failed-import safety.

### Actual browser smoke

Requires Node 22+ and a local Google Chrome executable. The smoke starts an isolated temporary Chrome profile with SwiftShader (software WebGL2), loads the real static host, imports the original PLY fixture, checks invalid-file rejection, captures real local baseline/candidate runs, validates browser downloads, compares their report to the CLI comparison core, verifies cancellation and exercises actual GPU picking, edit/history/export, selection-free capture and matched-camera edited comparison. It does not assert frame throughput or latency on CI's software graphics.

```sh
CHROME_BIN=google-chrome npm run browser:smoke
```

The Linux CI uses the runner's Chrome executable and prints its version; restricted CI containers may require an explicitly enabled no-sandbox flag. Never run an unsandboxed browser on untrusted inputs or on a production host. User-specific real GPU performance still requires a physical device.

Native offscreen shader integration (run in CI on Linux with Mesa/EGL and GLES3; optional locally):

```sh
python3 test/shader_smoke.py
```

Compiles and links the exact shipped shader source, rasterizes a horizontal, vertical and 45° Gaussian on a real GLES3 implementation and verifies alpha-weighted pixel moments, plus raw diagnostic points. It works with Mesa software rendering, so passing is a shader correctness check, **not** a hardware benchmark. Actual browser/GPU performance and scene visual quality must be checked on the user's device. MIT.
