"""
APK 交付校验（一次性校验脚本，不属于交付物）。1.5 版扩充：
  1) assets/www 与 official-chat-demo/dist **逐字节一致**（每个文件 sha256 相等、条目数相等）
     —— 这是「APK 缺的网页版功能都补上了」最强的一条证据，比 grep 关键字硬。
  2) 特性闸：包内 JS/CSS 里必须找得到本轮补齐的几件事各自的稳定标记（只为让人读得懂，
     真正的口径是第 1 条的逐字节一致）。
  3) 由 aapt2 解析打包后的清单，对比 versionName 和 versionCode。
用法：python apk-verify.py [versionName] [versionCode]
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
import sys
import zipfile

ROOT = r"E:\work111\_________computer\code\deepseek手机版api版"
APK = os.path.join(ROOT, "android", "DeepSeek-API.apk")
DIST = os.path.join(ROOT, "official-chat-demo", "dist")

want_name = sys.argv[1] if len(sys.argv) > 1 else "1.5"
want_code = sys.argv[2] if len(sys.argv) > 2 else "7"

checks = []


def add(name, ok, detail):
    checks.append({"name": name, "ok": bool(ok), "detail": detail})


with open(APK, "rb") as handle:
    raw = handle.read()

with zipfile.ZipFile(APK) as archive:
    names = archive.namelist()

    BACKSLASH = chr(92)
    backslash = [n for n in names if BACKSLASH in n]
    add("ZIP 条目不含反斜杠", not backslash, f"含反斜杠条目 = {len(backslash)} {backslash[:5]}")

    arsc = archive.getinfo("resources.arsc")
    add("resources.arsc 为 stored", arsc.compress_type == zipfile.ZIP_STORED,
        f"compress_type = {arsc.compress_type}（0=stored）")

    add("assets/www/index.html 在包内", "assets/www/index.html" in names, "assets/www/index.html")

    index_html = archive.read("assets/www/index.html").decode("utf-8", "replace")
    referenced = sorted(set(re.findall(r"main\.[0-9a-f]+\.(?:js|css)", index_html)))
    missing = [n for n in referenced
               if f"assets/www/static/js/{n}" not in names and f"assets/www/static/css/{n}" not in names]
    add("index.html 引用的产物都在包内", bool(referenced) and not missing,
        f"引用 = {referenced}；缺失 = {missing}")

    main_js = [n for n in names if re.fullmatch(r"assets/www/static/js/main\.[0-9a-f]+\.js", n)]
    main_css = [n for n in names if re.fullmatch(r"assets/www/static/css/main\.[0-9a-f]+\.css", n)]
    add("主 JS 产物存在且唯一", len(main_js) == 1, f"{main_js}")
    add("主 CSS 产物存在且唯一", len(main_css) == 1, f"{main_css}")

    dex = archive.read("classes.dex") if "classes.dex" in names else b""
    add("classes.dex 在包内", "classes.dex" in names, f"bytes = {len(dex)}")
    for cls in ("MainActivity", "PhotoProvider", "LocalServer"):
        add(f"classes.dex 含 {cls}", cls.encode() in dex, cls)

    # ---- 1) assets/www 与 dist 逐字节一致：功能差异的最终口径 ----
    dist_files = {}
    for base, _dirs, files in os.walk(DIST):
        for f in files:
            full = os.path.join(base, f)
            rel = os.path.relpath(full, DIST).replace(os.sep, "/")
            with open(full, "rb") as handle:
                dist_files["assets/www/" + rel] = hashlib.sha256(handle.read()).hexdigest()

    asset_names = [n for n in names if n.startswith("assets/www/") and not n.endswith("/")]
    add("www 条目数 = dist 文件数", len(asset_names) == len(dist_files),
        f"包内 = {len(asset_names)}；dist = {len(dist_files)}")

    byte_diff, only_in_apk = [], []
    dist_set = set(dist_files)
    for name in asset_names:
        if name not in dist_set:
            only_in_apk.append(name)
            continue
        if hashlib.sha256(archive.read(name)).hexdigest() != dist_files[name]:
            byte_diff.append(name)
    add("每个 www 条目与 dist 逐字节一致", not byte_diff, f"不一致 = {len(byte_diff)} {byte_diff[:6]}")
    add("包内没有 dist 之外的残留 www 条目", not only_in_apk, f"残留 = {len(only_in_apk)} {only_in_apk[:6]}")

    # ---- 2) 特性闸（人可读的确认；口径仍是上面那条逐字节一致）----
    blob_js = b"".join(archive.read(n) for n in main_js)
    blob_css = b"".join(archive.read(n) for n in main_css)
    async_names = [n for n in names if re.fullmatch(r"assets/www/static/js/async/[^/]+\.js", n)]
    blob_all = blob_js + b"".join(archive.read(n) for n in async_names)
    features = [
        ("拍照裁剪旋转编辑器", b"data-photo-editor", blob_js),
        ("思考提示钉顶（sticky + top:0）", b"position:sticky;top:0", blob_css),
        ("长对话性能·行布局隔离", b"contain:layout", blob_css),
        ("PDF 整页转图（在懒加载分块里）", b"[pdf-pages]", blob_all),
        ("粘贴转附件", "粘贴原文至输入框".encode(), blob_js),
    ]
    for label, needle, target in features:
        add("特性在包内：" + label, needle in target,
            f"标记 = {needle!r}；主 JS {len(blob_js)} B，异步分块 {len(async_names)} 个")

    big_async = [n for n in async_names if archive.getinfo(n).file_size > 500_000]
    add("异步分块齐备（含 >500KB 的懒加载大件）", len(async_names) > 50 and bool(big_async),
        f"分块 = {len(async_names)} 个；大件 = {[os.path.basename(n) for n in big_async]}")

    sdk = Path(os.environ.get("ANDROID_SDK_ROOT") or os.environ.get("ANDROID_HOME") or r"E:\SDK_addedbymyself")
    aapt = shutil.which("aapt2")
    if not aapt:
        candidates = list((sdk / "build-tools").glob("*/aapt2.exe"))
        aapt = str(max(candidates, key=lambda p: tuple(map(int, re.findall(r"\d+", p.parent.name)))))
    package = subprocess.check_output([aapt, "dump", "badging", APK]).decode("utf-8", "replace").splitlines()[0]
    attrs = dict(re.findall(r"(\w+)='([^']*)'", package))
    for field, expected in (("versionName", want_name), ("versionCode", want_code)):
        add(f"{field} 与清单一致", attrs.get(field) == expected, f"期望 {expected}，实际 {attrs.get(field)}")
    assets_count = len(asset_names)

add("ZIP 条目总数 > 50", len(names) > 50, f"条目数 = {len(names)}，assets/www 下 = {assets_count}")
add("APK 体积 < 8MB（1.5 起含 pdfjs 懒加载大件）", len(raw) < 8 * 1024 * 1024,
    f"{len(raw)} 字节 = {round(len(raw) / 1048576, 2)} MB")

failed = [c["name"] for c in checks if not c["ok"]]
print(json.dumps({
    "apk": APK,
    "sizeBytes": len(raw),
    "sizeMB": round(len(raw) / 1048576, 2),
    "sha256": hashlib.sha256(raw).hexdigest(),
    "expectVersion": {"versionName": want_name, "versionCode": want_code},
    "checks": checks,
}, ensure_ascii=False, indent=2))
print("\nRESULT ok" if not failed else "\nRESULT fail:" + ",".join(failed))
sys.exit(0 if not failed else 1)
