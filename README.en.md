# Image Studio · DSH image generation plugin

[简体中文](README.md) | English

`dsh-image-studio` is a local image-generation plugin for DeepSeek Harness (DSH): generate images in the conversation through a local ComfyUI, click an artwork to preview it in the right sidebar, mark a point, rectangle or polygon, and ask the assistant for a local or whole-image edit.

![G3 local edit before / after (1280×720)](docs/assets/local-edit-groudon-1280x720.png)

*G3 local edit before / after: before on the left, after on the right. Another sample: [docs/assets/local-edit-cute-square.png](docs/assets/local-edit-cute-square.png).*

## Highlights

- **Conversation generation + right-sidebar point / rectangle / polygon annotation loop**: `generate_image` → click an artwork in chat to open the right-sidebar panel → point / rectangle / polygon → `edit_image` local or whole-image edit → immutable new versions with lineage.
- **Zero npm dependencies**: the Host uses only Node built-ins (`fetch` / `child_process` / `crypto` / `fs` / `path`); the single-file client bundle `lib/client.js` is generated from source by the zero-dependency `tools/emit-client.mjs`. No npm install and no runtime third-party dependency.
- **G3 local-edit pipeline with no ComfyUI custom nodes needed**: crop the annotation box with 8 px alignment, FLUX.2 Klein 4B reference edit, then feather-composite back; pixels outside the selection stay byte-identical to the source; selections over 60 % fall back to a whole-image edit. The G3 pipeline itself needs no dedicated local-repaint nodes (common model-loading nodes are listed under Requirements).
- **Ready out of the box**: auto-detect and reuse a running ComfyUI, or auto-start on Windows; waiting feedback, version thumbnails, privacy boundary and bilingual docs included.

## Architecture

```
DSH Client (browser)
  src/client/*  ──tools/emit-client.mjs──▶  lib/client.js   (single-file browser bundle)
        │ same-origin /api/image-studio/* private routes
        ▼
Host plugin (src/host/*) ──HTTP──▶ local ComfyUI
        │
        └─ src/shared/* (pure logic, no dependencies, testable with node --test)
```

- **`src/shared`**: pure logic for selection normalisation, geometry / feather / whole-image fallback thresholds, waiting state machine and artwork manifest.
- **`src/host`**: Host entry and config centre (`index.js`, `config.js`), service (`service.js`, `runner.js`), HTTP routes (`routes.js`), ComfyUI client and backend manager (`comfy-client.js`, `backend-manager.js`), model catalogue (`models.js`), artwork store (`artifact-store.js`), image ops (`image-ops.js` / `image-ops.py`), PNG, paths and errors.
- **`src/client`**: right-sidebar panel (`panel.js`), in-chat artwork click and fence rendering (`fence.js`, `overlay.js`, `toolview.js`), client API, pure logic and copy.
- **`tools`**: `emit-client.mjs`, zero-dependency client bundle builder.
- **`tests`**: `node --test` unit tests (shared logic, every Host module, client pure logic and bundle, packaging metadata and docs consistency).
- **`docs`**: `DETAIL.md` / `DETAIL.en.md` full manual and `docs/assets/` comparison images.
- **`experiments`**: historical probe scripts (`klein_local_edit_probe.py`, `phase2_real_backend_retest.mjs`); temporary output is cleaned up and ignored by `.gitignore`.

## Requirements

| Component | Requirement |
| --- | --- |
| DSH | ≥ 0.3.0-rc.4, web client (`dsh.client.platform = web`) |
| Node (build / tests only) | ≥ 22; the Electron-bundled Node from DSH also works (`ELECTRON_RUN_AS_NODE=1`) |
| ComfyUI | verified on 0.49.3; able to load Z-Image-Turbo, Chroma1-HD, FLUX.2 Klein 4B plus their text encoders / VAE |
| Extra nodes | `UnetLoaderGGUF` (ComfyUI-GGUF, for Chroma and Klein); `T5TokenizerOptions` (Chroma graph) |
| Python | the ComfyUI virtualenv (Windows `.venv\Scripts\python.exe`, elsewhere `.venv/bin/python`) with Pillow and numpy; or set `pythonPath` |

**Downloading and placing models**: download from the model's official Hugging Face / ModelScope repository and place the files in ComfyUI's model directories — diffusion models in `models/diffusion_models/`, text encoders in `models/text_encoders/`, VAE in `models/vae/`. Typical files for the three families:

| Family | Use | Typical files |
| --- | --- | --- |
| Z-Image-Turbo | default text-to-image (8 steps) | z-image `.safetensors` (UNETLoader), `qwen_3_4b` text encoder, `ae.safetensors` |
| Chroma1-HD | optional text-to-image (26 steps) | chroma `.gguf` (UnetLoaderGGUF), `t5xxl_fp8_e4m3fn_scaled.safetensors`, `ae.safetensors` |
| FLUX.2 Klein 4B | local / whole-image editing | flux2-klein-4b `.gguf` (UnetLoaderGGUF), `qwen_3_4b` text encoder, `flux2-vae.safetensors` |

Model filenames are never hard-coded: they are matched dynamically from `/object_info` after startup, with an actionable "not configured / model not found" message when missing. You can also set them explicitly with `modelMap` / `DSH_IMAGE_STUDIO_MODEL_MAP` — see [docs/DETAIL.en.md](docs/DETAIL.en.md).

## Installation

1. Get this repository directory (unzip or `git clone`).
2. Install this directory through the DSH plugin manager: `plugin_manager install_bundle` (or the local-install entry in the plugin manager). **No `npm install` or build is needed** — `lib/client.js` is committed.
3. Configure `comfyInstallsDir` (or `inputDirectory` / `outputDirectory`, etc.) as below, then restart / reload DSH.
4. Call `generate_image` in a conversation; click the artwork to open the right-sidebar panel and use `edit_image` on an annotation.

## Configuration

Precedence (low → high): **built-in defaults → plugin `config` → `DSH_IMAGE_STUDIO_*` environment variables**. Booleans accept true/false, 1/0, yes/no, on/off; `ports` accepts an array or comma-separated string; `modelMap` accepts a JSON string or object. Every config key has a matching environment variable (prefix `DSH_IMAGE_STUDIO_`, e.g. `DSH_IMAGE_STUDIO_HOST`, `DSH_IMAGE_STUDIO_COMFY_INSTALLS_DIR`, `DSH_IMAGE_STUDIO_MODEL_MAP`).

| Key | Default | Description |
| --- | --- | --- |
| `host` | `127.0.0.1` | ComfyUI host |
| `ports` | `[8189, 8188]` | ports to probe, in order |
| `autoStart` | `true` | auto-start when no instance is found (Windows only; other platforms fall back to external) |
| `startPort` | `8188` | auto-start port |
| `startupTimeoutMs` / `startupPollMs` | `180000` / `1000` | start timeout / poll interval |
| `comfyInstallsDir` | empty | ComfyUI installs directory (`<instance>/ComfyUI` with `main.py` and `.venv`); empty means external only |
| `inputDirectory` / `outputDirectory` | empty | shared input / output dirs; read from a running instance's `/system_stats` when empty |
| `uploadMaxAgeMs` | `86400000` | max age of uploaded temp files (24 h) |
| `pythonPath` | empty | ComfyUI Python; by default the virtualenv interpreter inside the install |
| `keepComfyOutput` | `false` | debug only: let ComfyUI keep outputs in the shared directory |
| `runTimeoutMs` / `pollIntervalMs` | `600000` / `800` | task timeout / progress poll interval |
| `clientId` | `dsh-image-studio` | ComfyUI client id |
| `thumbWidth` | `256` | thumbnail width |
| `maskMinPixels` / `maskMinSide` | `16` / `8` | minimum mask pixels / side |
| `maxAnnotationBytes` | `25165824` (24 MiB) | annotation request body cap |
| `modelMap` | `{}` | per-family model filename overrides: `{"zimage":{"unet":"...","clip":"...","vae":"..."},"chroma":{...},"klein":{...}}` (roles `unet` / `clip` / `vae`) |

Full configuration, HTTP routes and troubleshooting: [docs/DETAIL.en.md](docs/DETAIL.en.md) (中文: [docs/DETAIL.md](docs/DETAIL.md)).

## Platform support

- **Windows**: supports `autoStart` (launches `main.py` on `startPort`), orphan validation and process-tree cleanup on exit (`taskkill /PID <pid> /T /F` is used only for a process tree the plugin started itself).
- **macOS / Linux**: connects to an externally started ComfyUI; `autoStart` automatically falls back to an external instance and says so in the log instead of failing. The virtualenv interpreter defaults to `.venv/bin/python` (override with `pythonPath`).
- On every platform, a ComfyUI the plugin did not start is never stopped.

## Privacy boundary

- Every `/api/image-studio/*` route requires DSH auth and only the session owner may access it; artwork / annotation IDs are strictly validated.
- No attachmentRef, host path or backend internal detail is ever exposed to the client; no data is sent to any remote server.
- Artwork data stays local in `%DSH_HOME%\image-studio` (fallback `%USERPROFILE%\.dsh\image-studio`) and the DSH attachment store; temporary uploads to ComfyUI are removed in `finally` with an hourly sweep for leftovers older than 24 hours.
- The plugin never modifies or stops an externally started ComfyUI process.

## Development and tests

```powershell
node tools/emit-client.mjs           # rebuild lib/client.js
node tools/emit-client.mjs --check   # verify bundle matches source
node --test                          # full unit tests
```

Without a system Node, set `ELECTRON_RUN_AS_NODE=1` and run the same arguments with the Electron-bundled Node from DSH. `package.json` also exposes `npm run build:client`, `npm run check:client` and `npm test` (script aliases only; no dependency install).

## License

MIT — see [LICENSE](LICENSE).
