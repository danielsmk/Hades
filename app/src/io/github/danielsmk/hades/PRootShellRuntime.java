package io.github.danielsmk.hades;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.os.Build;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Installs the pinned Alpine guest and starts the Termux PRoot runtime locally. */
final class PRootShellRuntime {
    private static final Object INSTALL_LOCK = new Object();
    private static final String ROOTFS_VERSION = "alpine-3.25.1-aarch64";
    private static final String ROOTFS_ASSET = "alpine-minirootfs.tar.gz";

    private PRootShellRuntime() { }

    static File installRootfsIfNeeded(Context context) throws IOException {
        synchronized (INSTALL_LOCK) {
            ensureArm64();
            File versionDir = new File(new File(context.getFilesDir(), "hades-proot"), ROOTFS_VERSION);
            File rootfs = new File(versionDir, "rootfs");
            if (isCompleteRootfs(rootfs)) return rootfs;
            if (rootfs.exists()) {
                throw new IOException("Instalarea Alpine existentă este incompletă; păstrez datele existente. "
                        + "Șterge datele aplicației pentru o reinstalare curată.");
            }

            verifyNativeRuntime(context);
            if (!versionDir.exists() && !versionDir.mkdirs()) {
                throw new IOException("Nu pot crea directorul privat pentru Alpine");
            }
            File staging = new File(versionDir, "rootfs.installing");
            RootfsTarExtractor.deleteTreeNoFollow(staging.toPath());
            if (!staging.mkdirs()) throw new IOException("Nu pot crea directorul temporar Alpine");

            try {
                try (InputStream asset = context.getAssets().open(ROOTFS_ASSET)) {
                    RootfsTarExtractor.extractGzip(asset, staging);
                }
                verifyExtractedShell(staging);
                configureDns(context, staging);
                Path marker = new File(staging, ".hades-rootfs-version").toPath();
                Files.write(marker, (ROOTFS_VERSION + "\n").getBytes(StandardCharsets.UTF_8));
                if (!staging.renameTo(rootfs)) {
                    throw new IOException("Nu pot publica atomic instalarea Alpine verificată");
                }
            } catch (Exception failure) {
                try {
                    RootfsTarExtractor.deleteTreeNoFollow(staging.toPath());
                } catch (IOException cleanupFailure) {
                    failure.addSuppressed(cleanupFailure);
                }
                if (failure instanceof IOException) throw (IOException) failure;
                throw new IOException("Instalarea Alpine a eșuat", failure);
            }
            return rootfs;
        }
    }

    static Process startShell(Context context, File rootfs) throws IOException {
        ensureArm64();
        verifyNativeRuntime(context);
        File nativeDir = new File(context.getApplicationInfo().nativeLibraryDir);
        File proot = new File(nativeDir, "libproot.so");
        ProcessBuilder builder = new ProcessBuilder(PRootCommand.build(proot, rootfs));
        builder.redirectErrorStream(true);
        PRootCommand.configureEnvironment(builder, nativeDir);
        return builder.start();
    }

    private static boolean isCompleteRootfs(File rootfs) {
        File marker = new File(rootfs, ".hades-rootfs-version");
        if (!rootfs.isDirectory() || !marker.isFile()) return false;
        try {
            String version = new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8).trim();
            File guestShell = new File(rootfs, "bin/sh");
            return ROOTFS_VERSION.equals(version)
                    && (Files.exists(guestShell.toPath(), LinkOption.NOFOLLOW_LINKS)
                    || Files.isSymbolicLink(guestShell.toPath()));
        } catch (IOException ignored) {
            return false;
        }
    }

    private static void verifyExtractedShell(File rootfs) throws IOException {
        Path guestShell = new File(rootfs, "bin/sh").toPath();
        if (!Files.exists(guestShell, LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(guestShell)) {
            throw new IOException("Arhiva Alpine nu conține /bin/sh");
        }
        if (!new File(rootfs, "bin/busybox").isFile()) {
            throw new IOException("Arhiva Alpine nu conține /bin/busybox");
        }
    }

    private static void ensureArm64() throws IOException {
        if (!Arrays.asList(Build.SUPPORTED_ABIS).contains("arm64-v8a")) {
            throw new IOException("PRoot Shell v0.20 este disponibil doar pe dispozitive ARM64 (arm64-v8a)");
        }
    }

    private static void verifyNativeRuntime(Context context) throws IOException {
        File nativeDir = new File(context.getApplicationInfo().nativeLibraryDir);
        requireRuntimeFile(new File(nativeDir, "libproot.so"), true);
        requireRuntimeFile(new File(nativeDir, "libproot-loader.so"), true);
        requireRuntimeFile(new File(nativeDir, "libproot-loader32.so"), true);
        requireRuntimeFile(new File(nativeDir, "libandroid-shmem.so"), false);
        requireRuntimeFile(new File(nativeDir, "libtalloc.so"), false);
    }

    private static void requireRuntimeFile(File file, boolean executable) throws IOException {
        if (!file.isFile() || !file.canRead()) {
            throw new IOException("Lipsește runtime PRoot extras de Android: " + file.getName());
        }
        if (executable && !file.canExecute()) {
            throw new IOException("Runtime-ul PRoot nu este executabil: " + file.getName());
        }
    }

    private static void configureDns(Context context, File rootfs) throws IOException {
        List<String> servers = new ArrayList<>();
        try {
            ConnectivityManager manager = (ConnectivityManager)
                    context.getSystemService(Context.CONNECTIVITY_SERVICE);
            Network active = manager == null ? null : manager.getActiveNetwork();
            LinkProperties properties = active == null || manager == null
                    ? null : manager.getLinkProperties(active);
            if (properties != null && properties.getDnsServers() != null) {
                for (java.net.InetAddress address : properties.getDnsServers()) {
                    String host = address.getHostAddress();
                    if (host != null && !host.isEmpty()) servers.add(host);
                }
            }
        } catch (SecurityException ignored) {
            // The public DNS fallback keeps the local shell usable if OEM policy blocks this query.
        }
        if (servers.isEmpty()) {
            servers.add("8.8.8.8");
            servers.add("8.8.4.4");
        }
        File etc = new File(rootfs, "etc");
        if (!etc.isDirectory() || Files.isSymbolicLink(etc.toPath())) {
            throw new IOException("Directorul /etc din Alpine nu este sigur");
        }
        Path resolv = new File(etc, "resolv.conf").toPath();
        if (Files.exists(resolv, LinkOption.NOFOLLOW_LINKS)) Files.delete(resolv);
        StringBuilder text = new StringBuilder();
        for (String server : servers) text.append("nameserver ").append(server).append('\n');
        Files.write(resolv, text.toString().getBytes(StandardCharsets.UTF_8));
    }
}
