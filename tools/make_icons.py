#!/usr/bin/env python3
"""產生主畫面圖示（深海藍底、白色相框＋一行字），只用 Python 內建模組。

用法：python3 tools/make_icons.py
"""
import struct
import zlib
from pathlib import Path

BG = (20, 70, 159)      # 深海藍 #14469f
FG = (255, 255, 255)


def rrect(u, v, x0, y0, x1, y1, r):
    if u < x0 or u > x1 or v < y0 or v > y1:
        return False
    cx = min(max(u, x0 + r), x1 - r)
    cy = min(max(v, y0 + r), y1 - r)
    return (u - cx) ** 2 + (v - cy) ** 2 <= r * r


def tri(u, v, a, b, c):
    def s(p, q, r):
        return (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1])
    d1, d2, d3 = s((u, v), a, b), s((u, v), b, c), s((u, v), c, a)
    neg = d1 < 0 or d2 < 0 or d3 < 0
    pos = d1 > 0 or d2 > 0 or d3 > 0
    return not (neg and pos)


W = 0.045  # 相框線條粗細


def inside(u, v):
    # 相框（外框減內框）
    if rrect(u, v, 0.17, 0.21, 0.83, 0.79, 0.075) and not rrect(u, v, 0.17 + W, 0.21 + W, 0.83 - W, 0.79 - W, 0.035):
        return True
    inner_bottom = 0.79 - W
    # 太陽
    if (u - 0.335) ** 2 + (v - 0.365) ** 2 <= 0.048 ** 2:
        return True
    # 兩座山（左下）
    if v <= inner_bottom and (tri(u, v, (0.22, 0.76), (0.37, 0.52), (0.52, 0.76)) or tri(u, v, (0.41, 0.76), (0.50, 0.62), (0.59, 0.76))):
        return True
    # 右下角一行字（浮水印）
    if rrect(u, v, 0.585, 0.655, 0.765, 0.70, 0.0225):
        return True
    return False


def png(path, size, ss=4):
    rows = []
    n = size * ss
    for y in range(size):
        row = bytearray(b'\x00')
        for x in range(size):
            hit = 0
            for sy in range(ss):
                v = (y * ss + sy + 0.5) / n
                for sx in range(ss):
                    if inside((x * ss + sx + 0.5) / n, v):
                        hit += 1
            a = hit / (ss * ss)
            row += bytes(round(BG[i] * (1 - a) + FG[i] * a) for i in range(3))
        rows.append(bytes(row))
    raw = b''.join(rows)

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


root = Path(__file__).resolve().parent.parent
for s in (180, 192, 512):
    png(root / f'app-icon-{s}.png', s)
print('圖示完成')
