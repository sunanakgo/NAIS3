package com.sunanakgo.nais3;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

/**
 * Native calls for the page (src/renderer/src/browser/android/native.ts). Plugin methods
 * run on the bridge's background thread, so file writes here do not block the UI.
 */
@CapacitorPlugin(name = "NaisNative")
public class NaisNativePlugin extends Plugin {

    private static final String FOLDER = "NAIS3";

    /**
     * Saves base64 data as a new file: images in Pictures/NAIS3, anything else in
     * Download/NAIS3. A name that is taken gets a numbered variant; nothing is overwritten.
     */
    @PluginMethod
    public void saveFile(PluginCall call) {
        String data = call.getString("data");
        String name = call.getString("name");
        if (data == null || name == null) {
            call.reject("saveFile needs data and name");
            return;
        }
        String mime = baseMime(call.getString("mime", "application/octet-stream"));
        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            Uri uri = write(safeName(name), mime, bytes);
            JSObject result = new JSObject();
            result.put("uri", uri.toString());
            call.resolve(result);
        } catch (IllegalArgumentException | IOException | SecurityException e) {
            call.reject("Could not save " + name, e);
        }
    }

    @PluginMethod
    public void moveToBack(PluginCall call) {
        getActivity()
            .runOnUiThread(() -> {
                getActivity().moveTaskToBack(true);
                call.resolve();
            });
    }

    private Uri write(String name, String mime, byte[] bytes) throws IOException {
        boolean image = mime.startsWith("image/");
        String directory = image ? Environment.DIRECTORY_PICTURES : Environment.DIRECTORY_DOWNLOADS;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContext().getContentResolver();
            Uri collection = image
                ? MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, directory + "/" + FOLDER);
            // Hidden from other apps until the bytes are written
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri uri = resolver.insert(collection, values);
            if (uri == null) throw new IOException("The media store did not accept " + name);
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IOException("Could not open " + uri);
                out.write(bytes);
            } catch (IOException e) {
                // Drop the unfinished entry this call created
                resolver.delete(uri, null, null);
                throw e;
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
            return uri;
        }

        // Android 8–9: the app's own folder needs no storage permission
        File root = getContext().getExternalFilesDir(directory);
        if (root == null) throw new IOException("Shared storage is not available");
        File folder = new File(root, FOLDER);
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("Could not create " + folder);
        File file = unusedFile(folder, name);
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
        return Uri.fromFile(file);
    }

    private static File unusedFile(File folder, String name) {
        File file = new File(folder, name);
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String extension = dot > 0 ? name.substring(dot) : "";
        for (int n = 1; file.exists(); n++) file = new File(folder, stem + " (" + n + ")" + extension);
        return file;
    }

    /** "text/plain;charset=utf-8" → "text/plain" */
    private static String baseMime(String mime) {
        String base = mime.split(";", 2)[0].trim();
        return base.isEmpty() ? "application/octet-stream" : base;
    }

    /** The page's suggested name, without anything that would leave the folder */
    private static String safeName(String name) {
        String safe = name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_").trim();
        if (safe.isEmpty() || safe.equals(".") || safe.equals("..")) return "nais3";
        return safe;
    }
}
