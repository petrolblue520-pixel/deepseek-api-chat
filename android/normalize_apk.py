"""把 aapt2 生成的 APK 条目名里的反斜杠改成 /，并保留每个条目的压缩方式。

Windows 上 aapt2 会把 assets 写成 assets\\www\\...；Android 的 AssetManager 按 / 查找，
所以必须规范化。resources.arsc 必须保持 stored（不压缩），否则 Android 11+ 安装会失败。
"""
import sys
import zipfile


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: normalize_apk.py <input.apk> <output.apk>")
        return 2
    source, destination = sys.argv[1], sys.argv[2]
    with zipfile.ZipFile(source) as zin, zipfile.ZipFile(
        destination, "w", zipfile.ZIP_DEFLATED
    ) as zout:
        for info in zin.infolist():
            name = info.filename.replace("\\", "/")
            if name.endswith("/"):
                continue
            data = zin.read(info)
            entry = zipfile.ZipInfo(name, date_time=info.date_time)
            entry.external_attr = info.external_attr
            entry.internal_attr = info.internal_attr
            entry.create_system = info.create_system
            # 原样保留压缩方式：aapt2 的 resources.arsc 是 ZIP_STORED
            entry.compress_type = info.compress_type
            zout.writestr(entry, data)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
