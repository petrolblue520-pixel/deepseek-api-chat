package com.deepseek.apiclient;

import android.content.ContentProvider;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.nio.charset.Charset;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 极简 FileProvider（不依赖 AndroidX）。
 *
 * 工程是 javac + d8 手搓、classpath 只有 android.jar，拿不到 androidx.core.content.FileProvider，
 * 平台侧也没有 android.FileProvider，所以自己实现一个只服务「拍照临时目录」的 ContentProvider。
 *
 * URI 形态：content://com.deepseek.apiclient.fileprovider/p/&lt;base64url(相对文件名，去 padding)&gt;
 * 相机 App 通过 EXTRA_OUTPUT 拿到这个 URI，在它们自己的进程里 openOutputStream()，
 * 真正的文件写入发生在**本应用进程**（openFile 在我们这里执行），
 * 因此文件放在自己的 cache 目录下，Android 8~14 全程不需要任何存储权限，也不会踩
 * FileUriExposedException（StrictMode / android.os.FileUriExposedException）。
 *
 * 安全边界（exported=true 但没有 readPermission，和官方 FileProvider 同一套模型）：
 * 1) 只认 /p/&lt;token&gt; 这一种形态，token 解出来的相对路径不允许出现 / \ 和 ..；
 * 2) 解析结果必须落在 photoRoot 的 canonical 目录内，否则 FileNotFoundException；
 * 3) 文件名是「时间戳 + 64bit 随机数」，外部无法枚举。
 */
public class PhotoProvider extends ContentProvider {
    static final String TAG = "DeepSeekWeb";
    static final String AUTHORITY = "com.deepseek.apiclient.fileprovider";
    /** 拍照 / 临时图片目录名，位于外部 cache（拿不到时退回内部 cache） */
    private static final String DIR_NAME = "shots";
    private static final String SEGMENT = "p";
    private static final Charset UTF8 = Charset.forName("UTF-8");

    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("jpg", "image/jpeg");
        MIME.put("jpeg", "image/jpeg");
        MIME.put("png", "image/png");
        MIME.put("gif", "image/gif");
        MIME.put("webp", "image/webp");
        MIME.put("bmp", "image/bmp");
        MIME.put("heic", "image/heic");
        MIME.put("heif", "image/heif");
        MIME.put("jfif", "image/jpeg");
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    /** 拍照临时目录；MainActivity 与本 Provider 必须用同一个入口，避免路径两边算不一样。 */
    public static File photoRoot(Context ctx) {
        File base = null;
        try {
            base = ctx.getExternalCacheDir();
        } catch (Exception ignored) {
            // 外部存储临时不可用时 getExternalCacheDir() 会返回 null
        }
        if (base == null) {
            base = ctx.getCacheDir();
        }
        File root = new File(base, DIR_NAME);
        if (!root.isDirectory() && !root.mkdirs()) {
            Log.w(TAG, "photoRoot unavailable: " + root.getAbsolutePath());
        }
        return root;
    }

    /** File -&gt; content:// URI（只支持 photoRoot 之下的文件）。 */
    public static Uri uriForFile(Context ctx, File file) {
        String rel = file.getName();
        try {
            String root = photoRoot(ctx).getCanonicalPath();
            String full = file.getCanonicalPath();
            if (full.startsWith(root + File.separator)) {
                rel = full.substring(root.length() + 1);
            }
        } catch (IOException e) {
            Log.w(TAG, "canonical failed", e);
        }
        String token = Base64.encodeToString(rel.getBytes(UTF8), Base64.URL_SAFE | Base64.NO_WRAP)
                .replace("=", "");
        return new Uri.Builder()
                .scheme(ContentResolver.SCHEME_CONTENT)
                .authority(AUTHORITY)
                .appendPath(SEGMENT)
                .appendPath(token)
                .build();
    }

    /**
     * 清理旧的拍照缓存。
     *
     * @param maxAgeMs 超过这个年龄的文件删掉（0 = 全删）
     * @param keep     本次正在写的那张照片，可为 null
     * @return 删除的文件数
     */
    public static int cleanup(Context ctx, long maxAgeMs, File keep) {
        int deleted = 0;
        try {
            File[] files = photoRoot(ctx).listFiles();
            if (files == null) {
                return 0;
            }
            long deadline = System.currentTimeMillis() - maxAgeMs;
            for (File f : files) {
                if (keep != null && keep.equals(f)) {
                    continue;
                }
                String name = f.getName().toLowerCase(Locale.US);
                boolean ours = name.startsWith("img_") && (name.endsWith(".jpg") || name.endsWith(".png"));
                if ((ours || f.isDirectory()) && f.lastModified() <= deadline) {
                    if (f.delete()) {
                        deleted++;
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "cleanup failed", e);
        }
        return deleted;
    }

    /** URI -&gt; 文件；越界 / 解析失败一律 FileNotFoundException，绝不给目录外的路径。 */
    private File resolve(Uri uri) throws FileNotFoundException {
        if (uri == null || !AUTHORITY.equals(uri.getAuthority())) {
            throw new FileNotFoundException("unknown uri");
        }
        List<String> segs = uri.getPathSegments();
        if (segs == null || segs.size() != 2 || !SEGMENT.equals(segs.get(0))) {
            throw new FileNotFoundException("unknown uri shape");
        }
        String token = segs.get(1);
        byte[] raw;
        try {
            raw = Base64.decode(pad(token), Base64.URL_SAFE);
        } catch (Exception e) {
            throw new FileNotFoundException("bad token");
        }
        String rel = new String(raw, UTF8);
        if (rel.isEmpty() || rel.indexOf('/') >= 0 || rel.indexOf('\\') >= 0
                || rel.indexOf('\0') >= 0 || rel.contains("..")) {
            throw new FileNotFoundException("bad path");
        }
        Context ctx = getContext();
        if (ctx == null) {
            throw new FileNotFoundException("provider not attached");
        }
        File root = photoRoot(ctx);
        File file = new File(root, rel);
        try {
            String rootPath = root.getCanonicalPath();
            String filePath = file.getCanonicalPath();
            if (!filePath.startsWith(rootPath + File.separator)) {
                throw new FileNotFoundException("outside photo root");
            }
        } catch (IOException e) {
            throw new FileNotFoundException("bad path");
        }
        return file;
    }

    private static String pad(String token) {
        int rem = token.length() % 4;
        if (rem == 2) {
            return token + "==";
        }
        if (rem == 3) {
            return token + "=";
        }
        return token;
    }

    @Override
    public String getType(Uri uri) {
        String name = uri == null ? "" : uri.getLastPathSegment();
        int dot = name == null ? -1 : name.lastIndexOf('.');
        // token 是 base64，不含扩展名，只能解出真实文件名再看后缀
        try {
            name = resolve(uri).getName();
            dot = name.lastIndexOf('.');
        } catch (Exception ignored) {
            // 解析不出来就按 jpeg 报，拍照场景 99% 是 jpeg
        }
        if (dot >= 0 && dot + 1 < name.length()) {
            String mime = MIME.get(name.substring(dot + 1).toLowerCase(Locale.US));
            if (mime != null) {
                return mime;
            }
        }
        return "image/jpeg";
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolve(uri);
        int bits = parseMode(mode);
        boolean writing = (bits & ParcelFileDescriptor.MODE_WRITE_ONLY) != 0
                || (bits & ParcelFileDescriptor.MODE_READ_WRITE) != 0;
        if (writing) {
            File parent = file.getParentFile();
            if (parent != null && !parent.isDirectory()) {
                parent.mkdirs();
            }
        }
        Log.d(TAG, "provider open " + file.getName() + " mode=" + mode
                + " caller=" + getCallingPackage() + " write=" + writing);
        return ParcelFileDescriptor.open(file, bits);
    }

    /** 兼容相机 App 各种 mode 写法：r / w / wt / wa / rw / rwt。 */
    private static int parseMode(String mode) {
        String m = mode == null ? "r" : mode;
        boolean read = m.contains("r");
        boolean write = m.contains("w");
        if (read && write) {
            return ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_CREATE;
        }
        if (write) {
            int bits = ParcelFileDescriptor.MODE_WRITE_ONLY | ParcelFileDescriptor.MODE_CREATE;
            bits |= m.contains("a") ? ParcelFileDescriptor.MODE_APPEND
                    : ParcelFileDescriptor.MODE_TRUNCATE;
            return bits;
        }
        return ParcelFileDescriptor.MODE_READ_ONLY;
    }

    /** WebView / DocumentsUI 会先 query 拿名字和大小，给个 MatrixCursor 免得它认为读不了。 */
    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs,
                        String sortOrder) {
        File file;
        try {
            file = resolve(uri);
        } catch (FileNotFoundException e) {
            Log.w(TAG, "query resolve failed: " + e.getMessage());
            return null;
        }
        String[] cols = projection != null && projection.length > 0 ? projection
                : new String[]{MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME,
                        MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.MIME_TYPE};
        MatrixCursor cursor = new MatrixCursor(cols);
        MatrixCursor.RowBuilder row = cursor.newRow();
        for (String col : cols) {
            if (col == null) {
                continue;
            }
            switch (col) {
                case MediaStore.MediaColumns._ID:
                    row.add(file.getName().hashCode());
                    break;
                case MediaStore.MediaColumns.DISPLAY_NAME:
                    row.add(file.getName());
                    break;
                case MediaStore.MediaColumns.SIZE:
                    row.add(file.length());
                    break;
                case MediaStore.MediaColumns.MIME_TYPE:
                    row.add(getType(uri));
                    break;
                case MediaStore.MediaColumns.WIDTH:
                case MediaStore.MediaColumns.HEIGHT:
                case MediaStore.MediaColumns.DATE_MODIFIED:
                case MediaStore.MediaColumns.DATE_ADDED:
                case MediaStore.MediaColumns.DATA:
                    // 不暴露真实磁盘路径；这些列对 WebView 上传不是必需的
                    break;
                default:
                    break;
            }
        }
        return cursor;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
