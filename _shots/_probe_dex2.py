import zipfile
p = r"E:\work111\_________computer\code\deepseek手机版api版\android\DeepSeek-API.apk"
z = zipfile.ZipFile(p)
dex = z.read("classes.dex")
for n in (b"imageBounds", b"looksLikeHeif", b"HEIF_BRANDS", b"image prepared", b"image oversize", b"OnHeaderDecodedListener", b"MainActivity$1"):
    print(n.decode().ljust(24) + ("FOUND" if n in dex else "MISSING"))
print("dex bytes =", len(dex))