#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""图像像素操作执行器（由插件 Host 以 ComfyUI venv Python 调用，仅用 Pillow/numpy/scipy）。

输入：argv[1] 为 JSON 请求字符串（或 "-" 表示从 stdin 读取）。
输出：stdout 一行 JSON {"ok": true, "result": {...}} 或 {"ok": false, "error": {...}}。
算法与 experiments/klein_local_edit_probe.py 的 Phase 0 实测定型实现保持一致。
"""
import json
import math
import os
import sys

try:
    import numpy as np
    from PIL import Image, ImageDraw
except Exception as _exc:  # pragma: no cover - 仅环境缺失时触发
    np = None
    Image = None
    ImageDraw = None
    _IMPORT_ERROR = _exc
else:
    _IMPORT_ERROR = None

try:
    from scipy import ndimage
except Exception:  # pragma: no cover
    ndimage = None


def emit(payload, code=0):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))
    sys.stdout.flush()
    raise SystemExit(code)


def fail(code, message):
    emit({"ok": False, "error": {"code": code, "message": message}}, 1)


def op_inspect(req):
    with Image.open(req["path"]) as im:
        return {"width": int(im.width), "height": int(im.height), "format": str(im.format or "")}


def op_thumb(req):
    src = req["input"]
    dst = req["output"]
    target = int(req.get("width", 256))
    if target < 16:
        target = 16
    with Image.open(src) as im:
        im.load()
        img = im.convert("RGB")
    if img.width > target:
        new_h = max(1, int(math.floor(img.height * target / img.width + 0.5)))
        img = img.resize((target, new_h), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    tmp = dst + ".tmp"
    img.save(tmp, format="WEBP", quality=82, method=4)
    os.replace(tmp, dst)
    return {"width": int(img.width), "height": int(img.height), "bytes": int(os.path.getsize(dst))}


def op_crop(req):
    src = req["input"]
    dst = req["output"]
    rect = req["cropRect"]
    with Image.open(src) as im:
        im.load()
        img = im.convert("RGB")
    w, h = img.size
    x0, y0, x1, y1 = [int(rect[k]) for k in ("x0", "y0", "x1", "y1")]
    x0 = max(0, min(w, x0))
    x1 = max(0, min(w, x1))
    y0 = max(0, min(h, y0))
    y1 = max(0, min(h, y1))
    if x1 <= x0 or y1 <= y0:
        raise ValueError("empty crop rect")
    crop = img.crop((x0, y0, x1, y1))
    os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
    tmp = dst + ".tmp"
    crop.save(tmp, format="PNG")
    os.replace(tmp, dst)
    return {"width": int(crop.width), "height": int(crop.height)}


def _alpha_for_mask(mask, radius):
    dist_in = ndimage.distance_transform_edt(mask).astype(np.float32)
    t = np.clip((dist_in - 1.0) / float(max(int(radius), 1)), 0.0, 1.0)
    alpha = t * t * (3.0 - 2.0 * t)
    alpha[~mask] = 0.0
    return alpha


def op_stitch(req):
    if ndimage is None:
        raise RuntimeError("scipy unavailable")
    src_path = req["source"]
    gen_path = req["generated"]
    out_path = req["output"]
    rect = req["cropRect"]
    sel = req["selection"]
    radius = int(req.get("featherRadius", 0))
    with Image.open(src_path) as im:
        im.load()
        src_img = im.convert("RGB")
    src_np = np.asarray(src_img).astype(np.uint8).copy()
    h, w = int(src_np.shape[0]), int(src_np.shape[1])
    cx0, cy0, cx1, cy1 = [int(rect[k]) for k in ("x0", "y0", "x1", "y1")]
    cx0 = max(0, min(w, cx0))
    cx1 = max(0, min(w, cx1))
    cy0 = max(0, min(h, cy0))
    cy1 = max(0, min(h, cy1))
    if cx1 <= cx0 or cy1 <= cy0:
        raise ValueError("empty crop rect")
    cw, ch = cx1 - cx0, cy1 - cy0
    with Image.open(gen_path) as gim:
        gim.load()
        raw_img = gim.convert("RGB")
    raw_size = [int(raw_img.width), int(raw_img.height)]
    if raw_img.size == (cw, ch):
        aligned_img = raw_img
    else:
        aligned_img = raw_img.resize((cw, ch), Image.Resampling.LANCZOS)
    aligned_np = np.asarray(aligned_img).astype(np.uint8).copy()
    kind = sel.get("kind")
    mask_full = np.zeros((h, w), dtype=bool)
    if kind == "point":
        # 点选：有效选区即整个裁切窗口，向窗口边缘内羽化。
        mask_full[cy0:cy1, cx0:cx1] = True
    elif kind == "rect":
        r = sel.get("rect") or {}
        rx0 = max(0, min(w, int(r.get("x0", 0))))
        rx1 = max(0, min(w, int(r.get("x1", 0))))
        ry0 = max(0, min(h, int(r.get("y0", 0))))
        ry1 = max(0, min(h, int(r.get("y1", 0))))
        if rx1 <= rx0 or ry1 <= ry0:
            raise ValueError("empty rect selection")
        mask_full[ry0:ry1, rx0:rx1] = True
    elif kind == "polygon":
        pts = sel.get("points") or []
        if len(pts) < 3:
            raise ValueError("polygon requires >= 3 points")
        canvas = Image.new("L", (w, h), 0)
        ImageDraw.Draw(canvas).polygon([(int(p["x"]), int(p["y"])) for p in pts], fill=255)
        mask_full = np.asarray(canvas) > 0
    else:
        raise ValueError("unsupported selection kind")
    mask_crop = mask_full[cy0:cy1, cx0:cx1]
    if not bool(mask_crop.any()):
        raise ValueError("selection outside crop")
    alpha_crop = _alpha_for_mask(mask_crop, radius)
    crop_src_np = src_np[cy0:cy1, cx0:cx1].copy()
    src_f = crop_src_np.astype(np.float32)
    edit_f = aligned_np.astype(np.float32)
    a3 = alpha_crop[..., None]
    blended = np.floor(src_f * (1.0 - a3) + edit_f * a3 + 0.5)
    blended = np.clip(blended, 0.0, 255.0).astype(np.uint8)
    zero_crop = alpha_crop == 0.0
    blended[zero_crop] = crop_src_np[zero_crop]
    out_np = src_np.copy()
    out_np[cy0:cy1, cx0:cx1] = blended
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    tmp = out_path + ".tmp"
    Image.fromarray(out_np, "RGB").save(tmp, format="PNG")
    os.replace(tmp, out_path)
    reloaded = np.asarray(Image.open(out_path).convert("RGB")).astype(np.uint8)
    if not np.array_equal(reloaded, out_np):
        raise AssertionError("stitched PNG roundtrip changed pixels")
    full_alpha_zero = np.ones((h, w), dtype=bool)
    full_alpha_zero[cy0:cy1, cx0:cx1] = zero_crop
    a0_diff_pixels = int(np.any(out_np[full_alpha_zero] != src_np[full_alpha_zero], axis=-1).sum())
    outside = np.ones((h, w), dtype=bool)
    outside[cy0:cy1, cx0:cx1] = False
    outside_diff = int(np.any(out_np[outside] != src_np[outside], axis=-1).sum())
    changed = int(np.any(out_np != src_np, axis=-1).sum())
    return {
        "width": w,
        "height": h,
        "rawWidth": raw_size[0],
        "rawHeight": raw_size[1],
        "cropWidth": int(cw),
        "cropHeight": int(ch),
        "featherRadius": int(radius),
        "alphaZeroPixels": int(full_alpha_zero.sum()),
        "alphaZeroDiffPixels": a0_diff_pixels,
        "outsideCropDiffPixels": outside_diff,
        "changedPixels": changed,
    }


def op_validate_mask(req):
    path = req["path"]
    min_pixels = int(req.get("minPixels", 16))
    min_side = int(req.get("minSide", 8))
    with Image.open(path) as im:
        im.load()
        size = [int(im.width), int(im.height)]
        gray = im.convert("L")
    arr = np.asarray(gray)
    white = arr > 127
    count = int(white.sum())
    if count == 0:
        return {
            "width": size[0],
            "height": size[1],
            "whitePixels": 0,
            "empty": True,
            "tooSmall": True,
            "bbox": None,
        }
    ys, xs = np.nonzero(white)
    bbox = {
        "x0": int(xs.min()),
        "y0": int(ys.min()),
        "x1": int(xs.max()) + 1,
        "y1": int(ys.max()) + 1,
    }
    bw = bbox["x1"] - bbox["x0"]
    bh = bbox["y1"] - bbox["y0"]
    too_small = count < min_pixels or bw < min_side or bh < min_side
    return {
        "width": size[0],
        "height": size[1],
        "whitePixels": count,
        "empty": False,
        "tooSmall": bool(too_small),
        "bbox": bbox,
    }


OPS = {
    "inspect": op_inspect,
    "thumb": op_thumb,
    "crop": op_crop,
    "stitch": op_stitch,
    "validate_mask": op_validate_mask,
}


def main():
    raw = sys.argv[1] if len(sys.argv) > 1 else "-"
    if raw == "-" or raw == "":
        raw = sys.stdin.read()
    try:
        req = json.loads(raw)
    except Exception:
        fail("IMAGE_OPS_FAILED", "request is not valid json")
    if not isinstance(req, dict):
        fail("IMAGE_OPS_FAILED", "request must be an object")
    if _IMPORT_ERROR is not None or Image is None or np is None:
        fail("IMAGE_OPS_FAILED", "python image libraries unavailable: " + type(_IMPORT_ERROR).__name__)
    fn = OPS.get(req.get("op"))
    if fn is None:
        fail("IMAGE_OPS_FAILED", "unsupported op")
    try:
        result = fn(req)
    except SystemExit:
        raise
    except Exception as exc:
        fail("IMAGE_OPS_FAILED", type(exc).__name__ + ": " + str(exc)[:300])
    emit({"ok": True, "result": result}, 0)


if __name__ == "__main__":
    main()
