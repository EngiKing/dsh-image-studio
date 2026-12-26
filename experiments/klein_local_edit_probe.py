#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Phase 0 探针：裁切 → FLUX.2 Klein 4B 编辑 → 羽化贴回。

只使用标准库 + Comfy venv 自带 Pillow / numpy / scipy，
直接通过 HTTP 调用本机 ComfyUI（默认 127.0.0.1:8188）。
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage

HERE = Path(__file__).resolve().parent
BASE_OUT_DIR = HERE / "out"
SRC_DIR = BASE_OUT_DIR / "sources"
OUT_DIR = BASE_OUT_DIR
CASES_DIR = OUT_DIR / "cases"
PREVIEW_DIR = OUT_DIR / "preview"
METRICS_PATH = OUT_DIR / "metrics.json"

ALIGN_STEP = 8
CONTEXT_EXPAND = 0.25
POINT_WINDOW_FRACTION = 0.45
FEATHER_SCALE = 0.08
FEATHER_MIN = 8
FEATHER_MAX = 48
COMPENSATION = "none"  # "none" | "background_ring"
MEGAPIXELS = 1.0
RESOLUTION_STEPS = 64
STEPS = 4
CFG = 1.0
SAMPLER = "euler"
UPSCALE_METHOD = "nearest-exact"
DEFAULT_BASE = "http://127.0.0.1:8188"
SEED_BASE = 20261224

CASES = [
    {
        "id": "c01_cute_center_rect_bunny",
        "source": "cute_girl_src.png",
        "label": "center rect / bunny plush",
        "selection": {"kind": "rect", "rect": [400, 608, 720, 928]},
        "prompt": "In this cropped sunlit cafe illustration, recolor the fluffy white bunny plush held in the center to a soft pastel sky blue; keep its fluffy shape, stitched face and the surrounding cream-yellow knit cardigan, hands, table and warm golden lighting completely unchanged.",
    },
    {
        "id": "c02_cute_bottom_edge_daisies",
        "source": "cute_girl_src.png",
        "label": "bottom edge rect / daisies",
        "selection": {"kind": "rect", "rect": [96, 768, 480, 1024]},
        "prompt": "In this cropped sunlit cafe scene, recolor the white daisy flowers in the lower foreground to soft lavender-pink petals; keep their yellow centers, the green leaves, white tablecloth, dishes and warm golden lighting unchanged.",
    },
    {
        "id": "c03_cute_lasso_cup",
        "source": "cute_girl_src.png",
        "label": "lasso polygon / cocoa cup",
        "selection": {
            "kind": "polygon",
            "points": [[196, 824], [300, 812], [344, 856], [338, 944], [286, 980], [210, 962], [176, 900]],
        },
        "prompt": "In this cropped cafe scene, repaint the white ceramic cocoa cup and saucer inside the selected area to a rich terracotta orange; keep the swirling hot cocoa, steam, table surface, nearby daisies and warm sunlight unchanged.",
    },
    {
        "id": "c04_cute_center_point_butterfly",
        "source": "cute_girl_src.png",
        "label": "center point / golden butterfly",
        "selection": {"kind": "point", "point": [512, 512]},
        "prompt": "In this square crop of a sunlit cafe illustration, place a small pale-golden butterfly with delicate wings near the center of the image; keep the girl, her cream-yellow knit cardigan, white bunny plush, table and warm golden lighting completely unchanged.",
    },
    {
        "id": "g01_groudon_top_edge_sky_clouds",
        "source": "groudon_1280x720.png",
        "label": "top edge rect / add wispy clouds",
        "selection": {"kind": "rect", "rect": [384, 0, 704, 192]},
        "prompt": "In this cropped battle scene, add two small soft wispy pale-gold clouds floating in the upper middle of the dark crimson smoky sky; keep the existing deep red sky color, smoke, lighting and everything below unchanged.",
    },
    {
        "id": "g02_groudon_left_edge_lava",
        "source": "groudon_1280x720.png",
        "label": "left edge rect / cyan lava cracks",
        "selection": {"kind": "rect", "rect": [0, 160, 256, 672]},
        "prompt": "In this cropped volcanic battle scene, repaint the glowing orange-yellow lava cracks on the red monster's rocky armor to bright electric cyan-blue; keep its deep red armor plates, claws, silhouette, smoke and surrounding rocks unchanged.",
    },
    {
        "id": "g03_groudon_right_edge_aqua_stripes",
        "source": "groudon_1280x720.png",
        "label": "right edge rect / aqua markings",
        "selection": {"kind": "rect", "rect": [1024, 176, 1280, 640]},
        "prompt": "In this cropped ocean battle scene, add soft glowing aqua-white stripes and spots along the dark blue sea monster's back on the right; keep its deep blue skin color, fins, ocean waves, foam and lighting unchanged.",
    },
    {
        "id": "g04_groudon_corner_br_foam",
        "source": "groudon_1280x720.png",
        "label": "corner bottom-right / sea foam",
        "selection": {"kind": "rect", "rect": [1024, 512, 1280, 720]},
        "prompt": "In this cropped lower-right ocean corner, add a small bright white sea-foam swirl with soft turquoise splash highlights on the water; keep the existing deep blue water color, waves and lighting unchanged.",
    },
    {
        "id": "g05_groudon_lasso_embers",
        "source": "groudon_1280x720.png",
        "label": "lasso polygon / glowing embers",
        "selection": {
            "kind": "polygon",
            "points": [[544, 64], [688, 48], [800, 128], [768, 256], [624, 288], [512, 192]],
        },
        "prompt": "Inside this irregularly selected area of crimson smoky sky, add a small cluster of bright glowing orange embers and sparks drifting in the air; keep the background crimson sky color, smoke, clouds, monsters and lighting unchanged.",
    },
    {
        "id": "g06_groudon_near_edge_point_splash",
        "source": "groudon_1280x720.png",
        "label": "near-edge point / water splash",
        "selection": {"kind": "point", "point": [640, 690]},
        "prompt": "In this square crop of the battle scene's lower center, add bright turquoise-white splashing water droplets and soft glowing mist where the waves crash; keep the existing water, rocks, monsters and lighting unchanged.",
    },
    {
        "id": "g07_groudon_center_point_steam",
        "source": "groudon_1280x720.png",
        "label": "center point / steam burst",
        "selection": {"kind": "point", "point": [640, 360]},
        "prompt": "In this square crop of the central battle clash, add a bright burst of white steam and tiny glowing orange and blue sparks at the center; keep the surrounding monsters, fire, water, rocks and original colors unchanged.",
    },
    {
        "id": "p01_portrait_center_rect_lighthouse",
        "source": "portrait_720x1280.png",
        "label": "center rect / navy lighthouse stripes",
        "selection": {"kind": "rect", "rect": [352, 160, 544, 512]},
        "prompt": "In this cropped coastal scene, repaint only the red painted stripes of the tall lighthouse in the center to deep navy blue; keep its white sections, lantern room, windows and the surrounding sky and sea unchanged.",
    },
    {
        "id": "p02_portrait_right_edge_houses",
        "source": "portrait_720x1280.png",
        "label": "right edge rect / pastel pink houses",
        "selection": {"kind": "rect", "rect": [536, 576, 720, 696]},
        "prompt": "In this cropped coastal village scene, repaint the warm yellow-orange walls of the small houses on the right to soft pastel pink; keep their blue roofs, dark windows, surrounding trees, sea and lighting unchanged.",
    },
    {
        "id": "p03_portrait_bottom_edge_flowers",
        "source": "portrait_720x1280.png",
        "label": "bottom edge rect / lavender wildflowers",
        "selection": {"kind": "rect", "rect": [64, 928, 656, 1280]},
        "prompt": "In this cropped foreground meadow, recolor the small yellow wildflowers to soft lavender-purple blossoms; keep the green grass, dark rocks, distant hills, lighthouse, sea and sky unchanged.",
    },
    {
        "id": "p04_portrait_corner_br_daisies",
        "source": "portrait_720x1280.png",
        "label": "corner bottom-right / tiny daisies",
        "selection": {"kind": "rect", "rect": [512, 1008, 720, 1280]},
        "prompt": "In this cropped lower-right meadow area, add a small cluster of tiny white daisies with yellow centers among the grass and rocks; keep the existing green grass colors, dark rocks and lighting unchanged.",
    },
    {
        "id": "p05_portrait_lasso_clouds",
        "source": "portrait_720x1280.png",
        "label": "lasso polygon / peach clouds",
        "selection": {
            "kind": "polygon",
            "points": [[64, 128], [256, 96], [336, 176], [288, 272], [128, 304], [48, 224]],
        },
        "prompt": "Inside this irregularly selected region of twilight sky, add a few soft wispy peach-gold clouds; keep the existing blue-purple sky gradient and everything else unchanged.",
    },
    {
        "id": "p06_portrait_near_edge_point_clouds",
        "source": "portrait_720x1280.png",
        "label": "near-edge point / upper-right clouds",
        "selection": {"kind": "point", "point": [690, 200]},
        "prompt": "In this square crop of twilight sky near the upper right, add a few soft wispy peach-gold clouds; keep the existing blue-purple sky gradient, the red-and-white tower at the side and all lighting unchanged.",
    },
]


# ---------- HTTP helpers ----------

def http_json(base_url, path, payload=None, timeout=30):
    url = base_url.rstrip("/") + path
    data = None
    headers = {}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(
        url, data=data, headers=headers,
        method="POST" if payload is not None else "GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return json.loads(raw.decode("utf-8")) if raw else None
    except urllib.error.HTTPError as ex:
        body = ex.read().decode("utf-8", "replace")[:4000]
        raise RuntimeError(f"HTTP {ex.code} {url}: {body}") from None


def http_bytes(url, timeout=120):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return resp.read(), resp.headers.get("Content-Type", "")
    except urllib.error.HTTPError as ex:
        body = ex.read().decode("utf-8", "replace")[:4000]
        raise RuntimeError(f"HTTP {ex.code} {url}: {body}") from None


def upload_image(base_url, local_path, subfolder, remote_filename, timeout=120):
    boundary = "----image-studio-probe-" + uuid.uuid4().hex
    data = Path(local_path).read_bytes()
    parts = []

    def add_field(name, value):
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode("utf-8")
        )

    add_field("type", "input")
    add_field("subfolder", subfolder)
    add_field("overwrite", "true")
    parts.append(
        (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; "
            f"filename=\"{remote_filename}\"\r\nContent-Type: image/png\r\n\r\n"
        ).encode("utf-8")
    )
    parts.append(data)
    parts.append(b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)
    url = base_url.rstrip("/") + "/upload/image"
    req = urllib.request.Request(
        url, data=body, method="POST",
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as ex:
        msg = ex.read().decode("utf-8", "replace")[:2000]
        raise RuntimeError(f"upload failed HTTP {ex.code}: {msg}") from None


def list_files(root):
    root = Path(root)
    if not root.is_dir():
        return []
    return sorted(
        p.relative_to(root).as_posix()
        for p in root.rglob("*")
        if p.is_file()
    )


def resolve_arg_path(value, comfy_root):
    p = Path(value)
    return p.resolve() if p.is_absolute() else (comfy_root / p).resolve()


def inspect_backend(base_url):
    stats = http_json(base_url, "/system_stats", timeout=20)
    sysinfo = stats.get("system") or {}
    argv = [str(a) for a in (sysinfo.get("argv") or [])]
    main_py = None
    for a in argv:
        if a.replace("\\", "/").endswith("main.py"):
            main_py = a
            break
    if main_py is None:
        raise RuntimeError("无法从 /system_stats argv 定位 ComfyUI main.py，不能安全确定输入/临时目录")
    main_path = Path(main_py)
    if not main_path.is_absolute():
        # 服务器以相对路径 `python main.py` 启动时 argv 里只有 "main.py"；
        # 探针由 ComfyUI venv 的 python 运行（<ComfyUI>/.venv/Scripts/python.exe），据此反推根目录。
        venv_scripts = Path(sys.executable).resolve().parent
        if venv_scripts.name.lower() == "scripts" and (venv_scripts.parent / "pyvenv.cfg").is_file():
            candidate = (venv_scripts.parent.parent / main_path).resolve()
        else:
            candidate = (Path.cwd() / main_path).resolve()
        comfy_root = candidate.parent if candidate.is_file() else Path(main_py).resolve().parent
    else:
        comfy_root = main_path.resolve().parent
    input_dir = None
    output_dir = None
    for i, a in enumerate(argv):
        if a == "--input-directory" and i + 1 < len(argv):
            input_dir = resolve_arg_path(argv[i + 1], comfy_root)
        elif a == "--output-directory" and i + 1 < len(argv):
            output_dir = resolve_arg_path(argv[i + 1], comfy_root)
    return {
        "version": sysinfo.get("comfyui_version") or sysinfo.get("comfyui_version_str") or "unknown",
        "argv": argv,
        "comfy_root": comfy_root,
        "input_dir": input_dir if input_dir is not None else (comfy_root / "input").resolve(),
        "output_dir": output_dir if output_dir is not None else (comfy_root / "output").resolve(),
        "temp_dir": (comfy_root / "temp").resolve(),
    }


def probe_model_info(base_url):
    info = http_json(base_url, "/object_info", timeout=90)
    required_nodes = [
        "UnetLoaderGGUF", "CLIPLoader", "VAELoader", "LoadImage",
        "ImageScaleToTotalPixels", "GetImageSize", "CLIPTextEncode",
        "VAEEncode", "VAEDecode", "ReferenceLatent", "ConditioningZeroOut",
        "CFGGuider", "RandomNoise", "KSamplerSelect", "Flux2Scheduler",
        "EmptyFlux2LatentImage", "SamplerCustomAdvanced", "PreviewImage",
    ]
    missing = [n for n in required_nodes if n not in info]
    if missing:
        raise RuntimeError("ComfyUI 缺少必需节点: " + ", ".join(missing))
    unets = info["UnetLoaderGGUF"]["input"]["required"]["unet_name"][0]
    klein = [u for u in unets if "klein" in u.lower()]
    if not klein:
        raise RuntimeError("object_info 中未找到 Klein GGUF 模型: " + str(unets))
    klein_sorted = sorted(klein, key=lambda s: (0 if "4b" in s.lower() else 1, len(s)))
    clips = info["CLIPLoader"]["input"]["required"]["clip_name"][0]
    if "qwen_3_4b.safetensors" not in clips:
        raise RuntimeError("object_info 缺少 qwen_3_4b.safetensors")
    vaes = info["VAELoader"]["input"]["required"]["vae_name"][0]
    if "flux2-vae.safetensors" not in vaes:
        raise RuntimeError("object_info 缺少 flux2-vae.safetensors")
    return {
        "model": klein_sorted[0],
        "klein_candidates": klein,
        "clip": "qwen_3_4b.safetensors",
        "vae": "flux2-vae.safetensors",
    }


# ---------- geometry & pixels ----------

def align_down(v, step=ALIGN_STEP):
    return (int(v) // step) * step


def align_up(v, step=ALIGN_STEP):
    return -((-int(v)) // step) * step


def round_half_up(x):
    return int(math.floor(float(x) + 0.5))


def clamp_value(v, lo, hi):
    return max(lo, min(hi, v))


def feather_radius_for(short_side):
    return int(clamp_value(round_half_up(float(short_side) * FEATHER_SCALE), FEATHER_MIN, FEATHER_MAX))


def rasterize_selection(sel, w, h):
    kind = sel["kind"]
    mask = np.zeros((h, w), dtype=bool)
    if kind == "rect":
        x0, y0, x1, y1 = [int(v) for v in sel["rect"]]
        x0 = clamp_value(x0, 0, w)
        x1 = clamp_value(x1, 0, w)
        y0 = clamp_value(y0, 0, h)
        y1 = clamp_value(y1, 0, h)
        if x1 <= x0 or y1 <= y0:
            raise ValueError(f"invalid rect selection: {sel['rect']}")
        mask[y0:y1, x0:x1] = True
        return mask
    if kind == "polygon":
        pts = [(int(x), int(y)) for x, y in sel["points"]]
        if len(pts) < 3:
            raise ValueError("polygon requires >= 3 points")
        canvas = Image.new("L", (w, h), 0)
        ImageDraw.Draw(canvas).polygon(pts, fill=255)
        return np.asarray(canvas) > 0
    raise ValueError(f"unsupported selection kind: {kind}")


def build_geometry(case, w, h):
    sel = case["selection"]
    kind = sel["kind"]
    if kind == "point":
        px, py = [int(v) for v in sel["point"]]
        px = clamp_value(px, 0, w - 1)
        py = clamp_value(py, 0, h - 1)
        short_img = min(w, h)
        side = round_half_up(short_img * POINT_WINDOW_FRACTION / ALIGN_STEP) * ALIGN_STEP
        side = int(clamp_value(side, ALIGN_STEP, (min(w, h) // ALIGN_STEP) * ALIGN_STEP))
        max_x0 = ((w - side) // ALIGN_STEP) * ALIGN_STEP
        max_y0 = ((h - side) // ALIGN_STEP) * ALIGN_STEP
        x0 = align_down(clamp_value(align_down(px - side // 2), 0, max_x0))
        y0 = align_down(clamp_value(align_down(py - side // 2), 0, max_y0))
        x1, y1 = x0 + side, y0 + side
        mask = np.zeros((h, w), dtype=bool)
        mask[y0:y1, x0:x1] = True
        crop_rect = (x0, y0, x1, y1)
    else:
        mask = rasterize_selection(sel, w, h)
        ys, xs = np.where(mask)
        if xs.size == 0:
            raise ValueError("empty selection mask")
        bx0, bx1 = int(xs.min()), int(xs.max()) + 1
        by0, by1 = int(ys.min()), int(ys.max()) + 1
        bw, bh = bx1 - bx0, by1 - by0
        mx = round_half_up(bw * CONTEXT_EXPAND)
        my = round_half_up(bh * CONTEXT_EXPAND)
        cx0 = align_down(bx0 - mx)
        cy0 = align_down(by0 - my)
        cx1 = align_up(bx1 + mx)
        cy1 = align_up(by1 + my)
        cx0 = clamp_value(cx0, 0, w)
        cy0 = clamp_value(cy0, 0, h)
        cx1 = clamp_value(cx1, 0, w)
        cy1 = clamp_value(cy1, 0, h)
        crop_rect = (cx0, cy0, cx1, cy1)
    ys, xs = np.where(mask)
    if xs.size == 0:
        raise ValueError("empty selection mask after build")
    bx0, bx1 = int(xs.min()), int(xs.max()) + 1
    by0, by1 = int(ys.min()), int(ys.max()) + 1
    bbox = (bx0, by0, bx1, by1)
    bw, bh = bx1 - bx0, by1 - by0
    short_side = min(bw, bh)
    radius = feather_radius_for(short_side)
    cx0, cy0, cx1, cy1 = crop_rect
    crop_valid = (cx0 >= 0 and cy0 >= 0 and cx1 <= w and cy1 <= h and cx1 > cx0 and cy1 > cy0)
    contains_sel = (cx0 <= bx0 and cy0 <= by0 and bx1 <= cx1 and by1 <= cy1)
    if not crop_valid:
        raise AssertionError(f"invalid crop_rect {crop_rect} for {w}x{h}")
    if not contains_sel:
        raise AssertionError(f"selection bbox {bbox} outside crop {crop_rect}")
    return {
        "kind": kind,
        "mask": mask,
        "bbox": bbox,
        "crop_rect": crop_rect,
        "crop_size": (cx1 - cx0, cy1 - cy0),
        "short_side": int(short_side),
        "feather_radius": radius,
        "crop_aligned_8": all(int(v) % ALIGN_STEP == 0 for v in crop_rect),
        "crop_within_bounds": bool(crop_valid),
        "selection_inside_crop": bool(contains_sel),
        "touches_image_edges": {
            "left": bool(bx0 == 0), "top": bool(by0 == 0),
            "right": bool(bx1 == w), "bottom": bool(by1 == h),
        },
    }


def compute_alpha(mask, radius):
    dist_in = ndimage.distance_transform_edt(mask).astype(np.float32)
    t = np.clip((dist_in - 1.0) / float(max(radius, 1)), 0.0, 1.0)
    alpha = t * t * (3.0 - 2.0 * t)
    alpha[~mask] = 0.0
    return alpha, dist_in


def scaled_work_size(w, h, megapixels=MEGAPIXELS, resolution_steps=RESOLUTION_STEPS):
    total = megapixels * 1024.0 * 1024.0
    scale_by = math.sqrt(total / float(w * h))
    ww = int(round(w * scale_by / resolution_steps)) * resolution_steps
    hh = int(round(h * scale_by / resolution_steps)) * resolution_steps
    return max(resolution_steps, ww), max(resolution_steps, hh)


def build_workflow(model_info, input_name, prompt, seed):
    return {
        "1": {"class_type": "UnetLoaderGGUF", "inputs": {"unet_name": model_info["model"]}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": model_info["clip"], "type": "flux2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": model_info["vae"]}},
        "4": {"class_type": "LoadImage", "inputs": {"image": input_name}},
        "5": {
            "class_type": "ImageScaleToTotalPixels",
            "inputs": {
                "image": ["4", 0], "upscale_method": UPSCALE_METHOD,
                "megapixels": MEGAPIXELS, "resolution_steps": RESOLUTION_STEPS,
            },
        },
        "6": {"class_type": "GetImageSize", "inputs": {"image": ["5", 0]}},
        "7": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "8": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["2", 0]}},
        "9": {"class_type": "VAEEncode", "inputs": {"pixels": ["5", 0], "vae": ["3", 0]}},
        "10": {"class_type": "ReferenceLatent", "inputs": {"conditioning": ["11", 0], "latent": ["9", 0]}},
        "11": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["8", 0]}},
        "12": {"class_type": "ReferenceLatent", "inputs": {"conditioning": ["7", 0], "latent": ["9", 0]}},
        "13": {
            "class_type": "CFGGuider",
            "inputs": {"model": ["1", 0], "positive": ["12", 0], "negative": ["10", 0], "cfg": CFG},
        },
        "14": {"class_type": "RandomNoise", "inputs": {"noise_seed": int(seed)}},
        "15": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": SAMPLER}},
        "16": {"class_type": "Flux2Scheduler", "inputs": {"steps": STEPS, "width": ["6", 0], "height": ["6", 1]}},
        "17": {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": ["6", 0], "height": ["6", 1], "batch_size": 1}},
        "18": {
            "class_type": "SamplerCustomAdvanced",
            "inputs": {
                "noise": ["14", 0], "guider": ["13", 0], "sampler": ["15", 0],
                "sigmas": ["16", 0], "latent_image": ["17", 0],
            },
        },
        "19": {"class_type": "VAEDecode", "inputs": {"samples": ["18", 0], "vae": ["3", 0]}},
        "20": {"class_type": "PreviewImage", "inputs": {"images": ["19", 0]}},
    }


def run_prompt(base_url, workflow, client_id, timeout):
    t0 = time.time()
    res = http_json(base_url, "/prompt", {"prompt": workflow, "client_id": client_id}, timeout=60)
    pid = res.get("prompt_id")
    if not pid:
        raise RuntimeError(f"/prompt 未返回 prompt_id: {str(res)[:2000]}")
    if res.get("node_errors"):
        raise RuntimeError(f"/prompt node_errors: {json.dumps(res['node_errors'], ensure_ascii=False)[:2000]}")
    while True:
        if time.time() - t0 > timeout:
            raise TimeoutError(f"等待 prompt {pid} 超时（{timeout:.0f}s）")
        time.sleep(1.0)
        h = http_json(base_url, "/history/" + urllib.parse.quote(pid), timeout=30) or {}
        if pid not in h:
            continue
        entry = h[pid]
        status = entry.get("status") or {}
        err = None
        for m in status.get("messages") or []:
            if isinstance(m, (list, tuple)) and len(m) >= 2 and m[0] in ("execution_error", "execution_interrupted"):
                d = m[1] if isinstance(m[1], dict) else {}
                err = f"{m[0]} node={d.get('node_id')} {d.get('node_type')} :: {d.get('exception_message', '')}"
        if err:
            raise RuntimeError("Comfy 执行失败: " + err)
        if status.get("status_str") in ("error", "failed"):
            raise RuntimeError("Comfy 执行失败: " + json.dumps(status, ensure_ascii=False)[:2000])
        completed = status.get("completed") or status.get("status_str") == "success"
        if not completed:
            continue
        images = []
        for nid, o in (entry.get("outputs") or {}).items():
            for im in (o.get("images") or []):
                item = dict(im)
                item["node_id"] = str(nid)
                images.append(item)
        if not images:
            raise RuntimeError("Comfy 完成但 outputs 中没有图片: " + json.dumps(entry, ensure_ascii=False)[:1500])
        return pid, entry, images, time.time() - t0


# ---------- metrics ----------

_M_RGB2XYZ = np.array([
    [0.4124564, 0.3575761, 0.1804375],
    [0.2126729, 0.7151522, 0.0721750],
    [0.0193339, 0.1191920, 0.9503041],
], dtype=np.float32)
_D65 = np.array([0.95047, 1.0, 1.08883], dtype=np.float32)


def rgb_to_lab(rgb_u8):
    c = rgb_u8.astype(np.float32) / 255.0
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92).astype(np.float32)
    xyz = (c @ _M_RGB2XYZ.T) / _D65
    delta = 6.0 / 29.0
    f = np.where(xyz > delta ** 3, np.cbrt(xyz), xyz / (3.0 * delta * delta) + 4.0 / 29.0)
    L = 116.0 * f[..., 1] - 16.0
    a = 500.0 * (f[..., 0] - f[..., 1])
    b = 200.0 * (f[..., 1] - f[..., 2])
    return L.astype(np.float32), a.astype(np.float32), b.astype(np.float32)


_M_XYZ2RGB = np.linalg.inv(_M_RGB2XYZ.astype(np.float64))
_D65_64 = _D65.astype(np.float64)


def lab_to_rgb(L, a, b):
    L = np.asarray(L, dtype=np.float64)
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    fy = (L + 16.0) / 116.0
    fx = fy + a / 500.0
    fz = fy - b / 200.0
    delta = 6.0 / 29.0

    def finv(t):
        return np.where(t > delta, t ** 3, 3.0 * delta * delta * (t - 4.0 / 29.0))

    xyz = np.stack(
        [finv(fx) * _D65_64[0], finv(fy) * _D65_64[1], finv(fz) * _D65_64[2]],
        axis=-1,
    )
    lin = np.clip(xyz @ _M_XYZ2RGB.T, 0.0, 1.0)
    srgb = np.where(lin > 0.0031308, 1.055 * np.power(lin, 1.0 / 2.4) - 0.055, 12.92 * lin)
    return np.clip(srgb * 255.0, 0.0, 255.0)


def compensate_background_ring(aligned_np, crop_src_np, alpha_crop):
    """背景环漂移补偿：只用裁切块内 alpha==0 的未修改上下文统计 Lab 均值偏移，
    再从整个生成块中减去该偏移（保留选区内正常的改色需求）。"""
    ring = (alpha_crop == 0.0)
    ring_px = int(ring.sum())
    info = {
        "mode": "background_ring_lab_mean_offset",
        "applied": False,
        "reason": None,
        "ring_pixels": ring_px,
        "ring_fraction": round(float(ring_px) / float(ring.size), 6) if ring.size else 0.0,
        "delta_L": None,
        "delta_a": None,
        "delta_b": None,
        "ring_deltaE_before": None,
        "ring_deltaE_after": None,
    }
    if ring_px == 0:
        info["reason"] = "no alpha==0 pixels inside crop (selection covers the entire crop, e.g. point window)"
        return aligned_np, info
    L_g, a_g, b_g = rgb_to_lab(aligned_np)
    L_s, a_s, b_s = rgb_to_lab(crop_src_np)
    L_g = L_g.astype(np.float64)
    a_g = a_g.astype(np.float64)
    b_g = b_g.astype(np.float64)
    dL_arr = L_g - L_s.astype(np.float64)
    da_arr = a_g - a_s.astype(np.float64)
    db_arr = b_g - b_s.astype(np.float64)
    delta_L = float(dL_arr[ring].mean())
    delta_a = float(da_arr[ring].mean())
    delta_b = float(db_arr[ring].mean())
    dE_before = np.sqrt(dL_arr * dL_arr + da_arr * da_arr + db_arr * db_arr)
    dE_after = np.sqrt((dL_arr - delta_L) ** 2 + (da_arr - delta_a) ** 2 + (db_arr - delta_b) ** 2)
    compensated = np.rint(lab_to_rgb(L_g - delta_L, a_g - delta_a, b_g - delta_b)).astype(np.uint8)
    info.update({
        "applied": True,
        "delta_L": round(delta_L, 4),
        "delta_a": round(delta_a, 4),
        "delta_b": round(delta_b, 4),
        "ring_deltaE_before": {
            "mean": round(float(dE_before[ring].mean()), 4),
            "p95": round(float(np.percentile(dE_before[ring], 95)), 4),
        },
        "ring_deltaE_after": {
            "mean": round(float(dE_after[ring].mean()), 4),
            "p95": round(float(np.percentile(dE_after[ring], 95)), 4),
        },
    })
    return compensated, info


def grad_mag(channel):
    gy, gx = np.gradient(channel)
    return np.hypot(gx, gy).astype(np.float32)


def array_stats(values):
    if values.size == 0:
        return {"count": 0, "mean": None, "p95": None, "p99": None, "max": None}
    v = values.astype(np.float32, copy=False)
    return {
        "count": int(v.size),
        "mean": round(float(v.mean()), 4),
        "p95": round(float(np.percentile(v, 95)), 4),
        "p99": round(float(np.percentile(v, 99)), 4),
        "max": round(float(v.max()), 4),
    }


def compute_seam_metrics(src_np, out_np, sel_mask, alpha_full, radius):
    L_s, a_s, b_s = rgb_to_lab(src_np)
    L_f, a_f, b_f = rgb_to_lab(out_np)
    gL_s = grad_mag(L_s)
    gL_f = grad_mag(L_f)
    gC_s = np.hypot(grad_mag(a_s), grad_mag(b_s))
    gC_f = np.hypot(grad_mag(a_f), grad_mag(b_f))

    band = (alpha_full > 0.0) & (alpha_full < 1.0)
    core = alpha_full >= 1.0
    if not band.any():
        raise AssertionError("feather band is empty")
    dist_out = ndimage.distance_transform_edt(~sel_mask).astype(np.float32)
    nat = (~sel_mask) & (dist_out >= 2.0) & (dist_out <= float(radius) + 3.0)

    gL_band_f = gL_f[band]
    gL_band_s = gL_s[band]
    gL_nat_s = gL_s[nat]
    gC_band_f = gC_f[band]
    gC_band_s = gC_s[band]
    gC_nat_s = gC_s[nat]

    dL = L_f - L_s
    da = a_f - a_s
    db = b_f - b_s
    dE = np.sqrt(dL * dL + da * da + db * db)

    mean_gL_f = float(gL_band_f.mean())
    mean_gL_s = float(gL_band_s.mean())
    mean_gL_nat = float(gL_nat_s.mean()) if gL_nat_s.size else None
    mean_gC_f = float(gC_band_f.mean())
    mean_gC_s = float(gC_band_s.mean())
    mean_gC_nat = float(gC_nat_s.mean()) if gC_nat_s.size else None

    core_changed_fraction = None
    if core.any():
        core_changed_fraction = round(float(np.any(out_np[core] != src_np[core], axis=-1).mean()), 6)

    return {
        "feather_band_pixels": int(band.sum()),
        "core_pixels": int(core.sum()),
        "natural_ring_pixels": int(nat.sum()),
        "gradL": {
            "final_in_feather_band": array_stats(gL_band_f),
            "source_in_feather_band": array_stats(gL_band_s),
            "source_natural_ring": array_stats(gL_nat_s),
        },
        "gradC": {
            "final_in_feather_band": array_stats(gC_band_f),
            "source_in_feather_band": array_stats(gC_band_s),
            "source_natural_ring": array_stats(gC_nat_s),
        },
        "gradL_excess_mean": round(mean_gL_f - mean_gL_s, 4),
        "gradL_ratio_vs_source_band": round(mean_gL_f / max(mean_gL_s, 1e-6), 3),
        "gradL_ratio_vs_natural_ring": round(mean_gL_f / max(mean_gL_nat, 1e-6), 3) if mean_gL_nat is not None else None,
        "gradC_excess_mean": round(mean_gC_f - mean_gC_s, 4),
        "gradC_ratio_vs_source_band": round(mean_gC_f / max(mean_gC_s, 1e-6), 3),
        "gradC_ratio_vs_natural_ring": round(mean_gC_f / max(mean_gC_nat, 1e-6), 3) if mean_gC_nat is not None else None,
        "deltaE": {
            "core": array_stats(dE[core]) if core.any() else {"count": 0, "mean": None, "p95": None, "p99": None, "max": None},
            "feather_band": array_stats(dE[band]),
            "core_deltaL_signed_mean": round(float(dL[core].mean()), 4) if core.any() else None,
            "core_changed_fraction": core_changed_fraction,
        },
    }


def choose_seam_points(mask):
    h, w = mask.shape
    ys, xs = np.where(mask)
    if xs.size == 0:
        return []
    bx0, bx1 = int(xs.min()), int(xs.max())
    by0, by1 = int(ys.min()), int(ys.max())
    structure = ndimage.generate_binary_structure(2, 1)
    boundary = mask & ~ndimage.binary_erosion(mask, structure=structure, border_value=0)
    bys, bxs = np.where(boundary)
    if bxs.size == 0:
        return []
    targets = []
    if by0 > 0:
        targets.append(("top", (bx0 + bx1) // 2, by0))
    if by1 < h - 1:
        targets.append(("bottom", (bx0 + bx1) // 2, by1))
    if bx0 > 0:
        targets.append(("left", bx0, (by0 + by1) // 2))
    if bx1 < w - 1:
        targets.append(("right", bx1, (by0 + by1) // 2))
    cands = []
    for side, tx, ty in targets:
        d2 = (bxs - tx) ** 2 + (bys - ty) ** 2
        i = int(np.argmin(d2))
        cands.append({
            "side": side, "x": int(bxs[i]), "y": int(bys[i]),
            "bbox_mid_distance": round(float(math.sqrt(float(d2[i]))), 2),
        })
    if len(cands) > 2:
        best = None
        for i in range(len(cands)):
            for j in range(i + 1, len(cands)):
                sep = math.hypot(cands[i]["x"] - cands[j]["x"], cands[i]["y"] - cands[j]["y"])
                score = sep - 0.25 * (cands[i]["bbox_mid_distance"] + cands[j]["bbox_mid_distance"])
                if best is None or score > best[0]:
                    best = (score, i, j)
        cands = [cands[best[1]], cands[best[2]]]
    return cands


def make_seam_tile(image, point, tile=160):
    w, h = image.size
    half = tile // 2
    x = clamp_value(point["x"] - half, 0, max(0, w - tile))
    y = clamp_value(point["y"] - half, 0, max(0, h - tile))
    return image.crop((x, y, x + tile, y + tile)), (x, y)


# ---------- geometry marker test ----------

def geometry_marker_tests():
    tests = []
    configs = [
        ("square_1024", 1024, 1024, (280, 280, 744, 744)),
        ("landscape_1280x720", 1280, 720, (472, 392, 800, 720)),
        ("portrait_720x1280", 720, 1280, (392, 32, 720, 360)),
    ]
    base_value = 24
    for name, w, h, rect in configs:
        cx0, cy0, cx1, cy1 = rect
        cw, ch = cx1 - cx0, cy1 - cy0
        src = np.full((h, w, 3), base_value, dtype=np.uint8)
        pts = [
            (cx0 + cw // 3, cy0 + ch // 3),
            (cx0 + (2 * cw) // 3, cy0 + (2 * ch) // 3),
        ]
        for mx, my in pts:
            src[my, mx, :] = 255
        crop = Image.fromarray(src[cy0:cy1, cx0:cx1], "RGB")
        pasted = src.copy()
        pasted[cy0:cy1, cx0:cx1] = np.asarray(crop)
        direct_errors = []
        for mx, my in pts:
            win = pasted[my - 2:my + 3, mx - 2:mx + 3, 0].astype(np.float32) - base_value
            yy, xx = np.mgrid[my - 2:my + 3, mx - 2:mx + 3]
            wgt = np.clip(win, 0, None)
            cxm = float((xx * wgt).sum() / wgt.sum())
            cym = float((yy * wgt).sum() / wgt.sum())
            direct_errors.append(round(float(math.hypot(cxm - mx, cym - my)), 5))
        ww, wh = scaled_work_size(cw, ch)
        up = crop.resize((ww, wh), Image.Resampling.NEAREST)
        down = up.resize((cw, ch), Image.Resampling.LANCZOS)
        roundtrip = src.copy()
        roundtrip[cy0:cy1, cx0:cx1] = np.asarray(down)
        rt_errors = []
        for mx, my in pts:
            win = roundtrip[my - 4:my + 5, mx - 4:mx + 5, 0].astype(np.float32) - base_value
            yy, xx = np.mgrid[my - 4:my + 5, mx - 4:mx + 5]
            wgt = np.clip(win, 0, None)
            if wgt.sum() <= 0:
                rt_errors.append(None)
                continue
            cxm = float((xx * wgt).sum() / wgt.sum())
            cym = float((yy * wgt).sum() / wgt.sum())
            rt_errors.append(round(float(math.hypot(cxm - mx, cym - my)), 5))
        outside = np.ones((h, w), dtype=bool)
        outside[cy0:cy1, cx0:cx1] = False
        outside_diff_pixels = int(np.any(roundtrip[outside] != src[outside], axis=-1).sum())
        tests.append({
            "name": name, "image_size": [w, h], "crop_rect": list(rect),
            "work_size": [ww, wh], "marker_points": [list(p) for p in pts],
            "direct_paste_centroid_error_px": direct_errors,
            "resize_roundtrip_centroid_error_px": rt_errors,
            "outside_crop_diff_pixels": outside_diff_pixels,
        })
    max_direct = max(v for t in tests for v in t["direct_paste_centroid_error_px"])
    rt_vals = [v for t in tests for v in t["resize_roundtrip_centroid_error_px"] if v is not None]
    max_rt = max(rt_vals) if rt_vals else None
    if max_direct > 1e-3:
        raise AssertionError(f"direct paste marker error {max_direct}")
    if max_rt is None or max_rt >= 1.0:
        raise AssertionError(f"resize roundtrip marker error {max_rt} >= 1.0px")
    return {"tests": tests, "max_direct_paste_error_px": max_direct, "max_resize_roundtrip_error_px": max_rt}


# ---------- per-case processing ----------

def rel_out(path):
    return Path(path).resolve().relative_to(OUT_DIR.resolve()).as_posix()


def process_case(case, idx, args, ctx):
    t_case = time.time()
    case_id = case["id"]
    src_path = SRC_DIR / case["source"]
    if not src_path.exists():
        raise FileNotFoundError(f"source image not found: {src_path}")
    src_img = Image.open(src_path).convert("RGB")
    w, h = src_img.size
    src_np = np.asarray(src_img).astype(np.uint8).copy()
    geom = build_geometry(case, w, h)
    cx0, cy0, cx1, cy1 = geom["crop_rect"]
    cw, ch = geom["crop_size"]
    case_dir = CASES_DIR / case_id
    case_dir.mkdir(parents=True, exist_ok=True)

    crop_img = src_img.crop((cx0, cy0, cx1, cy1))
    crop_path = case_dir / "crop_input.png"
    crop_img.save(crop_path, format="PNG")
    ww, wh = scaled_work_size(cw, ch)
    seed = SEED_BASE + idx * 1009
    print(
        f"  crop={geom['crop_rect']} {cw}x{ch} sel={geom['kind']} bbox={geom['bbox']} "
        f"R={geom['feather_radius']} work={ww}x{wh} seed={seed}",
        flush=True,
    )

    subfolder = f"image-studio-probe/{ctx['nonce']}"
    remote_filename = f"{case_id}.png"
    up = upload_image(args.base_url, crop_path, subfolder, remote_filename)
    up_sub = str(up.get("subfolder", subfolder)).replace("\\", "/").strip("/")
    up_name = str(up.get("name", remote_filename))
    input_name = f"{up_sub}/{up_name}" if up_sub else up_name
    ctx["uploaded_files"].append({
        "case_id": case_id, "subfolder": up_sub, "name": up_name, "input_name": input_name,
    })
    print(f"    uploaded -> {input_name}", flush=True)

    workflow = build_workflow(ctx["model_info"], input_name, case["prompt"], seed)
    pid, entry, output_images, gen_sec = run_prompt(
        args.base_url, workflow, f"image-studio-probe-{ctx['nonce']}", args.timeout
    )
    out_img_info = output_images[0]
    record = {
        "node_id": out_img_info.get("node_id"),
        "filename": out_img_info.get("filename"),
        "subfolder": out_img_info.get("subfolder", ""),
        "type": out_img_info.get("type"),
        "prompt_id": pid,
        "all_outputs": [
            {"node_id": x.get("node_id"), "filename": x.get("filename"), "subfolder": x.get("subfolder", ""), "type": x.get("type")}
            for x in output_images
        ],
    }
    if record["type"] == "temp":
        ctx["temp_files_created"].append({
            "case_id": case_id, "filename": record["filename"],
            "subfolder": record["subfolder"], "type": record["type"],
        })
    else:
        ctx["nonstandard_outputs"].append({"case_id": case_id, **record})
    qs = urllib.parse.urlencode({
        "filename": record["filename"], "subfolder": record["subfolder"], "type": record["type"],
    })
    png_bytes, content_type = http_bytes(args.base_url + "/view?" + qs, timeout=120)
    if not png_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        raise RuntimeError(f"下载结果不是 PNG (content-type={content_type})")
    raw_path = case_dir / "generated_raw.png"
    raw_path.write_bytes(png_bytes)
    raw_img = Image.open(raw_path).convert("RGB")
    raw_size = [int(raw_img.size[0]), int(raw_img.size[1])]
    if raw_img.size != (ww, wh):
        raise AssertionError(f"raw output size {raw_img.size} != expected work size {(ww, wh)}")

    aligned = raw_img.resize((cw, ch), Image.Resampling.LANCZOS)
    aligned_path = case_dir / "aligned_edit.png"
    aligned.save(aligned_path, format="PNG")
    aligned_np = np.asarray(aligned).astype(np.uint8).copy()

    radius = geom["feather_radius"]
    alpha_full, _ = compute_alpha(geom["mask"], radius)
    outside_crop = np.ones((h, w), dtype=bool)
    outside_crop[cy0:cy1, cx0:cx1] = False
    if np.any(alpha_full[outside_crop] > 0.0):
        raise AssertionError("alpha > 0 outside crop")
    a_crop = alpha_full[cy0:cy1, cx0:cx1].astype(np.float32)
    crop_src_np = src_np[cy0:cy1, cx0:cx1]

    edit_np = aligned_np
    comp_info = {
        "mode": "none", "applied": False, "reason": "disabled",
        "ring_pixels": int((a_crop == 0.0).sum()),
        "ring_fraction": round(float((a_crop == 0.0).mean()), 6),
    }
    compensated_path = None
    if COMPENSATION == "background_ring":
        edit_np, comp_info = compensate_background_ring(aligned_np, crop_src_np, a_crop)
        if comp_info["applied"]:
            compensated_path = case_dir / "aligned_edit_compensated.png"
            Image.fromarray(edit_np, "RGB").save(compensated_path, format="PNG")
        print(
            f"    ring_comp applied={comp_info['applied']} reason={comp_info.get('reason')} "
            f"ring_px={comp_info['ring_pixels']} deltaLab=({comp_info['delta_L']},{comp_info['delta_a']},{comp_info['delta_b']}) "
            f"ring_dE={comp_info['ring_deltaE_before']}->{comp_info['ring_deltaE_after']}",
            flush=True,
        )

    out_np = src_np.copy()
    src_f = crop_src_np.astype(np.float32)
    edit_f = edit_np.astype(np.float32)
    a3 = a_crop[..., None]
    blended = np.floor(src_f * (1.0 - a3) + edit_f * a3 + 0.5)
    blended = np.clip(blended, 0.0, 255.0).astype(np.uint8)
    zero_crop = (a_crop == 0.0)
    blended[zero_crop] = crop_src_np[zero_crop]
    out_np[cy0:cy1, cx0:cx1] = blended

    alpha_img = Image.fromarray(np.clip(np.rint(alpha_full * 255.0), 0, 255).astype(np.uint8), "L")
    alpha_path = case_dir / "alpha.png"
    alpha_img.save(alpha_path, format="PNG")
    stitched_path = case_dir / "stitched.png"
    Image.fromarray(out_np, "RGB").save(stitched_path, format="PNG")
    reloaded = np.asarray(Image.open(stitched_path).convert("RGB")).astype(np.uint8)
    if not np.array_equal(reloaded, out_np):
        raise AssertionError("stitched PNG roundtrip changed pixels")

    alpha_zero = (alpha_full == 0.0)
    a0_diff_pixels = int(np.any(out_np[alpha_zero] != src_np[alpha_zero], axis=-1).sum())
    a0_diff_bytes = int((out_np[alpha_zero] != src_np[alpha_zero]).sum())
    persisted_a0_diff_pixels = int(np.any(reloaded[alpha_zero] != src_np[alpha_zero], axis=-1).sum())
    persisted_a0_diff_bytes = int((reloaded[alpha_zero] != src_np[alpha_zero]).sum())
    outside_crop_diff_pixels = int(np.any(out_np[outside_crop] != src_np[outside_crop], axis=-1).sum())
    outside_crop_diff_bytes = int((out_np[outside_crop] != src_np[outside_crop]).sum())
    if a0_diff_pixels != 0 or a0_diff_bytes != 0:
        raise AssertionError(f"alpha==0 pixels changed: {a0_diff_pixels} px / {a0_diff_bytes} bytes")
    if persisted_a0_diff_pixels != 0 or persisted_a0_diff_bytes != 0:
        raise AssertionError("persisted alpha==0 pixels changed")
    if outside_crop_diff_pixels != 0 or outside_crop_diff_bytes != 0:
        raise AssertionError("pixels outside crop changed")
    changed_mask = np.any(out_np != src_np, axis=-1)
    changed_pixels = int(changed_mask.sum())

    seam = compute_seam_metrics(src_np, out_np, geom["mask"], alpha_full, radius)
    seam_points = choose_seam_points(geom["mask"])
    tiles = []
    out_img = Image.fromarray(out_np, "RGB")
    for sp in seam_points:
        tile_img, tile_origin = make_seam_tile(out_img, sp, tile=160)
        tile_path = case_dir / f"seam_{sp['side']}.png"
        tile_img.save(tile_path, format="PNG")
        tiles.append({
            "side": sp["side"],
            "boundary_point": [sp["x"], sp["y"]],
            "bbox_mid_distance": sp["bbox_mid_distance"],
            "tile_origin": [int(tile_origin[0]), int(tile_origin[1])],
            "tile_size": 160,
            "path": rel_out(tile_path),
        })

    result = {
        "id": case_id,
        "label": case["label"],
        "source": case["source"],
        "ok": True,
        "prompt": case["prompt"],
        "seed": seed,
        "selection": case["selection"],
        "geometry": {
            "kind": geom["kind"],
            "selection_bbox": list(geom["bbox"]),
            "crop_rect": list(geom["crop_rect"]),
            "crop_size": [cw, ch],
            "short_side": geom["short_side"],
            "feather_radius": radius,
            "crop_aligned_8": geom["crop_aligned_8"],
            "crop_within_bounds": geom["crop_within_bounds"],
            "selection_inside_crop": geom["selection_inside_crop"],
            "touches_image_edges": geom["touches_image_edges"],
        },
        "work_size": [ww, wh],
        "raw_output_size": raw_size,
        "raw_matches_work_size": raw_img.size == (ww, wh),
        "output_record": record,
        "preview_temp_retrieved": bool(record["type"] == "temp"),
        "compensation": comp_info,
        "duration_ms": {
            "generation": int(round(gen_sec * 1000.0)),
            "total": int(round((time.time() - t_case) * 1000.0)),
        },
        "alignment_assertions": {
            "output_size_matches_source": [int(out_np.shape[1]), int(out_np.shape[0])] == [w, h],
            "alpha_zero_pixels": int(alpha_zero.sum()),
            "alpha_zero_diff_pixels": a0_diff_pixels,
            "alpha_zero_diff_bytes": a0_diff_bytes,
            "persisted_alpha_zero_diff_pixels": persisted_a0_diff_pixels,
            "persisted_alpha_zero_diff_bytes": persisted_a0_diff_bytes,
            "outside_crop_diff_pixels": outside_crop_diff_pixels,
            "outside_crop_diff_bytes": outside_crop_diff_bytes,
            "outside_crop_alpha_positive_pixels": int((alpha_full[outside_crop] > 0.0).sum()),
            "changed_pixels_total": changed_pixels,
            "changed_pixels_outside_selection": int(np.any(out_np[~geom["mask"]] != src_np[~geom["mask"]], axis=-1).sum()),
        },
        "seam": seam,
        "seam_tiles": tiles,
        "paths": {
            "crop_input": rel_out(crop_path),
            "generated_raw": rel_out(raw_path),
            "aligned_edit": rel_out(aligned_path),
            "aligned_edit_compensated": rel_out(compensated_path) if compensated_path else None,
            "stitched": rel_out(stitched_path),
            "alpha": rel_out(alpha_path),
        },
        "pid": pid,
    }
    print(
        f"    ok gen={gen_sec:.1f}s type={record['type']} raw={raw_size} "
        f"changed_px={changed_pixels} gradL_band={seam['gradL']['final_in_feather_band']['mean']} "
        f"gradL_nat={seam['gradL']['source_natural_ring']['mean']} "
        f"ratio={seam['gradL_ratio_vs_natural_ring']}",
        flush=True,
    )
    return result


# ---------- preview sheets ----------

def get_font(size):
    win_dir = os.environ.get("WINDIR") or os.environ.get("SystemRoot")
    candidates = ()
    if win_dir:
        candidates = (
            os.path.join(win_dir, "Fonts", "arial.ttf"),
            os.path.join(win_dir, "Fonts", "segoeui.ttf"),
        )
    for cand in candidates:
        try:
            return ImageFont.truetype(cand, size)
        except Exception:
            pass
    return ImageFont.load_default()


def fit_text(draw, text, font, max_width):
    if draw.textlength(text, font=font) <= max_width:
        return text
    ell = "..."
    while len(text) > 3 and draw.textlength(text + ell, font=font) > max_width:
        text = text[:-1]
    return text + ell


def build_overview_sheets(results):
    if not results:
        return []
    groups = {}
    for r in results:
        groups.setdefault(r["source"], []).append(r)
    written = []
    for source, items in groups.items():
        sw, sh = Image.open(SRC_DIR / source).size
        if sw > sh * 1.15:
            panel_h = 230
        elif sh > sw * 1.15:
            panel_h = 320
        else:
            panel_h = 260
        panel_w = int(round(panel_h * sw / float(sh)))
        chunk_size = 4
        for ci in range(0, len(items), chunk_size):
            chunk = items[ci:ci + chunk_size]
            head = 26
            gap = 8
            margin = 10
            sheet_w = margin * 2 + panel_w * 2 + gap
            sheet_h = margin * 2 + len(chunk) * (head + panel_h + gap)
            sheet = Image.new("RGB", (sheet_w, sheet_h), (24, 24, 28))
            draw = ImageDraw.Draw(sheet)
            f_title = get_font(12)
            f_tag = get_font(10)
            y = margin
            for r in chunk:
                title = f"{r['id']} | {r['label']} | R={r['geometry']['feather_radius']} crop={r['geometry']['crop_size'][0]}x{r['geometry']['crop_size'][1]}"
                title = fit_text(draw, title, f_title, sheet_w - margin * 2)
                draw.text((margin, y + 4), title, fill=(238, 238, 244), font=f_title)
                y += head
                src_panel = Image.open(SRC_DIR / source).convert("RGB").resize((panel_w, panel_h), Image.Resampling.LANCZOS)
                st_panel = Image.open(OUT_DIR / r["paths"]["stitched"]).convert("RGB").resize((panel_w, panel_h), Image.Resampling.LANCZOS)
                sheet.paste(src_panel, (margin, y))
                sheet.paste(st_panel, (margin + panel_w + gap, y))
                for tag, x in (("before", margin), ("after", margin + panel_w + gap)):
                    bb = draw.textbbox((0, 0), tag, font=f_tag)
                    draw.rectangle([x, y, x + (bb[2] - bb[0]) + 8, y + (bb[3] - bb[1]) + 6], fill=(15, 15, 18))
                    draw.text((x + 4, y + 2), tag, fill=(230, 230, 235), font=f_tag)
                y += panel_h + gap
            name = f"overview_{Path(source).stem}_{ci // chunk_size + 1}.png"
            out_path = PREVIEW_DIR / name
            sheet.save(out_path, format="PNG")
            written.append(rel_out(out_path))
            print("  preview:", out_path, flush=True)
    return written


def build_seam_sheets(results):
    cells = []
    for r in results:
        tiles = r.get("seam_tiles") or []
        if not tiles:
            continue
        code = r["id"].split("_")[0]
        label = r["label"].replace(" / ", "/")
        sides = " ".join(
            f"{t['side'][0].upper()}({t['boundary_point'][0]},{t['boundary_point'][1]})"
            for t in tiles[:2]
        )
        header = f"{code} {label} R={r['geometry']['feather_radius']} | {sides}"
        cells.append((header, r))
    written = []
    tile = 160
    header_h = 22
    gap = 8
    margin = 8
    cols = 3
    per_sheet = 9
    cell_w = tile * 2
    cell_h = header_h + tile
    for si in range(0, len(cells), per_sheet):
        chunk = cells[si:si + per_sheet]
        nrows = (len(chunk) + cols - 1) // cols
        sheet_w = margin * 2 + cols * cell_w + (cols - 1) * gap
        sheet_h = margin * 2 + nrows * (cell_h + gap) - gap
        sheet = Image.new("RGB", (sheet_w, sheet_h), (20, 20, 24))
        draw = ImageDraw.Draw(sheet)
        f_small = get_font(11)
        for i, (header, r) in enumerate(chunk):
            row, col = divmod(i, cols)
            x0 = margin + col * (cell_w + gap)
            y0 = margin + row * (cell_h + gap)
            draw.rectangle([x0, y0, x0 + cell_w - 1, y0 + header_h - 1], fill=(48, 48, 60))
            txt = fit_text(draw, header, f_small, cell_w - 8)
            draw.text((x0 + 4, y0 + 4), txt, fill=(240, 240, 246), font=f_small)
            for k, t in enumerate((r.get("seam_tiles") or [])[:2]):
                tile_img = Image.open(OUT_DIR / t["path"]).convert("RGB")
                sheet.paste(tile_img, (x0 + k * tile, y0 + header_h))
            draw.line([(x0 + tile, y0 + header_h), (x0 + tile, y0 + header_h + tile - 1)], fill=(80, 80, 92), width=1)
        name = f"seam_sheet_{si // per_sheet + 1}.png"
        out_path = PREVIEW_DIR / name
        sheet.save(out_path, format="PNG")
        written.append(rel_out(out_path))
        print("  preview:", out_path, flush=True)
    return written


# ---------- cleanup & metrics document ----------

def cleanup_remote(ctx, keep=False):
    info = {
        "attempted": not keep, "kept": bool(keep),
        "deleted_uploads": [], "deleted_temp_files": [], "removed_dirs": [], "errors": [],
    }
    if keep:
        return info
    nonce = ctx.get("nonce")
    input_dir = ctx.get("input_dir")
    if input_dir is not None and nonce:
        probe_parent = (input_dir / "image-studio-probe").resolve()
        probe_dir = (probe_parent / nonce).resolve()
        for up in ctx.get("uploaded_files", []):
            sub = str(up.get("subfolder", "")).replace("\\", "/").strip("/")
            name = str(up.get("name", ""))
            rel = f"{sub}/{name}".strip("/")
            expected_prefix = f"image-studio-probe/{nonce}/"
            if not rel.startswith(expected_prefix) or ".." in rel.split("/"):
                info["errors"].append(f"skip upload outside probe dir: {rel}")
                continue
            target = (input_dir / rel).resolve()
            try:
                target.relative_to(probe_dir)
            except Exception:
                info["errors"].append(f"skip upload outside probe dir: {target}")
                continue
            try:
                if target.exists() and target.is_file():
                    target.unlink()
                    info["deleted_uploads"].append(rel)
            except Exception as ex:
                info["errors"].append(f"delete upload {rel}: {ex}")
        for d in (probe_dir, probe_parent):
            try:
                if d.exists() and d.is_dir() and not any(d.iterdir()):
                    d.rmdir()
                    info["removed_dirs"].append(d.name)
            except Exception as ex:
                info["errors"].append(f"rmdir {d}: {ex}")
    temp_dir = ctx.get("temp_dir")
    if temp_dir is not None:
        temp_root = Path(temp_dir).resolve()
        for rec in ctx.get("temp_files_created", []):
            if rec.get("type") != "temp":
                continue
            filename = str(rec.get("filename", ""))
            subfolder = str(rec.get("subfolder", "")).replace("\\", "/").strip("/")
            if not filename:
                continue
            target = (temp_root / subfolder / filename).resolve() if subfolder else (temp_root / filename).resolve()
            try:
                target.relative_to(temp_root)
            except Exception:
                info["errors"].append(f"skip temp outside temp dir: {target}")
                continue
            try:
                if target.exists() and target.is_file():
                    target.unlink()
                    info["deleted_temp_files"].append(filename)
            except Exception as ex:
                info["errors"].append(f"delete temp {filename}: {ex}")
    return info


def build_metrics_document(ctx):
    results = ctx.get("results", [])
    before = set(ctx.get("temp_files_before", []))
    after_run = set(ctx.get("temp_files_after_run", []))
    after_clean = set(ctx.get("temp_files_after_cleanup", []))
    shared_before = set(ctx.get("shared_output_before", []))
    shared_after = set(ctx.get("shared_output_after", []))
    summary = {
        "selected_cases": len(ctx.get("selected", [])),
        "completed_cases": len([r for r in results if r.get("ok")]),
        "errors": ctx.get("errors", []),
        "all_output_size_matches_source": all(r["alignment_assertions"]["output_size_matches_source"] for r in results) if results else False,
        "all_crop_aligned_8": all(r["geometry"]["crop_aligned_8"] for r in results) if results else False,
        "all_alpha_zero_diff_zero": all(r["alignment_assertions"]["alpha_zero_diff_pixels"] == 0 and r["alignment_assertions"]["alpha_zero_diff_bytes"] == 0 for r in results) if results else False,
        "all_persisted_alpha_zero_diff_zero": all(r["alignment_assertions"]["persisted_alpha_zero_diff_pixels"] == 0 and r["alignment_assertions"]["persisted_alpha_zero_diff_bytes"] == 0 for r in results) if results else False,
        "all_preview_temp_retrieved": all(r["preview_temp_retrieved"] for r in results) if results else False,
        "all_raw_match_work_size": all(r["raw_matches_work_size"] for r in results) if results else False,
        "shared_output_new_files": sorted(shared_after - shared_before),
        "temp_files_new_before_cleanup": sorted(after_run - before),
        "temp_files_new_remaining_after_cleanup": sorted(after_clean - before),
    }
    return {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "out_dir": str(OUT_DIR),
        "backend": ctx.get("base_url"),
        "comfyui_version": ctx.get("backend_info", {}).get("version"),
        "model_info": ctx.get("model_info"),
        "params": {
            "align_step": ALIGN_STEP,
            "context_expand_ratio": CONTEXT_EXPAND,
            "point_window_fraction": POINT_WINDOW_FRACTION,
            "feather_formula": f"clamp(round(shortSide*{FEATHER_SCALE}), {FEATHER_MIN}, {FEATHER_MAX})",
            "feather_scale": FEATHER_SCALE,
            "feather_min": FEATHER_MIN,
            "feather_max": FEATHER_MAX,
            "compensation": COMPENSATION,
            "compensation_formula": (
                "delta = mean(Lab(aligned_edit) - Lab(crop_src)) over crop pixels with alpha==0; "
                "Lab(aligned_edit) -= delta for the whole crop block; then feather blend and byte-exact copy for alpha==0"
                if COMPENSATION == "background_ring"
                else None
            ),
            "alpha_formula": "inside mask: smoothstep((EDT_in - 1) / R), outside mask: 0",
            "megapixels": MEGAPIXELS,
            "resolution_steps": RESOLUTION_STEPS,
            "steps": STEPS,
            "cfg": CFG,
            "sampler": SAMPLER,
            "upscale_method": UPSCALE_METHOD,
            "downscale_method": "lanczos",
            "source_precision": "RGB uint8; alpha==0 pixels copied byte-exact from source",
            "seed_base": SEED_BASE,
        },
        "geometry_marker_test": ctx.get("geometry_marker_test"),
        "summary": summary,
        "comfy_dirs": {
            "comfy_root": str(ctx.get("comfy_root", "")),
            "input_dir": str(ctx.get("input_dir", "")),
            "output_dir": str(ctx.get("output_dir", "")),
            "temp_dir": str(ctx.get("temp_dir", "")),
            "nonce": ctx.get("nonce"),
        },
        "uploads": ctx.get("uploaded_files", []),
        "temp_files_created": ctx.get("temp_files_created", []),
        "nonstandard_outputs": ctx.get("nonstandard_outputs", []),
        "cleanup": ctx.get("cleanup"),
        "preview_sheets": ctx.get("preview_sheets", []),
        "cases": results,
    }


def write_metrics(ctx):
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    doc = build_metrics_document(ctx)
    tmp = METRICS_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, METRICS_PATH)


# ---------- main ----------

def parse_args():
    ap = argparse.ArgumentParser(description="Phase 0 Klein local edit probe")
    ap.add_argument("--base-url", default=DEFAULT_BASE)
    ap.add_argument("--only", default="", help="comma-separated case id prefixes, e.g. c01,g05")
    ap.add_argument("--timeout", type=float, default=300.0, help="per-case Comfy timeout seconds")
    ap.add_argument("--keep-remote", action="store_true", help="do not delete probe uploads/temp outputs")
    ap.add_argument("--skip-previews", action="store_true")
    ap.add_argument("--out-dir", default="", help="output directory; default experiments/out (keeps baseline)")
    ap.add_argument("--context-expand", type=float, default=0.25, help="context expand ratio for rect/polygon crops")
    ap.add_argument("--feather-scale", type=float, default=0.08, help="feather radius = clamp(round(shortSide*scale), min, max)")
    ap.add_argument("--feather-min", type=int, default=8)
    ap.add_argument("--feather-max", type=int, default=48)
    ap.add_argument(
        "--compensation", choices=["none", "background_ring"], default="none",
        help="background_ring: subtract mean Lab drift of alpha==0 crop pixels from the whole generated block",
    )
    return ap.parse_args()


def main():
    global OUT_DIR, CASES_DIR, PREVIEW_DIR, METRICS_PATH
    global CONTEXT_EXPAND, FEATHER_SCALE, FEATHER_MIN, FEATHER_MAX, COMPENSATION
    args = parse_args()
    OUT_DIR = Path(args.out_dir).resolve() if args.out_dir else BASE_OUT_DIR
    CASES_DIR = OUT_DIR / "cases"
    PREVIEW_DIR = OUT_DIR / "preview"
    METRICS_PATH = OUT_DIR / "metrics.json"
    CONTEXT_EXPAND = float(args.context_expand)
    FEATHER_SCALE = float(args.feather_scale)
    FEATHER_MIN = int(args.feather_min)
    FEATHER_MAX = int(args.feather_max)
    COMPENSATION = args.compensation
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    CASES_DIR.mkdir(parents=True, exist_ok=True)
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    tokens = [t.strip() for t in args.only.split(",") if t.strip()]
    if tokens:
        selected = [(i, c) for i, c in enumerate(CASES) if any(c["id"].startswith(t) for t in tokens)]
        if not selected:
            print("no cases matched --only", args.only, flush=True)
            return 2
    else:
        selected = list(enumerate(CASES))

    ctx = {
        "base_url": args.base_url, "selected": selected, "nonce": uuid.uuid4().hex[:12],
        "results": [], "errors": [], "uploaded_files": [], "temp_files_created": [],
        "nonstandard_outputs": [], "preview_sheets": [],
    }
    rc = 0
    try:
        backend = inspect_backend(args.base_url)
        ctx.update(backend)
        ctx["backend_info"] = {"version": backend["version"], "argv": backend["argv"]}
        ctx["model_info"] = probe_model_info(args.base_url)
        print(
            f"backend {backend['version']} base={args.base_url} model={ctx['model_info']['model']} "
            f"nonce={ctx['nonce']}",
            flush=True,
        )
        print(f"  input_dir={backend['input_dir']} temp_dir={backend['temp_dir']} output_dir={backend['output_dir']}", flush=True)
        print(
            f"params expand={CONTEXT_EXPAND} feather=clamp(round(shortSide*{FEATHER_SCALE}), {FEATHER_MIN}, {FEATHER_MAX}) "
            f"compensation={COMPENSATION} out_dir={OUT_DIR}",
            flush=True,
        )
        ctx["geometry_marker_test"] = geometry_marker_tests()
        print("geometry marker test:", json.dumps({
            "max_direct_paste_error_px": ctx["geometry_marker_test"]["max_direct_paste_error_px"],
            "max_resize_roundtrip_error_px": ctx["geometry_marker_test"]["max_resize_roundtrip_error_px"],
        }), flush=True)
        ctx["temp_files_before"] = list_files(backend["temp_dir"])
        ctx["shared_output_before"] = list_files(backend["output_dir"])
        write_metrics(ctx)

        for pos, (idx, case) in enumerate(selected, 1):
            print(f"[{pos}/{len(selected)}] {case['id']} source={case['source']}", flush=True)
            try:
                result = process_case(case, idx, args, ctx)
                ctx["results"].append(result)
                write_metrics(ctx)
            except Exception as ex:
                ctx["errors"].append({"id": case["id"], "error": str(ex)})
                write_metrics(ctx)
                print(f"    FAILED {case['id']}: {ex}", flush=True)
                traceback.print_exc()
                raise
        ctx["temp_files_after_run"] = list_files(backend["temp_dir"])
        if not args.skip_previews:
            ctx["preview_sheets"] = build_overview_sheets(ctx["results"]) + build_seam_sheets(ctx["results"])
        ctx["shared_output_after"] = list_files(backend["output_dir"])
    except Exception:
        rc = 1
        if ctx.get("temp_dir"):
            try:
                ctx["temp_files_after_run"] = list_files(ctx["temp_dir"])
            except Exception:
                pass
        try:
            ctx["shared_output_after"] = list_files(ctx["output_dir"]) if ctx.get("output_dir") else []
        except Exception:
            pass
    finally:
        try:
            ctx["cleanup"] = cleanup_remote(ctx, args.keep_remote)
        except Exception as ex:
            ctx["cleanup"] = {"attempted": not args.keep_remote, "errors": [f"cleanup crashed: {ex}"]}
        if ctx.get("temp_dir"):
            try:
                ctx["temp_files_after_cleanup"] = list_files(ctx["temp_dir"])
            except Exception:
                pass
        try:
            write_metrics(ctx)
        except Exception:
            traceback.print_exc()

    doc = build_metrics_document(ctx)
    print("=== SUMMARY ===", flush=True)
    print(json.dumps(doc["summary"], ensure_ascii=False, indent=2), flush=True)
    print("cleanup:", json.dumps(ctx.get("cleanup"), ensure_ascii=False), flush=True)
    print("metrics:", str(METRICS_PATH), flush=True)
    if rc == 0:
        if not doc["summary"]["all_output_size_matches_source"] or not doc["summary"]["all_crop_aligned_8"]:
            rc = 2
        if not doc["summary"]["all_alpha_zero_diff_zero"] or not doc["summary"]["all_persisted_alpha_zero_diff_zero"]:
            rc = 2
        if not doc["summary"]["all_preview_temp_retrieved"] or not doc["summary"]["all_raw_match_work_size"]:
            rc = 2
        if doc["summary"]["shared_output_new_files"]:
            rc = 2
        if ctx.get("temp_dir") and doc["summary"]["temp_files_new_remaining_after_cleanup"]:
            rc = 2
    return rc


if __name__ == "__main__":
    sys.exit(main())
