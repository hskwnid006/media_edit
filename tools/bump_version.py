#!/usr/bin/env python3
"""更新網站的版本號（每次改網站、上傳前執行一次）。

會改三個地方，讓開著的網站知道有新版、換掉舊的暫存：
- index.html 的 <meta name="app-version">
- sw.js 的 CACHE 名稱（離線用的暫存）
- version.json（網站會定期檢查它）

用法：python3 tools/bump_version.py
"""
import json
import re
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

root = Path(__file__).resolve().parent.parent
version = datetime.now(ZoneInfo("Asia/Taipei")).strftime("%Y%m%d-%H%M%S")

index = root / "index.html"
html = index.read_text(encoding="utf-8")
html, n = re.subn(r'(<meta name="app-version" content=")[^"]*(")', rf"\g<1>{version}\2", html)
assert n == 1, "index.html 找不到 app-version"
index.write_text(html, encoding="utf-8")

sw = root / "sw.js"
js, n = re.subn(r"const CACHE = '[^']*';", f"const CACHE = 'watermark-{version}';", sw.read_text(encoding="utf-8"))
assert n == 1, "sw.js 找不到 CACHE"
sw.write_text(js, encoding="utf-8")

(root / "version.json").write_text(json.dumps({"version": version}) + "\n", encoding="utf-8")
print("版本號：", version)
