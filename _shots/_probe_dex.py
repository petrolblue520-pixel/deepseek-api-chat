import zipfile, hashlib
p = r"E:\work111\_________computer\code\deepseek手机版api版\android\DeepSeek-API.apk"
z = zipfile.ZipFile(p)
dex = z.read("classes.dex")
for needle in (b"looksLikeHeif", b"HEIF_BRANDS", b"enrichImage", b"decodeToJpeg", b"PhotoProvider"):
    print((needle.decode().ljust(16)) + ("在 dex 里" if needle in dex else "不在 dex"))
print("dex bytes =", len(dex))