#!/usr/bin/env python3
"""Generate crisp, anti-aliased PWA PNG icons using only Python stdlib (zlib + struct)."""

from __future__ import annotations

import math
import os
import struct
import zlib
from pathlib import Path

OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "icons"


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else hi if v > hi else v


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    t = clamp((x - edge0) / (edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)


def sdf_rounded_box(px: float, py: float, cx: float, cy: float, hx: float, hy: float, r: float) -> float:
    dx = abs(px - cx) - hx + r
    dy = abs(py - cy) - hy + r
    outside = math.hypot(max(dx, 0.0), max(dy, 0.0))
    inside = min(max(dx, dy), 0.0)
    return outside + inside - r


def sdf_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    pax, pay = px - ax, py - ay
    bax, bay = bx - ax, by - ay
    denom = bax * bax + bay * bay
    h = clamp((pax * bax + pay * bay) / denom) if denom > 0 else 0.0
    return math.hypot(pax - bax * h, pay - bay * h)


def blend(dst: tuple[float, float, float, float], src: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    sr, sg, sb, sa = src
    dr, dg, db, da = dst
    out_a = sa + da * (1.0 - sa)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    r = (sr * sa + dr * da * (1.0 - sa)) / out_a
    g = (sg * sa + dg * da * (1.0 - sa)) / out_a
    b = (sb * sa + db * da * (1.0 - sa)) / out_a
    return (r, g, b, out_a)


def write_png(path: Path, width: int, height: int, rgba_bytes: bytes) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", crc)

    raw_rows = bytearray()
    stride = width * 4
    for y in range(height):
        raw_rows.append(0)  # filter type 0 (None)
        raw_rows.extend(rgba_bytes[y * stride : (y + 1) * stride])

    ihdr = struct.pack("!IIBBBBB", width, height, 8, 6, 0, 0, 0)  # 8-bit RGBA
    idat = zlib.compress(bytes(raw_rows), level=9)

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)


def render_icon(size: int, maskable: bool) -> bytes:
    buf = bytearray(size * size * 4)
    aa = 1.5 / size

    # Palette (0..1 floats)
    bg_dark = (11 / 255, 17 / 255, 32 / 255)      # #0b1120
    bg_mid = (15 / 255, 29 / 255, 48 / 255)       # #0f1d30
    teal_bright = (45 / 255, 212 / 255, 191 / 255)  # #2dd4bf
    teal_main = (20 / 255, 184 / 255, 166 / 255)    # #14b8a6
    teal_deep = (15 / 255, 118 / 255, 110 / 255)    # #0f766e

    # Scale emblem down for maskable safe zone (inner 66%–80%)
    scale = 0.62 if maskable else 0.78
    stroke = 0.068 * scale

    for y in range(size):
        py = (y + 0.5) / size
        for x in range(size):
            px = (x + 0.5) / size

            # Subtle vertical + radial gradient background
            grad_t = clamp((py * 0.75 + px * 0.25))
            base_r = bg_dark[0] * (1.0 - grad_t) + bg_mid[0] * grad_t
            base_g = bg_dark[1] * (1.0 - grad_t) + bg_mid[1] * grad_t
            base_b = bg_dark[2] * (1.0 - grad_t) + bg_mid[2] * grad_t

            # Outer container shape
            if maskable:
                bg_alpha = 1.0
                edge_highlight = 0.0
            else:
                d_box = sdf_rounded_box(px, py, 0.5, 0.5, 0.46, 0.46, 0.19)
                bg_alpha = 1.0 - smoothstep(-aa, aa, d_box)
                # Subtle inner bezel stroke
                d_ring = abs(d_box + 0.008) - 0.006
                edge_highlight = (1.0 - smoothstep(-aa, aa, d_ring)) * 0.28

            color = (base_r, base_g, base_b, bg_alpha)

            # Soft teal radial glow behind emblem
            dist_glow = math.hypot(px - 0.5, py - 0.47)
            glow_a = math.exp(-(dist_glow * dist_glow) / (0.095 if not maskable else 0.075)) * 0.34 * bg_alpha
            color = blend(color, (teal_main[0], teal_main[1], teal_main[2], glow_a))

            if edge_highlight > 0.0:
                color = blend(color, (teal_bright[0], teal_bright[1], teal_bright[2], edge_highlight))

            # Subtle circular badge plate inside icon
            badge_r = 0.39 * scale
            d_badge = math.hypot(px - 0.5, py - 0.5) - badge_r
            badge_a = (1.0 - smoothstep(-aa, aa, d_badge)) * 0.14 * bg_alpha
            color = blend(color, (teal_deep[0], teal_deep[1], teal_deep[2], badge_a))
            d_badge_ring = abs(d_badge) - 0.009 * scale
            badge_ring_a = (1.0 - smoothstep(-aa, aa, d_badge_ring)) * 0.45 * bg_alpha
            color = blend(color, (teal_main[0], teal_main[1], teal_main[2], badge_ring_a))

            # Download arrow emblem in normalized coords around (0.5, 0.5)
            # Vertical shaft
            d_shaft = sdf_segment(
                px, py,
                0.5, 0.5 - 0.24 * scale,
                0.5, 0.5 + 0.07 * scale,
            ) - stroke * 0.52

            # Chevron head
            d_left = sdf_segment(
                px, py,
                0.5 - 0.155 * scale, 0.5 - 0.03 * scale,
                0.5, 0.5 + 0.115 * scale,
            ) - stroke * 0.52
            d_right = sdf_segment(
                px, py,
                0.5 + 0.155 * scale, 0.5 - 0.03 * scale,
                0.5, 0.5 + 0.115 * scale,
            ) - stroke * 0.52

            # Bottom tray bar (rounded horizontal pill)
            d_tray = sdf_segment(
                px, py,
                0.5 - 0.205 * scale, 0.5 + 0.23 * scale,
                0.5 + 0.205 * scale, 0.5 + 0.23 * scale,
            ) - stroke * 0.46

            # Small tray side lips
            d_lip_l = sdf_segment(
                px, py,
                0.5 - 0.205 * scale, 0.5 + 0.155 * scale,
                0.5 - 0.205 * scale, 0.5 + 0.23 * scale,
            ) - stroke * 0.42
            d_lip_r = sdf_segment(
                px, py,
                0.5 + 0.205 * scale, 0.5 + 0.155 * scale,
                0.5 + 0.205 * scale, 0.5 + 0.23 * scale,
            ) - stroke * 0.42

            d_arrow = min(d_shaft, d_left, d_right)
            d_tray_all = min(d_tray, d_lip_l, d_lip_r)

            arrow_a = (1.0 - smoothstep(-aa, aa, d_arrow)) * bg_alpha
            tray_a = (1.0 - smoothstep(-aa, aa, d_tray_all)) * bg_alpha

            # Gradient across arrow from bright teal top to rich teal bottom
            arrow_t = clamp((py - (0.5 - 0.24 * scale)) / (0.36 * scale))
            ar = teal_bright[0] * (1.0 - arrow_t) + teal_main[0] * arrow_t
            ag = teal_bright[1] * (1.0 - arrow_t) + teal_main[1] * arrow_t
            ab = teal_bright[2] * (1.0 - arrow_t) + teal_main[2] * arrow_t

            if tray_a > 0.0:
                color = blend(color, (226 / 255, 232 / 255, 240 / 255, tray_a * 0.92))
            if arrow_a > 0.0:
                color = blend(color, (ar, ag, ab, arrow_a))

            idx = (y * size + x) * 4
            buf[idx] = int(round(clamp(color[0]) * 255))
            buf[idx + 1] = int(round(clamp(color[1]) * 255))
            buf[idx + 2] = int(round(clamp(color[2]) * 255))
            buf[idx + 3] = int(round(clamp(color[3]) * 255))

    return bytes(buf)


def main() -> None:
    specs = [
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-192.png", 192, True),
        ("icon-maskable-512.png", 512, True),
    ]
    for filename, size, maskable in specs:
        data = render_icon(size, maskable)
        out_path = OUT_DIR / filename
        write_png(out_path, size, size, data)
        print(f"Generated {out_path} ({os.path.getsize(out_path)} bytes)")


if __name__ == "__main__":
    main()
