# Editor architecture and fidelity

Splatfield's workstation edits the Gaussian representation already supported by the renderer. It is a local scene editor, not a reconstruction pipeline or a complete production 3DGS editor. The distinction is **local edits plus reproducible rendering evidence**, not a claim of superiority over established splat editors.

## Data flow

```mermaid
flowchart LR
 A["Immutable source scene"] --> B["SceneEditor: stable row IDs and editable arrays"]
 B --> C["Sparse reversible edit records"]
 C --> B
 B --> D["Compact visible snapshot + stable ID mapping"]
 D --> E["WebGL2 renderer / picking"]
 E --> F["Editor selection"]
 F --> B
 D --> G["Binary PLY export"]
 D --> H["Regression capture / suite"]
```

Point IDs are the zero-based original source rows. Hidden and deleted points stay in the bounded edit document but are omitted from compact renderer snapshots. IDs are unique and sorted even after compaction, so selecting a point is not dependent on draw order or changing the density setting. Selection-only changes don't invalidate the materialized scene or alter the benchmark fingerprint. Highlight rendering is an interactive overlay and is disabled in capture rendering.

Click picking uses a one-pixel offscreen GPU pass with the same projection, Gaussian footprint/opacity and submitted draw order as the interactive renderer. The last contributing fragment in the renderer's ordering wins. Because the renderer sorts by Gaussian centers and blends translucency, that is an editing heuristic, not true surface identification. Box selection checks projected submitted centers without occlusion testing. Hidden points cannot be selected until revealed.

The editor applies translation to centers; rotation defaults to the selection centroid, extrinsic X then Y then Z; positive scale acts along world axes. For an oriented Gaussian, affine edits apply **Σ′ = A Σ Aᵀ**. Isotropic points are promoted to explicit covariance when a nonuniform scale requires it. The user sees a move gesture guide and the edit commits on release, not a per-frame drag deformation. Renderer texture replacement occurs once per edit; selection updates do not reupload scene attributes. Normal upload failure rolls back editor history and visible state. If the GPU context is lost, reload the page to reinitialize the renderer (export first when possible).

## History and storage

The source is copied, never overwritten. Edits use sparse typed before/after patches for selected source IDs; normal failed commands leave data/history unchanged. Undo/redo restore the selection at the edit boundary as well as the changed attributes and visibility. A new edit after undo discards redo history. History is limited to 64 commands and 64 MiB of typed-array payload; oldest records are evicted to stay bounded and an edit too large for one record is rejected. The application also retains source/editor/render data and GPU buffers, so this history budget is **not** a total process-memory estimate.

Selection and edits are local to this browser session. There is no project database, cloud sync, layer graph, durable saved undo history, or multi-user editing. Export captures the visible scene, not the hidden/deleted slots, selection or history. The UI warns before replacing a changed scene; exporting a file does not guarantee its download was saved, so keep an independent original.

## Export

Binary little-endian PLY is the default. The `exportEditorPly` module also supports bounded ASCII. Ordinary isotropic scenes export XYZ, RGBA and radius. Oriented geometry exports the canonical uncompressed 3DGS core, degree-zero color, finite opacity logits and a right-handed wxyz quaternion derived by symmetric covariance eigendecomposition. Eight-bit color and opacity reflect the already-rendered attributes; the original higher-order SH coefficients aren't present and cannot be reconstructed. Degenerate or nonrepresentable covariance fails explicitly rather than silently dropping orientation. Output coordinates are the current normalized scene-space coordinates, not original camera/source-world registration. Re-import rescales and centers according to the existing PLY policy, which can change framing and isotropic radius clamps.

## Quality evidence

Capture the baseline before editing; capture the candidate after editing. Baseline camera locking ensures the concrete orbit matches. If both captures have fingerprints, an edited geometry change can be identified. The comparison protocol and gate validation are unchanged; different assets can be intentionally compared under the same framing but are not proof that a renderer alone improved. The coarse image MAE is not a perceptual metric or ground-truth reconstruction score. Required GPU timing needs complete valid coverage; actual device throughput has not been established by software-rendered CI.

## Limits and roadmap

- Bounded 250,000 source splats from supported PLY formats; no streamed millions-of-points editing.
- No brush-based morphology, learned scene repair, segmentation, photogrammetry, compositing layers, timelines, persistent project format, or full spherical harmonics reconstruction.
- A connected workspace could later persist an explicit local project journal and support user-approved report sharing with ownership controls. This build does not upload scenes or synchronize them.
- Live physical GPU profiling on target browsers is still necessary. Current CI exercises the real software-rendered browser, shader rasterization, core numerical and reversible-edit tests.
