package com.deepseek.apiclient;

import android.content.res.AssetManager;
import android.util.Log;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 只监听 127.0.0.1 的极简静态服务器：把 assets/www 以稳定的 http 源提供给 WebView。
 * - 不依赖电脑 / 局域网；
 * - 固定端口保证 localStorage / IndexedDB 的源跨启动不变；
 * - http 源加载 http 学校网关不会触发混合内容限制（https 官方接口也可以正常请求）。
 */
public class LocalServer {
    private static final String TAG = "DeepSeekLocal";
    private final AssetManager assets;
    private final int port;
    private ServerSocket serverSocket;
    private ExecutorService pool;
    private Thread acceptThread;
    private volatile boolean running;

    public LocalServer(AssetManager assets, int port) {
        this.assets = assets;
        this.port = port;
    }

    public void start() throws IOException {
        serverSocket = new ServerSocket();
        serverSocket.setReuseAddress(true);
        serverSocket.bind(new InetSocketAddress("127.0.0.1", port));
        pool = Executors.newCachedThreadPool();
        running = true;
        acceptThread = new Thread(() -> {
            while (running) {
                try {
                    Socket client = serverSocket.accept();
                    pool.execute(() -> handle(client));
                } catch (IOException e) {
                    if (running) {
                        Log.w(TAG, "accept failed", e);
                    }
                }
            }
        }, "local-assets-accept");
        acceptThread.start();
    }

    public void stop() {
        running = false;
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {
                // 关闭失败不影响退出
            }
        }
        if (pool != null) {
            pool.shutdownNow();
        }
    }

    private void handle(Socket client) {
        try (Socket socket = client) {
            socket.setSoTimeout(15000);
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
            String requestLine = reader.readLine();
            if (requestLine == null) {
                return;
            }
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) {
                return;
            }
            String method = parts[0];
            String target = parts[1];
            // 静态资源只有 GET / HEAD，请求头读完即可
            String line;
            while ((line = reader.readLine()) != null && !line.isEmpty()) {
                // 忽略请求头
            }
            String path = target;
            int query = path.indexOf('?');
            if (query >= 0) {
                path = path.substring(0, query);
            }
            int hash = path.indexOf('#');
            if (hash >= 0) {
                path = path.substring(0, hash);
            }
            path = URLDecoder.decode(path, "UTF-8");
            if (path.isEmpty() || "/".equals(path)) {
                path = "/index.html";
            }
            byte[] body = null;
            if (!path.contains("..")) {
                try (InputStream in = assets.open("www" + path);
                     ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[8192];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                    }
                    body = out.toByteArray();
                } catch (IOException ignored) {
                    // 文件不存在，下面返回 404
                }
            }
            OutputStream out = socket.getOutputStream();
            if (body == null) {
                byte[] notFound = "Not found".getBytes(StandardCharsets.UTF_8);
                writeHead(out, 404, "Not Found", "text/plain; charset=utf-8",
                        notFound.length, "no-cache");
                if (!"HEAD".equals(method)) {
                    out.write(notFound);
                }
            } else {
                writeHead(out, 200, "OK", mimeType(path), body.length, cacheControl(path));
                if (!"HEAD".equals(method)) {
                    out.write(body);
                }
            }
            out.flush();
        } catch (Exception e) {
            Log.d(TAG, "request failed: " + e);
        }
    }

    private static void writeHead(OutputStream out, int code, String reason, String mime,
                                  int length, String cache) throws IOException {
        String head = "HTTP/1.1 " + code + " " + reason + "\r\n"
                + "Content-Type: " + mime + "\r\n"
                + "Content-Length: " + length + "\r\n"
                + "Cache-Control: " + cache + "\r\n"
                + "X-Content-Type-Options: nosniff\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.US_ASCII));
    }

    /** 入口/离线外壳不缓存，带 hash 的静态资源长缓存 */
    private static String cacheControl(String path) {
        String p = path.toLowerCase(Locale.US);
        if (p.endsWith(".html") || p.endsWith("sw.js") || p.endsWith(".webmanifest")) {
            return "no-cache";
        }
        return "public, max-age=86400";
    }

    private static String mimeType(String path) {
        String p = path.toLowerCase(Locale.US);
        if (p.endsWith(".html") || p.endsWith(".htm")) {
            return "text/html; charset=utf-8";
        }
        if (p.endsWith(".js") || p.endsWith(".mjs")) {
            return "application/javascript; charset=utf-8";
        }
        if (p.endsWith(".css")) {
            return "text/css; charset=utf-8";
        }
        if (p.endsWith(".json")) {
            return "application/json; charset=utf-8";
        }
        if (p.endsWith(".webmanifest")) {
            return "application/manifest+json; charset=utf-8";
        }
        if (p.endsWith(".png")) {
            return "image/png";
        }
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) {
            return "image/jpeg";
        }
        if (p.endsWith(".gif")) {
            return "image/gif";
        }
        if (p.endsWith(".webp")) {
            return "image/webp";
        }
        if (p.endsWith(".svg")) {
            return "image/svg+xml";
        }
        if (p.endsWith(".ico")) {
            return "image/x-icon";
        }
        if (p.endsWith(".woff")) {
            return "font/woff";
        }
        if (p.endsWith(".woff2")) {
            return "font/woff2";
        }
        if (p.endsWith(".ttf")) {
            return "font/ttf";
        }
        if (p.endsWith(".wasm")) {
            return "application/wasm";
        }
        if (p.endsWith(".txt") || p.endsWith(".md")) {
            return "text/plain; charset=utf-8";
        }
        return "application/octet-stream";
    }
}
