# Image Studio (dsh-image-studio)

Generate images directly in a DeepSeek Harness conversation, click an artwork to preview it in the right sidebar, mark a point, rectangle or polygon, and ask the assistant for a local or whole-image edit. The Host talks to your local ComfyUI; the Client only reads and writes through same-origin private routes under `/api/image-studio/*`.

## Highlights

- **`generate_image`**: Z-Image-Turbo by default (8 steps, `square 1024×1024`), optional `landscape 1280×720` / `portrait 720×1280`, `chroma` (Chroma1-HD), custom `negativePrompt` and `seed`. Tool results include the generated image and a hint to click it for preview and annotation.
- **Click an artwork in chat**: left-click a tool-card image or a Markdown inline `/api/image-studio/artifacts/<id>/image` image to open its tab in the right sidebar. Right-clicks, modifier-clicks, already-handled events and images inside the panel are left alone; `blob:` / `data:` and other-site images are never touched.
- **Right-sidebar panel**: version summary and prompt/instruction at the top, an interactive canvas in the middle, point / rectangle / polygon / clear tools, an instruction box, “Ask assistant to edit” and “Generate a new one” buttons, a waiting area and a thumbnail version strip.
- **Local edits with `edit_image`**: when `annotationId` is supplied, the Host crops the selection bounding box plus context, aligns to an 8 px grid, runs FLUX.2 Klein 4B reference editing on that crop, then composites it back. Only the feathered selection is replaced; **pixels outside the selection stay byte-identical to the source**. Output keeps the source dimensions. Selections larger than 60 % of the image automatically fall back to a whole-image edit (`autoFullEdit: true`).
- **Whole-image edits and regeneration**: submit with no selection to edit the whole image; “Generate a new one” asks the assistant to create a fresh composition from the original prompt.
- **Version lineage**: every edit creates an immutable new version (`version` increments, `parentId` points at the edited version, branching from any older version is allowed). The strip only loads 256 px WebP thumbnails.
- **Waiting feedback**: after submitting, the panel polls for new artworks created in this session after submission and subscribes to the assistant session's `running` state. If the run ends without a new artwork it shows “This turn ended without a new artwork. Please check the conversation.” You can stop waiting at any time — that only stops polling and does not cancel the assistant's turn. Waiting times out after 10 minutes.
- **Private by default**: every route requires DSH auth and only the session owner may access it. Artifact/annotation IDs are strictly validated; attachment refs, host paths and backend internals are never exposed. Temporary uploads to ComfyUI are removed in `finally`, with an hourly sweep for leftovers older than 24 hours.

## Requirements

| Component | Requirement |
| --- | --- |
| DSH | ≥ 0.3.0-rc.4, web client (`dsh.client.platform = web`) |
| Node (build/test) | ≥ 22; the Electron-bundled Node works (`ELECTRON_RUN_AS_NODE=1`) |
| ComfyUI | verified on 0.49.3; able to load Z-Image-Turbo, Chroma1-HD, FLUX.2 Klein 4B plus their text encoders / VAE |
| Extra nodes | `UnetLoaderGGUF` (ComfyUI-GGUF, for Chroma and Klein); `T5TokenizerOptions` (used by the Chroma graph) |
| Python | The interpreter in the ComfyUI install's own virtualenv (Windows: `.venv\Scripts\python.exe`; elsewhere: `.venv/bin/python`), with Pillow and numpy (already present in a ComfyUI environment); or set `pythonPath` |

The plugin assumes no fixed local directories. Set them via `config` or `DSH_IMAGE_STUDIO_*` environment variables: `comfyInstallsDir` (`DSH_IMAGE_STUDIO_COMFY_INSTALLS_DIR`) points at a directory whose children are `<instance>/ComfyUI` (with `main.py` and `.venv`); an empty value only connects to a running ComfyUI and never auto-starts. `inputDirectory` / `outputDirectory` (`DSH_IMAGE_STUDIO_INPUT_DIRECTORY` / `DSH_IMAGE_STUDIO_OUTPUT_DIRECTORY`) set the shared directories; when empty they are read from a running instance's `/system_stats` argv. Artwork data: `%DSH_HOME%\image-studio` (fallback `%USERPROFILE%\.dsh\image-studio`).

## Backend discovery and ownership

- On first use the Host probes `ports` (default `[8189, 8188]`). Any running ComfyUI there is reused as an **external** process and is never stopped by this plugin. Automatic start is available on Windows only; on other platforms the plugin falls back to connecting to an externally started ComfyUI.
- If none is running and `autoStart: true`, it launches `main.py --port 8188 --listen 127.0.0.1 --disable-auto-launch --input-directory <input> --output-directory <output>` and records `backend.pid` (PID, port, `processCreationTime`, install dir).
- After a DSH restart the plugin adopts a leftover instance only when the recorded PID is alive, its command line matches the same `main.py`/port, and `processCreationTime` equals the record. **A missing or empty `processCreationTime` never qualifies for adoption**, so PID reuse can never kill an unrelated process.
- On unload the plugin stops only the instance it started itself.
- Model filenames are resolved dynamically from `/object_info`; missing nodes or models produce readable `NODE_MISSING` / `MODEL_MISSING` errors. Generation and edits run through a serial queue; before switching model family the Host asks ComfyUI `/free` to unload the previous models.

## Tools

- `generate_image({ prompt, model?: auto|zimage|chroma, aspect?: square|landscape|portrait, negativePrompt?, seed? })`
- `edit_image({ instruction, sourceArtifactId?, annotationId?, seed? })` — when `annotationId` is provided, `instruction` must be a self-contained description of the local crop (the model only sees the cropped region), without whole-image pronouns such as “it” or “the original image”.

The output includes `artifactId, rootId, parentId, version, action, model, prompt, instruction, width, height, seed, sourceArtifactId, annotationId, editMode, cropRect, featherRadius, autoFullEdit, reason, imageUrl, thumbUrl, metaUrl, createdAt, durationMs, taskId, attachment, markdown`. `markdown` is a fenced block (```` ```image-studio-artifact\n<artifactId>\n``` ````). When the assistant copies it verbatim into the final answer, the client's `conversation.chat.markdown.fence` layer renders that language as a directly displayable image (plain Markdown image syntax pointing at `/api/...` is read by DSH as a workspace file path and fails with “image cannot be previewed”). Clicking the image opens the right-side panel. Streaming/invalid bodies fall back to an ordinary code block.

## Routes

All under `/api/image-studio`, same-origin, `auth: required`, owner-only. Failures are `{ "error": { "code", "message", "details"? } }`.

- `GET /artifacts/<id>` → `{ artifact, lineage }`
- `GET|HEAD /artifacts/<id>/image[?thumb=1]` → full-size PNG (with sniffed `Content-Type`) or 256 px WebP thumbnail; `Cache-Control: private, max-age=31536000, immutable`
- `GET /sessions/<sessionId>/artifacts?limit=20` → summaries newest first (`limit` 20 by default, max 100)
- `POST /annotations` — JSON `{ sessionId, artifactId, kind, geometry, maskPngBase64?, annotatedPngBase64? }`; masks and annotated previews must be PNGs matching the source size; empty or too-small masks are rejected (48 MB body cap)

## Data and privacy

Full-size PNGs live in the DSH attachment store; artwork directories keep only `meta.json` and a ~256 px `thumb.webp`. Before saving to attachments the Host strips `tEXt/iCCP/eXIf/pHYs/tIME` and friends, keeping only `IHDR/PLTE/IDAT/IEND/tRNS`: DSH's normalizer re-encodes PNGs that carry metadata into lossy JPEG, while a metadata-free PNG passes through unchanged and later edits keep a lossless source. Everything stays local under `%DSH_HOME%\image-studio`; nothing is uploaded to remote servers.

## Configuration and troubleshooting

Configuration precedence (low → high): built-in defaults → plugin `config` → `DSH_IMAGE_STUDIO_*` environment variables. Booleans accept true/false, 1/0, yes/no, on/off; `ports` accepts an array or a comma-separated string; `modelMap` accepts a JSON string or object.

`apply` config keys: `dataDir`, `dshHome`; backend `host` (default `127.0.0.1`), `ports` (default `[8189, 8188]`), `autoStart` (default `true`; Windows-only auto-start), `startPort` (8188), `startupTimeoutMs` (180000), `startupPollMs` (1000), `comfyInstallsDir` (default empty), `inputDirectory`, `outputDirectory`, `uploadMaxAgeMs` (86400000), `pythonPath` (default empty); service `keepComfyOutput` (false), `runTimeoutMs` (600000), `pollIntervalMs` (800), `clientId` (`dsh-image-studio`), `thumbWidth` (256), `maskMinPixels` (16), `maskMinSide` (8), `maxAnnotationBytes` (24 MiB); models `modelMap` (per-family override: `{"zimage":{"unet":"...","clip":"...","vae":"..."},"chroma":{...},"klein":{...}}`; roles `unet` / `clip` / `vae`).

Environment variables map one-to-one: `DSH_IMAGE_STUDIO_HOST`, `DSH_IMAGE_STUDIO_PORTS`, `DSH_IMAGE_STUDIO_AUTOSTART`, `DSH_IMAGE_STUDIO_START_PORT`, `DSH_IMAGE_STUDIO_STARTUP_TIMEOUT_MS`, `DSH_IMAGE_STUDIO_STARTUP_POLL_MS`, `DSH_IMAGE_STUDIO_COMFY_INSTALLS_DIR`, `DSH_IMAGE_STUDIO_INPUT_DIRECTORY`, `DSH_IMAGE_STUDIO_OUTPUT_DIRECTORY`, `DSH_IMAGE_STUDIO_UPLOAD_MAX_AGE_MS`, `DSH_IMAGE_STUDIO_PYTHON_PATH`, `DSH_IMAGE_STUDIO_KEEP_COMFY_OUTPUT`, `DSH_IMAGE_STUDIO_RUN_TIMEOUT_MS`, `DSH_IMAGE_STUDIO_POLL_INTERVAL_MS`, `DSH_IMAGE_STUDIO_CLIENT_ID`, `DSH_IMAGE_STUDIO_THUMB_WIDTH`, `DSH_IMAGE_STUDIO_MASK_MIN_PIXELS`, `DSH_IMAGE_STUDIO_MASK_MIN_SIDE`, `DSH_IMAGE_STUDIO_MAX_ANNOTATION_BYTES`, `DSH_IMAGE_STUDIO_MODEL_MAP`.

- `BACKEND_UNAVAILABLE`: start ComfyUI manually or point `comfyInstallsDir` at an install with `main.py` and its virtualenv Python (Windows: `.venv\Scripts\python.exe`; elsewhere: `.venv/bin/python`), or set `pythonPath`.
- `NODE_MISSING` / `MODEL_MISSING`: install ComfyUI-GGUF / referenced nodes, or place the missing model files where ComfyUI can see them.
- Waiting ends with “no new artwork”: inspect the assistant's reply — it probably did not call `edit_image` / `generate_image`; submit again.
- `editMode: local` guarantees the composite stays inside the feathered selection; `autoFullEdit: true` means the selection exceeded 60 % and the whole image was regenerated.

## Rollback

Disabling or removing the plugin stops its routes, tools and cards; it never touches an externally started ComfyUI. Delete `%DSH_HOME%\image-studio` to remove artwork metadata, thumbnails and the PID record; manage stored attachments through DSH. Reinstall an older package to roll back.

## Accessibility and resilience

- The annotation canvas is keyboard operable: arrow keys move the virtual cursor (hold Shift for larger steps), Enter / Space place or confirm a selection for the current tool, Shift+Enter closes a polygon, Backspace removes the last vertex, and Esc cancels a draft or drag.
- If the image fails to load, annotation and submitting are disabled and a retry button appears; transient polling failures show a notice and keep retrying until timeout or a result arrives.
- Cancel waiting stops only automatic polling and switching and never interrupts the assistant turn. On Windows, an auto-started backend is reclaimed as a process tree with `taskkill /PID <pid> /T /F`; external ComfyUI processes are never touched.
