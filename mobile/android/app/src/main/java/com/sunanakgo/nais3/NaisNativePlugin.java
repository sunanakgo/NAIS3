package com.sunanakgo.nais3;

import android.Manifest;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.RequiresApi;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONException;

/**
 * Native calls for the page (src/renderer/src/browser/android/native.ts). Plugin methods
 * run on the bridge's background thread, so file writes here do not block the UI.
 */
@CapacitorPlugin(
    name = "NaisNative",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class NaisNativePlugin extends Plugin {

    private static final String FOLDER = "NAIS3";
    /** Thumbnails fit inside this square, as on desktop (src/main/images/storage.ts) */
    private static final int THUMB_SIZE = 640;
    private static final int THUMB_QUALITY = 90;
    private static final String THUMB_FOLDER = "thumbs";
    /** Set once Android no longer shows its notification permission dialog (notificationState) */
    private static final String NOTIFICATIONS_BLOCKED = "notificationsBlocked";

    private ActivityResultLauncher<IntentSenderRequest> trashLauncher;
    /** The trash call waiting for the system dialog; one at a time */
    private final AtomicReference<PluginCall> pendingTrash = new AtomicReference<>();
    /** Whether the app is in front, where the page itself says that the queue finished */
    private volatile boolean resumed;
    /** The notification's Stop, passed on to the page, which cancels the queue */
    private final Runnable generationStop = () -> notifyListeners("generationStop", new JSObject());

    @Override
    public void load() {
        // Registered while the bridge starts, before the activity is started, as the
        // activity result API requires
        trashLauncher = getBridge()
            .registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(), result -> {
                PluginCall call = pendingTrash.getAndSet(null);
                if (call == null) return;
                JSObject answer = new JSObject();
                answer.put("declined", result.getResultCode() != Activity.RESULT_OK);
                call.resolve(answer);
            });
        GenerationService.setStopListener(generationStop);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        resumed = true;
        GenerationService.resetTimeout();
        // The person is looking at the results now
        GenerationService.cancelDone(appContext());
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        resumed = false;
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        GenerationService.clearStopListener(generationStop);
    }

    /**
     * Saves base64 data as a new file: images in Pictures/NAIS3, anything else in
     * Download/NAIS3. A name that is taken gets a numbered variant; nothing is overwritten.
     * Resolves the file's uri and where it ended up, as a file manager shows it.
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
            result.put("path", shownPath(uri));
            call.resolve(result);
        } catch (IllegalArgumentException | IOException | SecurityException e) {
            call.reject("Could not save " + name, e);
        }
    }

    /**
     * Saves an image the app made, named as the desktop app names it, and a 640px WebP
     * thumbnail in the app's files. place "gallery" puts the image under Pictures/(folder),
     * where the gallery shows it; "app" keeps it in the app's own files under (folder).
     * The name is (stem).(ext), then (stem)_2 and so on; with numbered, it continues after
     * the highest number already in the folder, as scene images do. Nothing is overwritten.
     */
    @PluginMethod
    public void saveImage(PluginCall call) {
        String data = call.getString("data");
        String stem = call.getString("stem");
        String folder = safeFolder(call.getString("folder", ""));
        if (data == null || stem == null || folder.isEmpty()) {
            call.reject("saveImage needs data, folder and stem");
            return;
        }
        boolean gallery = "gallery".equals(call.getString("place", "gallery"));
        boolean numbered = Boolean.TRUE.equals(call.getBoolean("numbered", false));
        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            String extension = imageExtension(bytes);
            String safeStem = safeName(stem);
            Uri uri;
            if (gallery && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                String relativePath = Environment.DIRECTORY_PICTURES + "/" + folder;
                String name = pickName(mediaNames(relativePath), safeStem, extension, numbered);
                uri = insertMedia(
                    MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
                    relativePath,
                    name,
                    imageMime(extension),
                    bytes
                );
            } else {
                File root = gallery
                    ? getContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES)
                    : getContext().getFilesDir();
                if (root == null) throw new IOException("Shared storage is not available");
                File directory = new File(root, folder);
                if (!directory.isDirectory() && !directory.mkdirs()) {
                    throw new IOException("Could not create " + directory);
                }
                File file = new File(directory, pickName(fileNames(directory), safeStem, extension, numbered));
                writeNewFile(file, bytes);
                uri = Uri.fromFile(file);
            }
            JSObject result = new JSObject();
            result.put("uri", uri.toString());
            String thumb = writeThumbnail(bytes);
            result.put("thumb", thumb == null ? JSObject.NULL : thumb);
            call.resolve(result);
        } catch (IllegalArgumentException | IOException | SecurityException e) {
            call.reject("Could not save the image", e);
        }
    }

    /** Where saveImage's gallery folders are, as a person finds them in a file manager */
    @PluginMethod
    public void saveRoot(PluginCall call) {
        JSObject result = new JSObject();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            result.put("root", Environment.DIRECTORY_PICTURES);
        } else {
            File root = getContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES);
            result.put("root", root == null ? Environment.DIRECTORY_PICTURES : root.getAbsolutePath());
        }
        call.resolve(result);
    }

    /**
     * Asks the person, in the system dialog, to move gallery images (content:// uris) to the
     * trash. Android 10 and older have no trash: the images are kept and nothing is asked.
     * Resolves declined: true when the person cancels.
     */
    @PluginMethod
    public void trash(PluginCall call) {
        List<Uri> uris = new ArrayList<>();
        try {
            List<Object> values = call.getArray("uris", new JSArray()).toList();
            for (Object value : values) {
                Uri uri = Uri.parse(String.valueOf(value));
                if (ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) uris.add(uri);
            }
        } catch (JSONException e) {
            call.reject("trash needs a list of uris", e);
            return;
        }
        if (uris.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            JSObject result = new JSObject();
            result.put("declined", false);
            call.resolve(result);
            return;
        }
        // Drop gallery URIs already deleted outside the app so createTrashRequest does not reject
        List<Uri> existing = new ArrayList<>();
        for (Uri uri : uris) {
            if (mediaExists(uri)) existing.add(uri);
        }
        if (existing.isEmpty()) {
            JSObject result = new JSObject();
            result.put("declined", false);
            call.resolve(result);
            return;
        }
        if (!pendingTrash.compareAndSet(null, call)) {
            call.reject("Another trash request is waiting for an answer");
            return;
        }
        IntentSenderRequest request;
        try {
            request = trashRequest(existing);
        } catch (IllegalArgumentException | SecurityException e) {
            pendingTrash.compareAndSet(call, null);
            call.reject("Could not ask to move the images to the trash", e);
            return;
        }
        getActivity()
            .runOnUiThread(() -> {
                try {
                    trashLauncher.launch(request);
                } catch (RuntimeException e) {
                    if (pendingTrash.compareAndSet(call, null)) {
                        call.reject("Could not ask to move the images to the trash", e);
                    }
                }
            });
    }

    private boolean mediaExists(Uri uri) {
        try (
            Cursor cursor = getContext()
                .getContentResolver()
                .query(uri, new String[] { MediaStore.MediaColumns._ID }, null, null, null)
        ) {
            return cursor != null && cursor.moveToFirst();
        } catch (IllegalArgumentException | SecurityException e) {
            return false;
        }
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private IntentSenderRequest trashRequest(List<Uri> uris) {
        PendingIntent intent = MediaStore.createTrashRequest(getContext().getContentResolver(), uris, true);
        return new IntentSenderRequest.Builder(intent.getIntentSender()).build();
    }

    /**
     * Deletes files the app keeps for itself (thumbnails, unsaved images, library copies).
     * Anything outside the app's private files, such as gallery images, is left alone.
     */
    @PluginMethod
    public void deleteFiles(PluginCall call) {
        int deleted = 0;
        try {
            String own = getContext().getFilesDir().getCanonicalPath() + File.separator;
            List<Object> values = call.getArray("uris", new JSArray()).toList();
            for (Object value : values) {
                Uri uri = Uri.parse(String.valueOf(value));
                if (!"file".equals(uri.getScheme()) || uri.getPath() == null) continue;
                File file = new File(uri.getPath());
                if (!file.getCanonicalPath().startsWith(own)) continue;
                if (file.isFile() && file.delete()) deleted++;
            }
        } catch (JSONException | IOException e) {
            call.reject("deleteFiles needs a list of uris", e);
            return;
        }
        JSObject result = new JSObject();
        result.put("deleted", deleted);
        call.resolve(result);
    }

    /**
     * Whether the app may post notifications: "granted", "prompt" (Android can ask), or "denied"
     * (only the system settings can turn them on)
     */
    @PluginMethod
    public void notificationPermission(PluginCall call) {
        JSObject result = new JSObject();
        result.put("state", notificationState());
        call.resolve(result);
    }

    /** Asks for the notification permission (Android 13+) and resolves as notificationPermission */
    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (!"prompt".equals(notificationState())) {
            notificationPermission(call);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionAnswered");
    }

    @PermissionCallback
    private void notificationPermissionAnswered(PluginCall call) {
        // After a second refusal Android stops showing its dialog, and gives no reason to ask.
        // The same holds when it answered without a dialog, so a tap that showed nothing turns
        // into "denied", which leads to the settings
        boolean blocked =
            !NotificationManagerCompat.from(getContext()).areNotificationsEnabled() &&
            !getActivity().shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS);
        if (blocked) prefs().edit().putBoolean(NOTIFICATIONS_BLOCKED, true).apply();
        notificationPermission(call);
    }

    /** Opens the app's notification settings, where a declined permission can still be turned on */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        String app = getContext().getPackageName();
        Intent notifications = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, app);
        Intent details = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", app, null));
        getActivity()
            .runOnUiThread(() -> {
                try {
                    getActivity().startActivity(notifications);
                    call.resolve();
                } catch (ActivityNotFoundException e) {
                    try {
                        getActivity().startActivity(details);
                        call.resolve();
                    } catch (ActivityNotFoundException missing) {
                        call.reject("Could not open the notification settings", missing);
                    }
                }
            });
    }

    /**
     * Keeps the app running while the queue generates and shows how far it is in a
     * notification (GenerationService). Called again, it updates the notification. running is
     * false when Android did not let it start; generation goes on, but may stop in the background.
     */
    @PluginMethod
    public void showGeneration(PluginCall call) {
        GenerationService.Progress progress = new GenerationService.Progress(
            call.getString("title", ""),
            call.getString("text", ""),
            call.getString("stop", ""),
            call.getString("channel", ""),
            call.getInt("done", 0),
            call.getInt("total", 0)
        );
        JSObject result = new JSObject();
        result.put("running", GenerationService.show(appContext(), progress));
        call.resolve(result);
    }

    /** The queue is empty: removes the progress notification and lets the app sleep */
    @PluginMethod
    public void hideGeneration(PluginCall call) {
        GenerationService.hide();
        call.resolve();
    }

    /**
     * Says that the queue finished, when the app is not in front and notifications are on.
     * shown is false when nothing was posted.
     */
    @PluginMethod
    public void notifyDone(PluginCall call) {
        boolean shown =
            !resumed &&
            GenerationService.notifyDone(
                appContext(),
                call.getString("title", ""),
                call.getString("text", ""),
                Boolean.TRUE.equals(call.getBoolean("silent", true)),
                call.getString("channel", "")
            );
        JSObject result = new JSObject();
        result.put("shown", shown);
        call.resolve(result);
    }

    @PluginMethod
    public void moveToBack(PluginCall call) {
        getActivity()
            .runOnUiThread(() -> {
                getActivity().moveTaskToBack(true);
                call.resolve();
            });
    }

    private Context appContext() {
        return getContext().getApplicationContext();
    }

    /**
     * Read afresh on every check, since Android takes the permission back from an app left
     * unused for months. Capacitor's own record of a refusal outlives a grant in the settings
     * and such a reset, so a refusal is kept here instead and dropped once notifications are on.
     */
    private String notificationState() {
        SharedPreferences prefs = prefs();
        if (NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) {
            if (prefs.contains(NOTIFICATIONS_BLOCKED)) prefs.edit().remove(NOTIFICATIONS_BLOCKED).apply();
            return "granted";
        }
        // Before Android 13 there is no permission to ask for: notifications were turned off
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return "denied";
        // Held, yet notifications are off in the settings
        int permission = getContext().checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS);
        if (permission == PackageManager.PERMISSION_GRANTED) return "denied";
        return prefs.getBoolean(NOTIFICATIONS_BLOCKED, false) ? "denied" : "prompt";
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences("NaisNative", Context.MODE_PRIVATE);
    }

    private Uri write(String name, String mime, byte[] bytes) throws IOException {
        boolean image = mime.startsWith("image/");
        String directory = image ? Environment.DIRECTORY_PICTURES : Environment.DIRECTORY_DOWNLOADS;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            Uri collection = image
                ? MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            return insertMedia(collection, directory + "/" + FOLDER, name, mime, bytes);
        }

        // Android 8–9: the app's own folder needs no storage permission
        File root = getContext().getExternalFilesDir(directory);
        if (root == null) throw new IOException("Shared storage is not available");
        File folder = new File(root, FOLDER);
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("Could not create " + folder);
        File file = unusedFile(folder, name);
        writeNewFile(file, bytes);
        return Uri.fromFile(file);
    }

    /** Android 10+: a new media store entry. A taken name is renamed by the media store. */
    @RequiresApi(Build.VERSION_CODES.Q)
    private Uri insertMedia(Uri collection, String relativePath, String name, String mime, byte[] bytes)
        throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
        // Hidden from other apps until the bytes are written
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(collection, values);
        if (uri == null) throw new IOException("The media store did not accept " + name);
        try {
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IOException("Could not open " + uri);
                out.write(bytes);
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, values, null, null);
            return uri;
        } catch (Exception e) {
            // Drop the unfinished entry this call created
            try {
                resolver.delete(uri, null, null);
            } catch (RuntimeException ignored) {
                // Best effort cleanup; keep the original failure
            }
            throw e;
        }
    }

    /**
     * Where a file saveFile wrote is, as a file manager shows it: Download/NAIS3/name for a
     * media store entry (with the name the media store gave it), the full path for a file
     */
    private String shownPath(Uri uri) {
        if ("file".equals(uri.getScheme()) && uri.getPath() != null) return uri.getPath();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return uri.toString();
        String[] projection = { MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.DISPLAY_NAME };
        try (Cursor cursor = getContext().getContentResolver().query(uri, projection, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst()) return uri.toString();
            String folder = cursor.getString(0);
            String name = cursor.getString(1);
            if (folder == null || name == null) return uri.toString();
            return folder.endsWith("/") ? folder + name : folder + "/" + name;
        } catch (RuntimeException e) {
            return uri.toString();
        }
    }

    /**
     * Names of this app's images in a media store folder, lower-cased (shared storage
     * ignores case). Other apps' files are not visible, and the media store renames on a clash.
     */
    private Set<String> mediaNames(String relativePath) {
        Set<String> names = new HashSet<>();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return names;
        String[] projection = { MediaStore.MediaColumns.DISPLAY_NAME };
        try (
            Cursor cursor = getContext()
                .getContentResolver()
                .query(
                    MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
                    projection,
                    MediaStore.MediaColumns.RELATIVE_PATH + "=?",
                    new String[] { relativePath + "/" },
                    null
                )
        ) {
            if (cursor == null) return names;
            int column = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME);
            while (cursor.moveToNext()) {
                String name = cursor.getString(column);
                if (name != null) names.add(name.toLowerCase(Locale.ROOT));
            }
        }
        return names;
    }

    private static Set<String> fileNames(File directory) {
        Set<String> names = new HashSet<>();
        String[] list = directory.list();
        if (list == null) return names;
        for (String name : list) names.add(name.toLowerCase(Locale.ROOT));
        return names;
    }

    /**
     * The desktop naming (src/main/images/storage.ts): (stem).(ext), then (stem)_2 ...;
     * numbered starts after the highest of (stem).* (1) and (stem)_N.* in the folder.
     * taken holds lower-cased names.
     */
    private static String pickName(Set<String> taken, String stem, String extension, boolean numbered) {
        int start = 1;
        if (numbered) {
            int flags = Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE;
            Pattern first = Pattern.compile("^" + Pattern.quote(stem) + "\\.", flags);
            Pattern counted = Pattern.compile("^" + Pattern.quote(stem) + "_(\\d+)\\.", flags);
            int max = 0;
            for (String name : taken) {
                if (first.matcher(name).find()) max = Math.max(max, 1);
                Matcher match = counted.matcher(name);
                if (!match.find()) continue;
                try {
                    max = Math.max(max, Integer.parseInt(match.group(1)));
                } catch (NumberFormatException ignored) {
                    // A number too long to be one of ours
                }
            }
            start = max + 1;
        }
        for (int n = start;; n++) {
            String name = n <= 1 ? stem + "." + extension : stem + "_" + n + "." + extension;
            if (!taken.contains(name.toLowerCase(Locale.ROOT))) return name;
        }
    }

    /** Writes a file that must not exist yet */
    private static void writeNewFile(File file, byte[] bytes) throws IOException {
        if (!file.createNewFile()) throw new IOException(file + " already exists");
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        } catch (IOException e) {
            file.delete();
            throw e;
        }
    }

    /** A 640px WebP thumbnail in the app's files, as a file:// uri; null if it cannot be made */
    private String writeThumbnail(byte[] bytes) {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
        int width = bounds.outWidth;
        int height = bounds.outHeight;
        if (width <= 0 || height <= 0) return null;
        double scale = Math.min(1.0, Math.min((double) THUMB_SIZE / width, (double) THUMB_SIZE / height));
        int targetWidth = Math.max(1, (int) Math.round(width * scale));
        int targetHeight = Math.max(1, (int) Math.round(height * scale));
        // Decode at the smallest power-of-two reduction that is still at least the target size
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inSampleSize = 1;
        while (
            width / (options.inSampleSize * 2) >= targetWidth && height / (options.inSampleSize * 2) >= targetHeight
        ) {
            options.inSampleSize *= 2;
        }
        Bitmap decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (decoded == null) return null;
        Bitmap scaled = Bitmap.createScaledBitmap(decoded, targetWidth, targetHeight, true);
        File folder = new File(getContext().getFilesDir(), THUMB_FOLDER);
        File file = new File(folder, UUID.randomUUID() + ".webp");
        try {
            if (!folder.isDirectory() && !folder.mkdirs()) return null;
            try (FileOutputStream out = new FileOutputStream(file)) {
                if (scaled.compress(webpFormat(), THUMB_QUALITY, out)) return Uri.fromFile(file).toString();
            }
            file.delete();
            return null;
        } catch (IOException e) {
            file.delete();
            return null;
        } finally {
            if (scaled != decoded) scaled.recycle();
            decoded.recycle();
        }
    }

    @SuppressWarnings("deprecation")
    private static Bitmap.CompressFormat webpFormat() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
            ? Bitmap.CompressFormat.WEBP_LOSSY
            : Bitmap.CompressFormat.WEBP;
    }

    /** The extension for the image's actual format, judged by its leading bytes */
    private static String imageExtension(byte[] bytes) {
        if (
            bytes.length >= 12 &&
            bytes[0] == 'R' &&
            bytes[1] == 'I' &&
            bytes[2] == 'F' &&
            bytes[3] == 'F' &&
            bytes[8] == 'W' &&
            bytes[9] == 'E' &&
            bytes[10] == 'B' &&
            bytes[11] == 'P'
        ) {
            return "webp";
        }
        if (bytes.length >= 3 && (bytes[0] & 0xff) == 0xff && (bytes[1] & 0xff) == 0xd8 && (bytes[2] & 0xff) == 0xff) {
            return "jpg";
        }
        return "png";
    }

    private static String imageMime(String extension) {
        if (extension.equals("webp")) return "image/webp";
        if (extension.equals("jpg")) return "image/jpeg";
        return "image/png";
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

    /** "a/b/c" with each part made safe and empty parts dropped */
    private static String safeFolder(String folder) {
        StringBuilder path = new StringBuilder();
        for (String part : folder.split("/")) {
            if (part.trim().isEmpty()) continue;
            if (path.length() > 0) path.append('/');
            path.append(safeName(part));
        }
        return path.toString();
    }
}
