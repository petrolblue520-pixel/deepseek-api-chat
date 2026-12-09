package com.deepseek.apiclient;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Java WebView 壳：把构建好的 Web 应用放进 assets，由应用内的 127.0.0.1 静态服务器加载。
 * - 不依赖电脑 / 局域网服务器，安装后直接联网调用各家 API；
 * - 固定端口保证 localStorage / IndexedDB 跨启动稳定；
 * - 允许明文流量与混合内容，兼容学校网关的 http 地址；
 * - 提供文件选择器（拍照 / 相册多选 / PDF / Office / 压缩包）与导出 ZIP 的原生保存桥。
 */
public class MainActivity extends Activity {
    private static final String TAG = "DeepSeekWeb";
    private static final int LOCAL_PORT = 17890;
    private static final String START_URL = "http://127.0.0.1:" + LOCAL_PORT + "/";
    private static final int REQ_FILE = 1001;
    private static final int REQ_SAVE = 1002;
    private static final int REQ_CAPTURE = 1003;
    private static final int REQ_CAM_PERM = 1004;

    /** 一次最多回传给 WebView 多少张（多选超出取前 MAX_PICK 张并打日志） */
    private static final int MAX_PICK = 20;
    /** 启动时清理多久以前的拍照临时文件 */
    private static final long PHOTO_TTL_MS = 6 * 60 * 60 * 1000L;
    /**
     * accept 只要求图片时，是否在选择器里额外塞一个「拍照」入口（EXTRA_INITIAL_INTENTS）。
     * 网页端没写 capture 属性时，这是唯一的拍照入口；关掉就只走相册多选。
     */
    private static final boolean CAMERA_IN_IMAGE_PICKER = true;
    /** 清单里声明了 CAMERA，就必须运行时授权，否则相机 App 会直接拒绝我们的 capture intent */
    private static final String PREF_CAM_PROMPTS = "cameraPrompts";
    private static final int MAX_CAM_PROMPTS = 2;
    /** 拷进自家 cache 的单张上限：超过就原样交回，不为了改名字搬几十 MB */
    private static final long COPY_LIMIT_BYTES = 32L * 1024 * 1024;
    /** 交给 Web 的图片长边上限：HEIC 转码与超大图降采样都用它，省内存也够视觉模型用 */
    private static final int MAX_EDGE = 2048;

    /** 拍照 / 临时图片的扩展名集合：accept 全落在这些上面就认为是「选图」 */
    private static final Set<String> IMAGE_EXT = new HashSet<>(Arrays.asList(
            "jpg", "jpeg", "png", "gif", "webp", "bmp", "heic", "heif", "jfif", "tif", "tiff"));

    /** 扩展名 -&gt; MIME，用于把 accept 的 .ext 列表翻成 Intent.EXTRA_MIME_TYPES */
    private static final Map<String, String> EXT2MIME = new HashMap<>();
    /** 只有全部映射结果都在这里时，才真的下发 EXTRA_MIME_TYPES（否则宁可不筛，别把文件筛没了） */
    private static final Set<String> RELIABLE_MIME = new HashSet<>(Arrays.asList(
            "image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp", "image/heic",
            "image/tiff", "image/svg+xml", "application/pdf", "application/zip",
            "text/plain", "text/csv", "application/json", "application/xml", "text/xml",
            "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation"));

    static {
        EXT2MIME.put("jpg", "image/jpeg");
        EXT2MIME.put("jpeg", "image/jpeg");
        EXT2MIME.put("jpe", "image/jpeg");
        EXT2MIME.put("jfif", "image/jpeg");
        EXT2MIME.put("png", "image/png");
        EXT2MIME.put("gif", "image/gif");
        EXT2MIME.put("webp", "image/webp");
        EXT2MIME.put("bmp", "image/bmp");
        EXT2MIME.put("heic", "image/heic");
        EXT2MIME.put("heif", "image/heif");
        EXT2MIME.put("tif", "image/tiff");
        EXT2MIME.put("tiff", "image/tiff");
        EXT2MIME.put("svg", "image/svg+xml");
        EXT2MIME.put("pdf", "application/pdf");
        EXT2MIME.put("txt", "text/plain");
        EXT2MIME.put("csv", "text/csv");
        EXT2MIME.put("json", "application/json");
        EXT2MIME.put("xml", "application/xml");
        EXT2MIME.put("zip", "application/zip");
        EXT2MIME.put("doc", "application/msword");
        EXT2MIME.put("xls", "application/vnd.ms-excel");
        EXT2MIME.put("ppt", "application/vnd.ms-powerpoint");
        EXT2MIME.put("docx", "application/vnd.openxmlformats-officedocument"
                + ".wordprocessingml.document");
        EXT2MIME.put("xlsx", "application/vnd.openxmlformats-officedocument"
                + ".spreadsheetml.sheet");
        EXT2MIME.put("pptx", "application/vnd.openxmlformats-officedocument"
                + ".presentationml.presentation");
    }

    private WebView webView;
    private LocalServer server;
    private ValueCallback<Uri[]> fileCallback;
    private byte[] pendingSaveBytes;
    /** 本次拍照的目标文件与对应 content:// URI（onActivityResult 之后清空） */
    private File pendingShotFile;
    private Uri pendingShotUri;
    /** 等运行时相机权限期间记住的「原来想干什么」 */
    private boolean pendingCaptureWanted;
    private boolean pendingMulti;
    private String pendingTitle;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        window.setStatusBarColor(0xFF4D6BFE);
        window.setNavigationBarColor(Color.WHITE);
        // 蓝色状态栏配浅色图标；白色导航栏配深色图标
        int flags = 0;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        window.getDecorView().setSystemUiVisibility(flags);

        try {
            server = new LocalServer(getAssets(), LOCAL_PORT);
            server.start();
        } catch (IOException e) {
            Log.e(TAG, "local server failed", e);
            Toast.makeText(this, "本地页面服务启动失败，请重启应用", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        // 拍照的临时照片写在自己的 cache 里，启动时清掉上一轮留下的（超过 TTL 的）
        int cleaned = PhotoProvider.cleanup(this, PHOTO_TTL_MS, null);
        if (cleaned > 0) {
            Log.i(TAG, "cleaned " + cleaned + " stale photo(s)");
        }

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF151517);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        // 文件选择器返回 content://（图片/PDF/ZIP），必须允许 WebView 读取
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setTextZoom(100);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(false);
        }

        webView.addJavascriptInterface(new AndroidHost(), "AndroidHost");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("127.0.0.1".equals(uri.getHost()) || "localhost".equals(uri.getHost())) {
                    return false;
                }
                openExternal(uri);
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                // 上一次还没交付的先取消：保证每个 callback 最多被调用一次
                deliverFiles(null);
                fileCallback = callback;

                String[] accept = params == null ? null : params.getAcceptTypes();
                boolean multi = params != null
                        && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                boolean capture = params != null && params.isCaptureEnabled();
                boolean imageOnly = isImageAccept(accept);
                String title = params == null || params.getTitle() == null
                        ? null : params.getTitle().toString();

                // capture 且（只要图片 或 没写 accept）→ 拍照；其余走相册 / 文件
                boolean captureWanted = capture && (imageOnly || isEmptyAccept(accept));
                pendingCaptureWanted = captureWanted;
                pendingMulti = multi;
                pendingTitle = title;

                if (!hasCamera()) {
                    // 无相机设备：capture 也优雅退化成普通选择器
                    Log.i(TAG, "no camera on this device, picker only");
                    launch(choose(pickerIntent(imageOnly, accept, multi), title), REQ_FILE);
                    return true;
                }

                if (captureWanted) {
                    if (cameraGranted()) {
                        startCapture();
                    } else if (askCameraPermission()) {
                        // 授权结果回来后在 onRequestPermissionsResult 里继续拍照
                    } else {
                        toast("未授予相机权限，已改为相册选图");
                        launch(choose(buildImageIntent(false), title), REQ_FILE);
                    }
                    return true;
                }

                if (imageOnly && CAMERA_IN_IMAGE_PICKER) {
                    if (cameraGranted()) {
                        showImagePickerWithCamera();
                    } else if (askCameraPermission()) {
                        // 授权结果回来后展示「相册多选 + 拍照」的 chooser
                    } else {
                        launch(choose(buildImageIntent(multi), title), REQ_FILE);
                    }
                    return true;
                }

                // 其余（含「文件」入口）保持原行为
                launch(choose(buildFileIntent(accept, multi), title), REQ_FILE);
                // launch 失败时内部已经 deliverFiles(null) 过了。这里一律返回 true：
                // 已经交付过 null 之后，再返回 false 会让 WebView 以为自己没被处理而
                // 二次弹出默认 chooser。
                return true;
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture,
                                          Message resultMsg) {
                // target=_blank / window.open 的目标先由临时 WebView 接住 URL，再走同一个分流：
                // 附件地址（blob: / data: / content:）回主 WebView 的内置查看器，http(s) 交系统浏览器。
                // 弹窗自己从不真正导航（旧产物里就是它把 blob: 交给系统才弹出「打不开」），转交完立刻收掉。
                WebView popup = new WebView(MainActivity.this);
                popup.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                        openExternal(request.getUrl());
                        closePopup(v);
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(popup);
                resultMsg.sendToTarget();
                return true;
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                Log.d(TAG, message.message() + " @" + message.lineNumber());
                return true;
            }
        });

        setContentView(webView);
        webView.loadUrl(START_URL);
    }

    /**
     * 离开本页面的地址在这里分流：
     * 1) http / https → 系统浏览器；
     * 2) blob: / data: / content: / file: 这类**只在当前页面里有效**的地址 → 送回 Web 侧内置查看器。
     *    这类地址交给系统必然找不到 handler：老版本正是从这里弹出一句「打不开」的死胡同提示，
     *    用户点了图片之后没有任何第二条路；现在一律由 Web 侧的内置查看器吃下。
     * 3) 其它协议（mailto:、各家 App 的自定义 scheme）→ 仍交给系统，找不到时提示里点名是哪一种协议。
     */
    private void openExternal(Uri uri) {
        String scheme = uri.getScheme();
        String lower = scheme == null ? "" : scheme.toLowerCase(Locale.ROOT);
        if ("blob".equals(lower) || "data".equals(lower) || "content".equals(lower)
                || "file".equals(lower) || "filesystem".equals(lower)) {
            openInPageViewer(uri.toString());
            return;
        }
        launchView(uri);
    }

    /** 交给系统处理；没人接这种协议时，提示里点名协议，不给死胡同。 */
    private void launchView(Uri uri) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            String scheme = uri.getScheme();
            String hint = (scheme == null || scheme.isEmpty())
                    ? "没有应用能处理这个链接"
                    : "没有应用能处理 " + scheme + " 协议的链接";
            Log.w(TAG, "no handler for " + uri, e);
            Toast.makeText(this, hint, Toast.LENGTH_SHORT).show();
        }
    }

    /**
     * 页面内地址交给 Web 侧内置查看器：调用 Web 应用注册在 window 上的 __dsOpenFromShell 钩子
     * （见 official-chat-demo/src/components/viewer/viewerState.ts）。
     * 钩子不存在（旧产物 / 页面还没加载完）时也只做说明性提示，不把人堵死。
     */
    private void openInPageViewer(String url) {
        runOnUiThread(() -> {
            if (webView == null) {
                return;
            }
            String call = "typeof window.__dsOpenFromShell === 'function'"
                    + " ? (window.__dsOpenFromShell(" + JSONObject.quote(url) + ", '', ''), true) : false";
            webView.evaluateJavascript(call, (value) -> {
                if (!"true".equals(value)) {
                    Log.w(TAG, "in-app viewer hook unavailable: " + value);
                    Toast.makeText(MainActivity.this, "这个地址要在应用内查看，请从附件上点开",
                            Toast.LENGTH_SHORT).show();
                }
            });
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            // 取消 / 没有数据都要把 null 交回去，否则网页的 <input> 永远 pending，
            // 之后整个 WebView 的文件选择都会卡死
            List<Uri> picked = resultCode == RESULT_OK ? extractUris(data) : null;
            if (picked == null || picked.isEmpty()) {
                Log.i(TAG, "file picker returned nothing (resultCode=" + resultCode + ")");
                deliverFiles(null);
                return;
            }
            deliverPickedAsync(picked);
            return;
        }
        if (requestCode == REQ_CAPTURE) {
            File shot = pendingShotFile;
            Uri shotUri = pendingShotUri;
            pendingShotFile = null;
            pendingShotUri = null;
            Uri[] results = null;
            if (resultCode == RESULT_OK) {
                results = captureResult(data, shot, shotUri);
            } else {
                Log.i(TAG, "camera cancelled / failed (resultCode=" + resultCode + ")");
            }
            deliverFiles(results);
            return;
        }
        if (requestCode == REQ_SAVE) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null
                    && pendingSaveBytes != null) {
                try (OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                    if (out != null) {
                        out.write(pendingSaveBytes);
                        out.flush();
                        Toast.makeText(this, "已保存", Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(this, "保存失败", Toast.LENGTH_SHORT).show();
                }
            }
            pendingSaveBytes = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /** 运行时相机权限的结果（requestPermissions 的回调不走 onActivityResult）。 */
    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions,
                                           int[] grants) {
        super.onRequestPermissionsResult(requestCode, permissions, grants);
        if (requestCode != REQ_CAM_PERM) {
            return;
        }
        boolean granted = grants != null && grants.length > 0
                && grants[0] == PackageManager.PERMISSION_GRANTED;
        Log.i(TAG, "camera permission granted=" + granted);
        if (granted) {
            if (pendingCaptureWanted) {
                startCapture();
            } else {
                showImagePickerWithCamera();
            }
        } else if (pendingCaptureWanted) {
            toast("未授予相机权限，已改为相册选图");
            launch(choose(buildImageIntent(false), pendingTitle), REQ_FILE);
        } else {
            // 只是不想多一个「拍照」入口，相册多选照旧
            launch(choose(buildImageIntent(pendingMulti), pendingTitle), REQ_FILE);
        }
    }

    /** 把结果交付给 WebView：最多调用一次，调用完立刻置空。 */
    private void deliverFiles(Uri[] result) {
        ValueCallback<Uri[]> callback = fileCallback;
        fileCallback = null;
        // 结果已经交出去了（或者是取消），本次的拍照目标不再有人等
        pendingShotFile = null;
        pendingShotUri = null;
        if (callback == null) {
            return;
        }
        try {
            callback.onReceiveValue(result);
        } catch (Exception e) {
            Log.w(TAG, "onReceiveValue failed", e);
        }
    }

    /** chooser 包一层，标题用网页给的就用网页给的。 */
    private Intent choose(Intent base, CharSequence title) {
        String label = (title == null || title.length() == 0) ? "选择文件" : title.toString();
        return Intent.createChooser(base, label);
    }

    private boolean startSafely(Intent intent, int requestCode) {
        try {
            startActivityForResult(intent, requestCode);
            return true;
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "no activity for request " + requestCode);
        } catch (Exception e) {
            Log.w(TAG, "startActivity failed for request " + requestCode, e);
        }
        return false;
    }

    /** 启动失败就把 null 交回去，绝不能让 WebView 等一个永远不会来的结果。 */
    private void launch(Intent intent, int requestCode) {
        if (!startSafely(intent, requestCode)) {
            deliverFiles(null);
        }
    }

    private boolean hasCamera() {
        try {
            return getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY);
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * 清单声明了 &lt;uses-permission CAMERA&gt; 之后，系统在 ACTION_IMAGE_CAPTURE 上会强制检查：
     * 我们自己没被授权时，相机 App 会抛 SecurityException / 直接取消。所以必须先运行时授权。
     */
    private boolean cameraGranted() {
        try {
            return checkSelfPermission(Manifest.permission.CAMERA)
                    == PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) {
            return false;
        }
    }

    /** @return true 表示已经发起授权请求，结果在 onActivityResult 里；false 表示不再打扰 */
    private boolean askCameraPermission() {
        int prompts = getPreferences(MODE_PRIVATE).getInt(PREF_CAM_PROMPTS, 0);
        if (prompts >= MAX_CAM_PROMPTS) {
            Log.i(TAG, "camera permission already refused " + prompts + " time(s), not asking");
            return false;
        }
        getPreferences(MODE_PRIVATE).edit()
                .putInt(PREF_CAM_PROMPTS, prompts + 1)
                .apply();
        try {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAM_PERM);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "requestPermissions failed", e);
            return false;
        }
    }

    /** 起相机；起不来（被禁用 / 没实现）就退到相册单选，绝不空等。 */
    private void startCapture() {
        Intent camera = buildCaptureIntent();
        if (camera != null && startSafely(camera, REQ_CAPTURE)) {
            return;
        }
        Log.w(TAG, "camera unavailable, fallback to image picker");
        launch(choose(buildImageIntent(pendingMulti), pendingTitle), REQ_FILE);
    }

    /** 相册多选 + 一个「拍照」入口（EXTRA_INITIAL_INTENTS）。 */
    private void showImagePickerWithCamera() {
        Intent gallery = buildImageIntent(pendingMulti);
        Intent camera = buildCaptureIntent();
        if (camera == null) {
            launch(choose(gallery, pendingTitle), REQ_FILE);
            return;
        }
        Intent chooser = choose(gallery, pendingTitle);
        chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{camera});
        launch(chooser, REQ_FILE);
    }

    /** 没有相机（或不需要拍照）时该弹哪个选择器。 */
    private Intent pickerIntent(boolean imageOnly, String[] accept, boolean multi) {
        return imageOnly ? buildImageIntent(multi) : buildFileIntent(accept, multi);
    }

    private void toast(final String message) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
            }
        });
    }

    /** accept 为空（&lt;input type=file&gt; 没写 accept） */
    private static boolean isEmptyAccept(String[] accept) {
        if (accept == null) {
            return true;
        }
        for (String raw : accept) {
            if (raw != null && raw.trim().length() > 0) {
                return false;
            }
        }
        return true;
    }

    /** accept 里的每一项都是图片（image/* 或 .jpg/.png 这类扩展名） */
    private static boolean isImageAccept(String[] accept) {
        if (accept == null || accept.length == 0) {
            return false;
        }
        boolean any = false;
        for (String raw : accept) {
            if (raw == null) {
                continue;
            }
            String token = raw.trim().toLowerCase(Locale.US);
            if (token.isEmpty()) {
                continue;
            }
            if (token.startsWith("image/")) {
                any = true;
                continue;
            }
            if (token.startsWith(".")) {
                token = token.substring(1);
            }
            if (token.indexOf('/') >= 0 || !IMAGE_EXT.contains(token)) {
                return false;
            }
            any = true;
        }
        return any;
    }

    /** 图片选择：相册多选（上限 MAX_PICK，解析结果里裁剪） */
    private Intent buildImageIntent(boolean multi) {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("image/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*"});
        if (multi) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        return intent;
    }

    /**
     * 通用文件选择：沿用原来的 ACTION_GET_CONTENT + &#42;/&#42;，
     * 只有当 accept 的每一项都能可靠映射成 MIME 时才追加 EXTRA_MIME_TYPES。
     * 有任何不认识的扩展名 / 通配符 / 代码类扩展名就不过滤，保证「文件」入口不回退。
     */
    private Intent buildFileIntent(String[] accept, boolean multi) {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        if (multi) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        String[] mimes = mapAcceptToMimes(accept);
        if (mimes != null && mimes.length > 0) {
            intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes);
            Log.i(TAG, "EXTRA_MIME_TYPES=" + Arrays.toString(mimes));
        }
        return intent;
    }

    private static String[] mapAcceptToMimes(String[] accept) {
        if (accept == null || accept.length == 0) {
            return null;
        }
        Set<String> out = new LinkedHashSet<>();
        for (String raw : accept) {
            if (raw == null) {
                continue;
            }
            String token = raw.trim().toLowerCase(Locale.US);
            if (token.isEmpty()) {
                continue;
            }
            if (token.indexOf('/') >= 0) {
                // 带通配的 MIME（&#42;/&#42;、image/*、video/*…）一律退回「不过滤」
                if (token.endsWith("/*")) {
                    return null;
                }
                out.add(token);
                continue;
            }
            if (token.startsWith(".")) {
                token = token.substring(1);
            }
            String mime = EXT2MIME.get(token);
            if (mime == null) {
                // .md / .py / 自定义扩展名：MediaProvider 里存的 MIME 未必对得上，
                // 下发过滤条件反而会把这些文件藏掉 → 宁可保持原来的 &#42;/&#42;
                return null;
            }
            out.add(mime);
        }
        if (out.isEmpty()) {
            return null;
        }
        for (String mime : out) {
            if (!RELIABLE_MIME.contains(mime)) {
                return null;
            }
        }
        return out.toArray(new String[0]);
    }

    /**
     * 拍照：EXTRA_OUTPUT 必须是 content://（file:// 会抛 FileUriExposedException），
     * 由本应用自己的 PhotoProvider 供出，写盘发生在我们的进程里，
     * 所以 Android 8~14 全程不需要任何存储权限。
     */
    private Intent buildCaptureIntent() {
        File root = PhotoProvider.photoRoot(this);
        String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
        String rand = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        File out = new File(root, "IMG_" + stamp + "_" + rand + ".jpg");
        try {
            if (!out.exists() && !out.createNewFile()) {
                Log.w(TAG, "cannot pre-create " + out.getAbsolutePath());
            }
        } catch (Exception e) {
            Log.w(TAG, "pre-create failed", e);
        }
        Uri outUri = PhotoProvider.uriForFile(this, out);
        Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        intent.putExtra(MediaStore.EXTRA_OUTPUT, outUri);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        grantToCameras(outUri);
        pendingShotFile = out;
        pendingShotUri = outUri;
        return intent;
    }

    /**
     * 用完就收掉「转交目标」用的一次性弹窗：旧实现要等下一次开弹窗才被顶掉，
     * 中间会留一块透明 WebView 在界面上。
     */
    private void closePopup(final WebView popup) {
        if (popup == null) {
            return;
        }
        // 导航回调里直接 destroy 会炸，post 到下一帧再收
        popup.post(() -> {
            try {
                if (popup.getParent() instanceof ViewGroup) {
                    ((ViewGroup) popup.getParent()).removeView(popup);
                }
                popup.destroy();
            } catch (Exception e) {
                Log.w(TAG, "close popup failed", e);
            }
        });
    }

    /**
     * 把这张照片的读写授权显式发给所有能响应 IMAGE_CAPTURE 的 App。
     * 走 chooser（EXTRA_INITIAL_INTENTS）时授权 flag 是由 picker 的 uid 发出的、会被系统丢掉，
     * 所以必须提前显式授权；清单里的 &lt;queries&gt; 保证 Android 11+ 还能枚举到相机包。
     */
    private void grantToCameras(Uri uri) {
        int perms = Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        int granted = 0;
        try {
            List<ResolveInfo> cams = getPackageManager().queryIntentActivities(
                    new Intent(MediaStore.ACTION_IMAGE_CAPTURE),
                    PackageManager.MATCH_DEFAULT_ONLY);
            if (cams == null || cams.isEmpty()) {
                Log.w(TAG, "no resolvable camera (package visibility?), rely on grant flags");
            } else {
                for (ResolveInfo info : cams) {
                    String pkg = info.activityInfo == null ? null : info.activityInfo.packageName;
                    if (pkg == null) {
                        continue;
                    }
                    try {
                        grantUriPermission(pkg, uri, perms);
                        granted++;
                    } catch (Exception ignored) {
                        // 单个包授权失败不影响其它相机
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "query cameras failed", e);
        }
        try {
            // 同进程 WebView 读自己的 provider 本来就不需要授权，这里只是兜底
            grantUriPermission(getPackageName(), uri, perms);
        } catch (Exception ignored) {
            // ignore
        }
        Log.i(TAG, "photo uri " + uri + " granted to " + granted + " camera app(s)");
    }

    /** getData() 与 getClipData() 都要处理：多选的结果在 ClipData 里。条数限制见 deliverPickedAsync。 */
    private List<Uri> extractUris(Intent data) {
        List<Uri> uris = new ArrayList<>();
        if (data == null) {
            return uris;
        }
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                ClipData.Item item = clip.getItemAt(i);
                Uri uri = item == null ? null : item.getUri();
                if (uri != null) {
                    uris.add(uri);
                }
            }
        }
        if (uris.isEmpty() && data.getData() != null) {
            uris.add(data.getData());
        }
        return uris;
    }

    /**
     * 选择结果的后处理放后台线程（相册多选几十张时 query / 拷贝不能在 UI 线程做），
     * 但**交付一定发生**：正常 → 交付处理后的数组；后处理异常 → 原样交付；线程起不来 → 交付 null。
     *
     * 后处理干三件事：
     * - 图片按 MIME 补出带正确后缀的文件名（相册回来的 content:// 常常没有扩展名）；
     * - image/heic|heif 在 API 28+ 解码成 JPG（Web 的扩展名白名单不收 heic）；
     * - 图片单批截断到 MAX_PICK 张并 Log 一条；文档条数不动（Web 侧自己限 50）。
     */
    private void deliverPickedAsync(final List<Uri> picked) {
        final ValueCallback<Uri[]> callback = fileCallback;
        fileCallback = null;
        pendingShotFile = null;
        pendingShotUri = null;
        if (callback == null) {
            return;
        }
        try {
            Thread worker = new Thread(new Runnable() {
                @Override
                public void run() {
                    Uri[] result;
                    try {
                        result = enrichAll(picked);
                    } catch (Throwable t) {
                        Log.w(TAG, "enrich failed, pass through", t);
                        result = picked.toArray(new Uri[0]);
                    }
                    deliverTo(callback, result.length == 0 ? null : result);
                }
            }, "pick-enrich");
            worker.setDaemon(true);
            worker.start();
        } catch (Throwable t) {
            Log.w(TAG, "cannot start enrich thread", t);
            deliverTo(callback, picked.toArray(new Uri[0]));
        }
    }

    private Uri[] enrichAll(List<Uri> picked) {
        List<Uri> out = new ArrayList<>();
        int images = 0;
        for (Uri uri : picked) {
            if (uri == null) {
                continue;
            }
            String mime = streamMime(uri);
            boolean isImage = mime != null && mime.startsWith("image/");
            if (isImage) {
                images++;
                if (images > MAX_PICK) {
                    continue;
                }
            }
            out.add(isImage ? enrichImage(uri, mime) : uri);
        }
        if (images > MAX_PICK) {
            Log.w(TAG, "picked " + images + " images, keep first " + MAX_PICK);
        }
        return out.toArray(new Uri[0]);
    }

    /** 相册 / 相机的图片：名字没带正确后缀就拷进自家 cache 换名字；HEIC 转 JPG；拿不到就原样交回。 */
    private Uri enrichImage(Uri uri, String mime) {
        String ext = extOfImage(mime);
        if (ext == null) {
            return uri;
        }
        boolean heic = "heic".equals(ext) || "heif".equals(ext);
        if (!heic) {
            // 关键补丁：不少相册 / MediaStore 把 HEIF 报成 image/jpeg、文件名也叫 IMG_xxx.jpg
            // （小米 / 华为 / 荣耀开「HEIF 高效格式」后就是这样）。只看后缀就会把 HEIC 字节
            // 当 JPG 原样交回，WebView 解不开 → 草稿缩略图整块是黑的、发出去模型也看不见。
            // 所以这里改成**按文件头认**：是 ISO-BMFF 的 HEIF 家族就当 HEIC 处理。
            heic = looksLikeHeif(uri);
            if (heic) {
                Log.i(TAG, "HEIF detected by magic bytes (mime said " + mime + "): " + uri);
            }
        }
        // 超大图（现在手机随手一张就是 4000×3000 起）也必须在壳里降采样：
        // WebView 解一张 12MP 的 JPG 要占 40–50MB 位图，低端机就是「拍完照卡好几秒」甚至被系统回收。
        // 只读图头拿宽高，不大就一律走原路（小图不重编码，不掉画质）。API < 28 没有 ImageDecoder，保持旧行为。
        boolean shrink = false;
        if (!heic && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            int[] bounds = imageBounds(uri);
            if (bounds != null && Math.max(bounds[0], bounds[1]) > MAX_EDGE) {
                shrink = true;
                Log.i(TAG, "image oversize " + bounds[0] + "x" + bounds[1] + " -> shrink to " + MAX_EDGE + " edge");
            }
        }
        if (!heic && !shrink) {
            String name = displayName(uri);
            if (name != null && name.toLowerCase(Locale.US).endsWith("." + ext)) {
                return uri;
            }
        } else if (heic && Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            // Android 8/9 没有 HEIF 解码器：原样交回，Web 会提示「格式不支持」，不静默失败
            Log.w(TAG, "HEIC not convertible on API " + Build.VERSION.SDK_INT);
            return uri;
        }
        long size = sizeOf(uri);
        if (size > COPY_LIMIT_BYTES) {
            Log.i(TAG, "image too large to copy (" + size + "), pass through");
            return uri;
        }
        // 要转码 / 降采样的都落 .jpg：字节、后缀、MIME 三者必须自洽，否则 Web 侧按后缀认格式会认错
        boolean convert = heic || shrink;
        String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss_SSS", Locale.US).format(new Date());
        String rand = UUID.randomUUID().toString().replace("-", "").substring(0, 16);
        File dst = new File(PhotoProvider.photoRoot(this),
                "IMG_" + stamp + "_" + rand + (convert ? ".jpg" : "." + ext));
        boolean ok = convert ? decodeToJpeg(uri, dst) : copyTo(uri, dst);
        if (ok && dst.length() > 0) {
            Log.i(TAG, "prepared " + dst.getName() + " (" + dst.length() + "B, " + mime + ")");
            return PhotoProvider.uriForFile(this, dst);
        }
        deleteQuietly(dst);
        return uri;
    }

    /**
     * HEIF / HEIC 家族主品牌（ISO 23008-12）。故意**不含** hev1 / hvc1（那是 HEVC 视频品牌）
     * 与 avif / avis（WebView 本来就能解，转成 JPG 反而掉画质）。
     */
    private static final Set<String> HEIF_BRANDS = new HashSet<>(Arrays.asList(
            "mif1", "msf1", "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "heo1"));

    /**
     * 按**文件头**判断是不是 HEIF 家族：偏移 4 起是 "ftyp"，主品牌在偏移 8 起 4 字节。
     * 只读前 12 字节；读不动 / 不够长 / 不是 ftyp 一律当不是（宁可放过，不可误转 JPEG）。
     */
    private boolean looksLikeHeif(Uri uri) {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) {
                return false;
            }
            byte[] head = new byte[12];
            int off = 0;
            while (off < 12) {
                int read = in.read(head, off, 12 - off);
                if (read <= 0) {
                    break;
                }
                off += read;
            }
            if (off < 12 || head[4] != (byte) 0x66 || head[5] != (byte) 0x74
                    || head[6] != (byte) 0x79 || head[7] != (byte) 0x70) {
                // 66 74 79 70 = "ftyp"
                return false;
            }
            String brand = new String(head, 8, 4, "US-ASCII");
            return HEIF_BRANDS.contains(brand);
        } catch (Throwable t) {
            Log.w(TAG, "magic sniff failed", t);
            return false;
        }
    }

    private String streamMime(Uri uri) {
        try {
            String mime = getContentResolver().getType(uri);
            if (mime != null && mime.length() > 0) {
                return mime.toLowerCase(Locale.US);
            }
        } catch (Exception e) {
            Log.w(TAG, "getType failed", e);
        }
        return null;
    }

    private String displayName(Uri uri) {
        return queryString(uri, OpenableColumns.DISPLAY_NAME);
    }

    private long sizeOf(Uri uri) {
        String value = queryString(uri, OpenableColumns.SIZE);
        if (value == null) {
            return -1L;
        }
        try {
            return Long.parseLong(value.trim());
        } catch (NumberFormatException e) {
            return -1L;
        }
    }

    private String queryString(Uri uri, String column) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{column},
                null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                return cursor.getString(0);
            }
        } catch (Exception e) {
            Log.w(TAG, "query " + column + " failed", e);
        }
        return null;
    }

    /** 只认这些常见图片 MIME；认不出来返回 null（原样交回，不乱起名字）。 */
    private static String extOfImage(String mime) {
        if (mime == null) {
            return null;
        }
        switch (mime) {
            case "image/jpeg":
            case "image/jpg":
            case "image/pjpeg":
                return "jpg";
            case "image/png":
                return "png";
            case "image/gif":
                return "gif";
            case "image/webp":
                return "webp";
            case "image/bmp":
                return "bmp";
            case "image/heic":
                return "heic";
            case "image/heif":
                return "heif";
            default:
                return null;
        }
    }

    private boolean copyTo(Uri uri, File dst) {
        try (InputStream in = getContentResolver().openInputStream(uri);
             OutputStream out = new FileOutputStream(dst)) {
            if (in == null) {
                return false;
            }
            byte[] buffer = new byte[64 * 1024];
            long total = 0;
            int read;
            while ((read = in.read(buffer)) > 0) {
                total += read;
                if (total > COPY_LIMIT_BYTES) {
                    return false;
                }
                out.write(buffer, 0, read);
            }
            out.flush();
            return true;
        } catch (Exception e) {
            Log.w(TAG, "copy failed", e);
            return false;
        }
    }

    /**
     * 只读图头拿宽高（API 28+）。解不开 / 低版本 / 读不动一律返回 null，调用方当「不知道」处理。
     * 用 decodeDrawable 是因为它是惰性的：拿到 intrinsic 尺寸不会真的解像素。
     */
    private int[] imageBounds(Uri uri) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            return null;
        }
        try {
            // createSource 没有 InputStream 重载，用 (ContentResolver, Uri) 这一支；decodeDrawable 是惰性的，
            // 只拿 intrinsic 尺寸不会真的解像素。
            Drawable d = ImageDecoder.decodeDrawable(
                    ImageDecoder.createSource(getContentResolver(), uri));
            int w = d.getIntrinsicWidth();
            int h = d.getIntrinsicHeight();
            return w > 0 && h > 0 ? new int[]{w, h} : null;
        } catch (Throwable t) {
            Log.w(TAG, "imageBounds failed", t);
            return null;
        }
    }

    /**
     * 图片 -&gt; JPG，并且**在解码过程中就降采样**（setTargetSampleSize）。
     * 旧写法是 decodeDrawable + drawable.draw(canvas)：drawable 会先把**整幅原图**解成位图
     * （12MP ≈ 48MB）再缩放绘制 —— 低端机「拍完照卡好几秒」就是耗在这里，严重时直接被系统回收。
     * 现在从图头算出 2 的幂次 sample，解码器直接产出缩好的位图（EXIF 方向仍由 ImageDecoder 处理）。
     * HEIC/HEIF 转码也走这条（它本来就必须转）。API 28+，调用方已挡住版本；
     * 单独成方法可以避免 ART 在低版本上提前解析这个类。
     */
    private boolean decodeToJpeg(Uri uri, File dst) {
        long t0 = System.currentTimeMillis();
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) {
                return false;
            }
            java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[64 * 1024];
            long total = 0;
            int read;
            while ((read = in.read(buffer)) > 0) {
                total += read;
                if (total > COPY_LIMIT_BYTES) {
                    return false;
                }
                bytes.write(buffer, 0, read);
            }
            final int[] srcSize = new int[]{0, 0};
            final int[] sample = new int[]{1};
            // 回调接口是 OnHeaderDecodedListener（三个参数），不是 OnHeaderCallback；写匿名类不写 lambda，
            // 免得类型推断在 ART / 不同 SDK 上出岔子。
            Bitmap bitmap = ImageDecoder.decodeBitmap(
                    ImageDecoder.createSource(ByteBuffer.wrap(bytes.toByteArray())),
                    new ImageDecoder.OnHeaderDecodedListener() {
                        @Override
                        public void onHeaderDecoded(
                                ImageDecoder decoder, ImageDecoder.ImageInfo info, ImageDecoder.Source source) {
                            int w = info.getSize().getWidth();
                            int h = info.getSize().getHeight();
                            srcSize[0] = w;
                            srcSize[1] = h;
                            int s = 1;
                            while (Math.max(w, h) / s > MAX_EDGE) {
                                s *= 2;
                            }
                            sample[0] = s;
                            // 解码器只会取 ≥ 请求值的 sample（一般是 2 的幂），所以产出一定 ≤ MAX_EDGE
                            decoder.setTargetSampleSize(s);
                        }
                    });
            int dw = bitmap.getWidth();
            int dh = bitmap.getHeight();
            boolean ok;
            try (OutputStream out = new FileOutputStream(dst)) {
                bitmap.compress(Bitmap.CompressFormat.JPEG, 92, out);
                out.flush();
                ok = dst.length() > 0;
            }
            bitmap.recycle();
            Log.i(TAG, "image prepared " + srcSize[0] + "x" + srcSize[1] + " -> " + dw + "x" + dh
                    + " (sample " + sample[0] + ") " + dst.length() + "B in "
                    + (System.currentTimeMillis() - t0) + "ms");
            return ok;
        } catch (Throwable t) {
            // 任何失败都交回原件（调用方退回 copyTo / 原样交回），绝不因为转码失败吞掉用户的照片
            Log.w(TAG, "image decode failed", t);
            return false;
        }
    }

    private void deleteQuietly(File file) {
        try {
            if (file != null && file.exists() && file.length() == 0) {
                file.delete();
            }
        } catch (Exception ignored) {
            // ignore
        }
    }

    /** 只往回调里投一次；异常全吞——卡死 WebView 比丢一张图严重得多。 */
    private void deliverTo(final ValueCallback<Uri[]> callback, final Uri[] result) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    callback.onReceiveValue(result);
                } catch (Exception e) {
                    Log.w(TAG, "onReceiveValue failed", e);
                }
            }
        });
    }

    /**
     * 拍照结果的三级兜底，任何一级拿不到都往下走，全拿不到返回 null（= 取消，不卡死）。
     */
    private Uri[] captureResult(Intent data, File shot, Uri shotUri) {
        // 1) 标准路径：相机把我们给的 EXTRA_OUTPUT 文件写好了
        if (shot != null && shot.exists() && shot.length() > 0) {
            Log.i(TAG, "captured " + shot.getName() + " (" + shot.length() + " bytes)");
            return new Uri[]{shotUri};
        }
        // 2) 部分厂商相机即使传了 EXTRA_OUTPUT 也会另外回传 content:// / file://
        Uri back = firstUriOf(data);
        if (back != null && isOpenable(back)) {
            Log.i(TAG, "captured via returned uri " + back.getScheme());
            return new Uri[]{normalizeResultUri(back)};
        }
        // 3) 相机彻底忽略 EXTRA_OUTPUT，只回传了缩略图 Bitmap：存成文件再用
        Bitmap thumb = bitmapOf(data);
        if (thumb != null && shot != null) {
            try (OutputStream out = new FileOutputStream(shot)) {
                thumb.compress(Bitmap.CompressFormat.JPEG, 92, out);
                out.flush();
            } catch (Exception e) {
                Log.w(TAG, "save thumbnail failed", e);
            }
            if (shot.exists() && shot.length() > 0) {
                Log.i(TAG, "captured via thumbnail fallback (" + shot.length() + " bytes)");
                return new Uri[]{shotUri};
            }
        }
        Log.w(TAG, "capture produced no usable photo (file=" + describe(shot) + ")");
        return null;
    }

    private static String describe(File file) {
        if (file == null) {
            return "null";
        }
        return file.getAbsolutePath() + " exists=" + file.exists() + " len=" + file.length();
    }

    private static Uri firstUriOf(Intent data) {
        if (data == null) {
            return null;
        }
        if (data.getData() != null) {
            return data.getData();
        }
        ClipData clip = data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            ClipData.Item item = clip.getItemAt(0);
            return item == null ? null : item.getUri();
        }
        return null;
    }

    private static Bitmap bitmapOf(Intent data) {
        if (data == null) {
            return null;
        }
        Bundle extras = data.getExtras();
        if (extras == null) {
            return null;
        }
        Object value = extras.get("data");
        return value instanceof Bitmap ? (Bitmap) value : null;
    }

    private boolean isOpenable(Uri uri) {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            return in != null;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * 相机回传 file:// 时换成本应用的 content://：WebView 关着 allowFileAccess，
     * 而且 file:// 在别的进程里根本读不到，换成自家 provider 的 URI 最稳。
     */
    private Uri normalizeResultUri(Uri uri) {
        if (uri == null || !"file".equalsIgnoreCase(uri.getScheme())) {
            return uri;
        }
        String path = uri.getPath();
        File src = path == null ? null : new File(path);
        if (src == null || !src.isFile() || !src.canRead() || src.length() <= 0
                || src.length() > 8L * 1024 * 1024) {
            return uri;
        }
        File dst = new File(PhotoProvider.photoRoot(this),
                "IMG_" + System.currentTimeMillis() + "_"
                        + UUID.randomUUID().toString().replace("-", "").substring(0, 16)
                        + ".jpg");
        try (InputStream in = new FileInputStream(src);
             OutputStream out = new FileOutputStream(dst)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) > 0) {
                out.write(buffer, 0, read);
            }
            out.flush();
            return PhotoProvider.uriForFile(this, dst);
        } catch (Exception e) {
            Log.w(TAG, "copy file:// result failed, pass through", e);
            return uri;
        }
    }


    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        // 还在等的选择器先给个 null，免得 callback 悬着（WebView 这时还活着，调用是安全的）
        deliverFiles(null);
        if (server != null) {
            server.stop();
            server = null;
        }
        if (webView != null) {
            webView.loadUrl("about:blank");
            webView.destroy();
            webView = null;
        }
        // 页面已经没了，拍照临时文件没有再引用的价值：全清掉（正在写的那张除外）
        int cleaned = PhotoProvider.cleanup(this, 0L, pendingShotFile);
        if (cleaned > 0) {
            Log.i(TAG, "cleaned " + cleaned + " photo(s) on destroy");
        }
        super.onDestroy();
    }

    private void startSave(String name, String mime, byte[] bytes) {
        pendingSaveBytes = bytes;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
        if (name != null && !name.isEmpty()) {
            intent.putExtra(Intent.EXTRA_TITLE, name);
        }
        try {
            startActivityForResult(intent, REQ_SAVE);
        } catch (Exception e) {
            pendingSaveBytes = null;
            Toast.makeText(this, "保存失败", Toast.LENGTH_SHORT).show();
        }
    }

    /**
     * 「用其他应用打开」：写临时副本 → PhotoProvider 供出 content:// → ACTION_VIEW。
     *
     * 找不到任何能打开这个类型的应用时**不弹死胡同**：直接把同一份字节交给系统保存框，
     * 用户至少拿到得了原件（Toast 里说明已经改成保存）.
     */
    private void shareToOtherApps(String name, String mime, byte[] bytes) {
        String safeName = safeExportName(name);
        File out = null;
        try {
            File root = PhotoProvider.photoRoot(this);
            // 前缀 share_ 让 PhotoProvider.cleanup 在下次启动时按同一套 TTL 收回
            out = new File(root, "share_" + System.currentTimeMillis() + "_"
                    + Long.toHexString(Double.doubleToLongBits(Math.random())) + "_" + safeName);
            OutputStream stream = new FileOutputStream(out);
            stream.write(bytes);
            stream.close();
            Uri uri = PhotoProvider.uriForFile(this, out);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, (mime == null || mime.isEmpty()) ? "*/*" : mime);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            // Android 11+ 的包可见性会过滤 queryIntentActivities，这里只是额外补一层显式授权；
            // 真正的授权由 FLAG_GRANT_READ_URI_PERMISSION 在系统解析到目标时给出。
            for (ResolveInfo info : getPackageManager().queryIntentActivities(intent, 0)) {
                if (info.activityInfo != null) {
                    grantUriPermission(info.activityInfo.packageName, uri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION);
                }
            }
            startActivity(intent);
            Log.i(TAG, "shared " + safeName + " (" + bytes.length + " bytes) to another app");
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "no viewer app for " + safeName, e);
            Toast.makeText(this, "本机没有能打开这个类型的应用，已改为保存到本机",
                    Toast.LENGTH_LONG).show();
            startSave(safeName, mime, bytes);
        } catch (Exception e) {
            Log.w(TAG, "share failed", e);
            Toast.makeText(this, "交给其他应用失败，已改为保存到本机", Toast.LENGTH_SHORT).show();
            startSave(safeName, mime, bytes);
        }
    }

    /**
     * 交给外部应用时用的人可读文件名：只留最后一段、去掉路径分隔与非法字符。
     * PhotoProvider 的 URI token 只允许「相对文件名」，出现 / 反斜杠 或 .. 会被它自己拒绝。
     */
    private static String safeExportName(String name) {
        String base = name == null ? "" : name;
        int slash = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
        if (slash >= 0) {
            base = base.substring(slash + 1);
        }
        StringBuilder kept = new StringBuilder();
        for (int i = 0; i < base.length() && kept.length() < 120; i++) {
            char c = base.charAt(i);
            if (c < 0x20 || c == '/' || c == '\\' || c == ':' || c == '*' || c == '?'
                    || c == '"' || c == '<' || c == '>' || c == '|') {
                kept.append('_');
            } else {
                kept.append(c);
            }
        }
        String trimmed = kept.toString().replace("..", "_");
        return trimmed.isEmpty() ? "attachment" : trimmed;
    }

    /** 网页导出历史时调用：WebView 里 blob 下载不可靠，改用系统保存框 */
    private class AndroidHost {
        @JavascriptInterface
        public void saveFile(String name, String mime, String base64) {
            final byte[] bytes;
            try {
                bytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "保存失败",
                        Toast.LENGTH_SHORT).show());
                return;
            }
            runOnUiThread(() -> startSave(name, mime, bytes));
        }

        /**
         * 内置查看器的降级出口：「用其他应用打开」。
         * Web 侧把原件字节 base64 递过来，原生侧落到自家 cache/shots，用自家 PhotoProvider
         * 供出 content:// 并授权给接手的 Activity，再 ACTION_VIEW —— 与拍照用的是同一套授权做法。
         */
        @JavascriptInterface
        public void openWith(String name, String mime, String base64) {
            final byte[] bytes;
            try {
                bytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "读取附件失败，请重试",
                        Toast.LENGTH_SHORT).show());
                return;
            }
            runOnUiThread(() -> shareToOtherApps(name, mime, bytes));
        }

        @JavascriptInterface
        public void toast(String message) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, message,
                    Toast.LENGTH_SHORT).show());
        }
    }
}
