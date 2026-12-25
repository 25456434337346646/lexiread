package com.lexiread.app;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Native binary HTTP helper for presigned OSS PUT uploads (strictly omitting Content-Type
 * so Aliyun OSS / MinerU signatures match) and CORS-free binary ZIP downloads.
 */
@CapacitorPlugin(name = "BinaryTransfer")
public class BinaryTransferPlugin extends Plugin {

    private static final ExecutorService IO_POOL = Executors.newCachedThreadPool();

    @PluginMethod
    public void putBase64(PluginCall call) {
        String urlStr = call.getString("url");
        String base64 = call.getString("base64");
        if (urlStr == null || base64 == null) {
            call.reject("Missing url or base64 payload");
            return;
        }
        IO_POOL.execute(() -> {
            HttpURLConnection conn = null;
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod("PUT");
                conn.setDoOutput(true);
                conn.setConnectTimeout(30000);
                conn.setReadTimeout(180000);
                // Intentionally DO NOT set Content-Type (required by MinerU OSS presigned URLs)
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                    os.flush();
                }
                int status = conn.getResponseCode();
                JSObject ret = new JSObject();
                ret.put("status", status);
                if (status >= 400 && conn.getErrorStream() != null) {
                    ByteArrayOutputStream errBuf = new ByteArrayOutputStream();
                    byte[] tmp = new byte[4096];
                    int n;
                    while ((n = conn.getErrorStream().read(tmp)) != -1) {
                        errBuf.write(tmp, 0, n);
                    }
                    ret.put("error", errBuf.toString("UTF-8"));
                }
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Binary PUT failed: " + e.getMessage(), e);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void getBase64(PluginCall call) {
        String urlStr = call.getString("url");
        if (urlStr == null) {
            call.reject("Missing url");
            return;
        }
        IO_POOL.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(30000);
                conn.setReadTimeout(180000);
                conn.setRequestProperty("User-Agent", "LexiRead/1.3");
                int status = conn.getResponseCode();
                InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                if (is != null) {
                    byte[] tmp = new byte[16384];
                    int n;
                    while ((n = is.read(tmp)) != -1) {
                        buf.write(tmp, 0, n);
                    }
                    is.close();
                }
                JSObject ret = new JSObject();
                ret.put("status", status);
                if (status >= 200 && status < 300) {
                    ret.put("base64", Base64.encodeToString(buf.toByteArray(), Base64.NO_WRAP));
                } else {
                    ret.put("error", buf.toString("UTF-8"));
                }
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Binary GET failed: " + e.getMessage(), e);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }
}
