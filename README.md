# Splatfield

An offline **experimental anisotropic Gaussian rendering laboratory**. Explore an original procedurally seeded architectural atrium, orbit and pan the camera, change density and Gaussian footprint, compare resolution settings, and import bounded local point clouds or uncompressed trained 3DGS PLY files.

## What the engine does

WebGL2 renders each Gaussian as an instanced quad. The six unique terms of its symmetric world-space covariance matrix are stored with its center in an RGBA32F texture; an RGBA8 texture stores color/opacity. A vertex shader computes the perspective Jacobian, projects the covariance as **Σ₂D = J R Σ₃D Rᵀ Jᵀ**, determines the ellipse axes and sizes, and expands the quad to three standard deviations. A fragment shader evaluates the Gaussian falloff with alpha blending. The original procedural atrium and ordinary point-cloud imports use isotropic covariance derived from their existing radii.

The CPU sorts selected centers back-to-front using depth buckets on view-direction changes or density changes. Static textures are not reordered or reuploaded each frame: only a compact stream of uint indices is updated when needed. The shader fetches geometry through that index. This avoids full attribute uploads on camera rotation, **not a demonstrated speed advantage** over the previous point-sprite implementation, which also updated only indices. Quads use four vertices and larger textures, so actual performance and GPU memory demand may be higher than v0.1; this version adds real anisotropic footprints, not claimed GPU speedups.

**Scope:** This is a viewer, not a reconstruction/training pipeline. Trained 3DGS PLY core geometry, normalized quaternions, opacity and zero-degree spherical harmonic colors are supported; higher SH terms are ignored, so view-dependent radiance is not preserved. Global center sorting (rather than per-tile compositing), clipping at the near/far planes and a 768-pixel half-axis cap mean this is an approximate renderer, not a complete production 3DGS rasterizer. No tile renderer, GPU sorting, photogrammetry, streaming, learned radiance or latency guarantee. The synthetic architecture's lighting and materials are procedurally baked.

## Start

Node 20 or newer; no npm dependencies.

```sh
npm start
```

Open http://127.0.0.1:4174. The static server only serves known web assets and rejects uploads. To host the static app, serve the contents of `web/`. Browser hardware acceleration and WebGL2 are needed for the interactive viewport; an explicitly labeled static reference made by CPU-projecting the original scene appears if unavailable.

## Controls

- Mouse/touch: drag to orbit; Shift-drag/right-drag to pan; wheel or two-finger pinch to zoom.
- Keyboard: focus the canvas, arrows orbit, Shift-arrows pan, + / - zoom, R reset.
- Density uniformly subsamples original point attributes. Default ~39% desktop and 27% mobile to reduce load; imports up to 1,000 vertices start at full density. Ordinary point clouds/atrium use a modest radius compensation at low densities; imported trained Gaussians retain their intended sizes regardless of density.
- Gaussian footprint scales projected covariance. Raw points shows fixed-size point centers at 95% display alpha, independent of trained opacity or covariance; it is a diagnostic view, not a faithful reconstruction.
- Eco, Balanced and Native select resolution scales, additionally capped at 2.3 MP. Auto orbit is opt-in.
- Page pauses rendering when hidden. Depth sorting recomputes on changed view direction (thresholded) or density, not continuously at rest.

## PLY imports

ASCII 1.0 and binary little-endian 1.0; vertex must be first nonempty element and have scalar numeric x/y/z properties. Limits: 32 MiB, 250,000 vertices and up to 64 scalar vertex properties. Assumes Y-up; the viewer centers vertices and scales the largest vertex-bounds axis to six units. For coincident trained centers, extent is inferred from Gaussian scale.

- Ordinary cloud: optional red/green/blue/alpha (0–255), positive radius; other scalar attributes are discarded, face data not rendered.
- Standard uncompressed 3DGS: float/double `scale_0..2` (natural-log standard deviations), `rot_0..3` (raw w,x,y,z quaternion normalized on import), `opacity` (logit passed through sigmoid), `f_dc_0..2` (DC spherical harmonics mapped to RGB as clamp(0.5 + 0.2820947918 × DC)). Covariance is normalized by the same position scale squared. Higher SH fields (`f_rest_*`) are parsed but not rendered. Malformed or incomplete schemas are rejected; packed or other compressed variants and big-endian files are unsupported. RGB/opacity use 8-bit quantization. Bounded log scales [-30,30] and normalized standard deviation ≤64 guard pathological imports.

Try the included original analytic fixture **`examples/oriented-gaussians.ply`**. Import it in the viewer (six ellipsoids at 100% density), orbit, and toggle Raw points to see the change. It follows the full 62-property degree-3 PLY schema but is synthetic, not trained from photographs. No files ever leave the webpage.

## Measured telemetry

Observed FPS and frame interval use requestAnimationFrame timestamps, not a benchmark or GPU timer. CPU submission measures JavaScript draw work only, which may include sorting; it does not measure completed GPU execution. Submitted splat count is exact for the draw call, not necessarily visible after shader/viewport clipping.

GPU storage estimate counts actual allocated RGBA32F geometry and RGBA8 color texture bytes (including row padding), plus the uploaded active index array; actual driver allocation, JavaScript heap and framebuffer costs are excluded. No API keys, telemetry uploads or remote assets.

## Tests

```sh
npm run check
```

Covers deterministic original scene generation, camera transforms, world/view-space covariance math, depth sorting, density, viewport limits, ordinary and canonical ASCII/binary PLY, invalid schemas, static HTTP routes, packing and mocked instancing including texture reuse and failed-import safety.

Native offscreen shader integration (run in CI on Linux with Mesa/EGL and GLES3; optional locally):

```sh
python3 test/shader_smoke.py
```

Compiles and links the exact shipped shader source, rasterizes a horizontal, vertical and 45° Gaussian on a real GLES3 implementation and verifies alpha-weighted pixel moments, plus raw diagnostic points. It works with Mesa software rendering, so passing is a shader correctness check, **not** a hardware benchmark. Actual browser/GPU performance and scene visual quality must be checked on the user's device. MIT.
