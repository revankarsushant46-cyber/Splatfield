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

## Voxel thinning preview

User-specified positive cell size (0.0001–1,000,000 scene units) defines an origin-anchored grid with signed floor coordinates. A bounded typed-array lexicographic sort groups visible centers, then retains the highest stored opacity byte per occupied cell, breaking ties by stable source ID. The other visible rows become candidates, excluding hidden/deleted rows; no attribute or history changes occur during calculation. Preview replaces selection, not the asset. Hide candidates and undo to inspect a reduction, or delete only after comparing quality. Complexity is O(N log N) sorting and O(N) typed storage, not a learned visual-importance method. Different cells can contain arbitrarily close centers and the same cell can contain geometrically distinct splats; no quality guarantee. Existing Edit Quality gates compare the original and resulting scene at matching camera poses.

## Camera framing

Frame selected (F) focuses the selected compact rows; Frame all (Shift+F) includes visible rows only. The view keeps orbit orientation and fits a conservative three-sigma bound using a covariance row-sum upper bound, accounting for the adaptive viewport FOV and current footprint. Raw-point mode fits centers. Extremely large extents outside the fixed clip/zoom envelope return an explicit error. Camera fitting does not create an edit or alter regression captures; it is not a guarantee against shader pixel caps, transparent splats or hardware precision limits. Pan and camera-plane move now share the renderer’s adaptive viewport field of view.

## History and storage

The source is copied, never overwritten. The editor now owns an immutable original core snapshot separately from working arrays and disposable compact renderer buffers. Edits use sparse typed before/after patches for selected source IDs; normal failed commands leave data/history unchanged. Undo/redo restore the selection at the edit boundary as well as the changed attributes and visibility. A new edit after undo discards redo history. History is limited to 64 commands and 64 MiB of typed-array payload; oldest records are evicted to stay bounded and an edit too large for one record is rejected. The application also retains source/editor/render data and GPU buffers, so this history budget is **not** a total process-memory estimate.

Selection and edits are local to this browser session unless explicitly saved as a native project. There is no project database, cloud sync, layer graph, durable saved undo history, or multi-user editing. PLY export captures the visible scene, not the hidden/deleted slots, selection or history, and does not mark the project saved. The UI warns before replacing changed revisions or selection. Native save captures a specific revision/selection before asynchronous hashing; any later changes remain dirty. Starting a download cannot prove the browser retained the file, so keep the downloaded project and original independently.

## Native project v1

The **Save Project** action (Ctrl/⌘+S) creates a local `.splatproject` file. Open Project verifies the entire file and constructs a temporary editor before replacing the active document; failed decoding or a cancelled replacement leaves the existing scene unchanged. Valid reopening restores source and working geometry, hidden/deleted rows, selection, stable source-row IDs and revision. The undo/redo stack deliberately starts empty; camera and renderer settings and benchmark capture slots are **not persisted** in the file. Prior exported original captures can still be used for Edit Quality with the restored source fingerprint and matching settings/camera.

The version-one binary layout is little-endian:

| Section | Encoding / bound |
| --- | --- |
| Prefix | 8 ASCII magic bytes `SPLATPRJ`; uint32 version = 1; uint32 UTF-8 header byte length; uint32 payload byte length |
| Header | ≤4 KiB JSON metadata with exact schema fields, point count, display name, original flags/metadata, revision, covariance conventions and session-only history policy |
| Original core | Float32 XYZ (3), RGBA bytes (4), Float32 radius (1), optional Float32 symmetric covariance (6) per source row; grouped by attribute |
| Working core | Float32 XYZ (3), RGBA bytes (4), Float32 radius (1), Float32 covariance (6), one visibility byte (0 visible / 1 hidden / 2 deleted), one 0/1 selection-mask byte per row; grouped by attribute |
| Integrity footer | 32 raw bytes of SHA-256 digest covering prefix, header, and payload |

The complete file is bounded to 32 MiB, with at most 250,000 source rows; the largest working+source payload is 90 bytes per row (22.5 MB). No archive or base64 expansion. The parser checks the exact payload length against point count before typed array allocation, rejects unsupported fields/version, invalid UTF-8, checksum differences, bad geometry/covariance/radius, invalid or wholly hidden state, hidden/deleted selection, and revision-zero data inconsistent with the source. The checksum detects corruption, not authorship or maliciously recomputed data; all structural checks still run after a valid digest. Web Crypto requires HTTPS or loopback. Files never upload automatically.

Owning source, working state, history, snapshots, export buffers and GPU buffers entails additional memory beyond file size. The history budget is separate from the native file cap.

## Export

Binary little-endian PLY is the default. The `exportEditorPly` module also supports bounded ASCII. Ordinary isotropic scenes export XYZ, RGBA and radius. Oriented geometry exports the canonical uncompressed 3DGS core, degree-zero color, finite opacity logits and a right-handed wxyz quaternion derived by symmetric covariance eigendecomposition. Eight-bit color and opacity reflect the already-rendered attributes; the original higher-order SH coefficients aren't present and cannot be reconstructed. Degenerate or nonrepresentable covariance fails explicitly rather than silently dropping orientation. Output coordinates are the current normalized scene-space coordinates, not original camera/source-world registration. Re-import rescales and centers according to the existing PLY policy, which can change framing and isotropic radius clamps.

## Quality evidence

Capture Original in the separate Edit Quality workspace at full submitted density before editing, then capture Edited at the locked original camera. Each new capture can contain locally declared source fingerprint, source row count, and editor revision. The edit-specific gate requires revision zero original, changed fingerprint on a later positive revision, matching source declaration, exact camera, identical renderer/environment/settings and Gaussian mode. It rejects legacy or mismatched data rather than weakening the existing renderer gates. Two explicit image budgets (mean and worst matching-frame MAE) determine pass/fail; visible point retention and estimated scene storage are descriptive. Timing is displayed but never gated in Edit Quality, so it does not claim a speedup. Ordinary comparison and repeat-run integrity rules remain unchanged.

Lineage is not an attestation: the hashes identify canonical rendered attributes, not original PLY files, and metadata may be manually fabricated. An edited source is compared only at the fixed viewport samples; the coarse image MAE is not a perceptual metric or ground-truth reconstruction score. Required GPU timing in ordinary comparisons needs complete valid coverage; actual device throughput has not been established by software-rendered CI. Decode and compare exported edit captures through `node cli/edit-quality.mjs` for a reproducible image gate.

## Limits and roadmap

- Bounded 250,000 source splats from supported PLY formats; no streamed millions-of-points editing.
- No brush-based morphology, learned scene repair, segmentation, photogrammetry, compositing layers, timelines, persisted undo/redo journal, or full spherical harmonics reconstruction.
- A later project format could persist a bounded undo/redo journal and explicit camera/benchmark workspace. A connected workspace could support user-approved report sharing with ownership controls. This build does not upload scenes or synchronize them.
- Live physical GPU profiling on target browsers is still necessary. Current CI exercises the real software-rendered browser, shader rasterization, core numerical and reversible-edit tests.
