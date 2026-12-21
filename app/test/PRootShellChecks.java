package io.github.danielsmk.hades;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import java.util.zip.GZIPOutputStream;

/** Dependency-free deterministic checks for the PRoot command and Alpine tar extractor. */
public final class PRootShellChecks {
    private static final int BLOCK = 512;

    private PRootShellChecks() { }

    public static void main(String[] args) throws Exception {
        testFixedCommandAndEnvironment();
        testRegularFileAndExactPermissions();
        testValidSymlink();
        testTraversalAndAbsolutePathRejected();
        testSymlinkParentWriteRejected();
        testHardlinkParentReadRejected();
        testBadChecksumRejected();
        int passed = 7;
        if (args.length == 1) {
            testPinnedRootfs(new File(args[0]).toPath());
            passed++;
        }
        System.out.println("PRootShellChecks: " + passed + " passed");
    }

    private static void testFixedCommandAndEnvironment() {
        File binary = new File("/app/lib/libproot.so");
        File rootfs = new File("/app/files/rootfs");
        List<String> expected = Arrays.asList(
                "/app/lib/libproot.so", "-0", "--link2symlink", "--kill-on-exit", "-r",
                "/app/files/rootfs", "-b", "/dev", "-b", "/proc", "-b", "/sys",
                "-w", "/root", "/bin/busybox", "env", "-u", "LD_LIBRARY_PATH", "-u",
                "PROOT_LOADER", "-u", "PROOT_LOADER_32", "HOME=/root",
                "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                "TERM=dumb", "NO_COLOR=1", "LANG=C.UTF-8", "CHARSET=UTF-8", "/bin/sh");
        equal(expected, PRootCommand.build(binary, rootfs), "PRoot command args");
        ProcessBuilder builder = new ProcessBuilder("ignored");
        builder.environment().put("ANDROID_SECRET", "must-not-leak");
        PRootCommand.configureEnvironment(builder, new File("/app/lib"));
        equal("/app/lib/libproot-loader.so", builder.environment().get("PROOT_LOADER"), "loader env");
        equal("/app/lib/libproot-loader32.so", builder.environment().get("PROOT_LOADER_32"), "32-bit loader env");
        equal("/app/lib", builder.environment().get("LD_LIBRARY_PATH"), "native library path");
        check(!builder.environment().containsKey("ANDROID_SECRET"), "host variable leaked to PRoot");
        equal(3, builder.environment().size(), "only required loader variables are passed to PRoot");
    }

    private static void testRegularFileAndExactPermissions() throws Exception {
        Path parent = Files.createTempDirectory("hades-proot-test-");
        Path root = parent.resolve("rootfs");
        Files.createDirectory(root);
        List<Entry> entries = Arrays.asList(
                Entry.directory("etc", 0755),
                Entry.file("etc/hello.txt", "alpine".getBytes(StandardCharsets.UTF_8), 0600));
        RootfsTarExtractor.extractGzip(new ByteArrayInputStream(gzipTar(entries)), root.toFile());
        equal("alpine", new String(Files.readAllBytes(root.resolve("etc/hello.txt")), StandardCharsets.UTF_8),
                "extracted contents");
        Set<PosixFilePermission> expected = EnumSet.of(
                PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE);
        equal(expected, Files.getPosixFilePermissions(root.resolve("etc/hello.txt")), "mode 0600");
        RootfsTarExtractor.deleteTreeNoFollow(parent);
    }

    private static void testValidSymlink() throws Exception {
        Path root = newRoot();
        RootfsTarExtractor.extractGzip(new ByteArrayInputStream(gzipTar(Arrays.asList(
                Entry.symlink("bin/sh", "busybox")))), root.toFile());
        check(Files.isSymbolicLink(root.resolve("bin/sh")), "expected extracted symlink");
        equal("busybox", Files.readSymbolicLink(root.resolve("bin/sh")).toString(), "symlink target");
        RootfsTarExtractor.deleteTreeNoFollow(root.getParent());
    }

    private static void testTraversalAndAbsolutePathRejected() throws Exception {
        for (String path : Arrays.asList("../hades-escape", "/tmp/hades-absolute")) {
            Path root = newRoot();
            try {
                RootfsTarExtractor.extractGzip(new ByteArrayInputStream(gzipTar(Arrays.asList(
                        Entry.file(path, new byte[] {1}, 0644)))), root.toFile());
                throw new AssertionError("Expected unsafe path rejection: " + path);
            } catch (IOException expected) {
                check(expected.getMessage().contains("Cale"), "unexpected path rejection: " + expected);
            } finally {
                RootfsTarExtractor.deleteTreeNoFollow(root.getParent());
            }
        }
    }

    private static void testSymlinkParentWriteRejected() throws Exception {
        Path parent = Files.createTempDirectory("hades-proot-link-");
        Path root = parent.resolve("rootfs");
        Files.createDirectory(root);
        try {
            RootfsTarExtractor.extractGzip(new ByteArrayInputStream(gzipTar(Arrays.asList(
                    Entry.symlink("portal", parent.toString()),
                    Entry.file("portal/escaped", new byte[] {1}, 0644)))), root.toFile());
            throw new AssertionError("Expected symlink-parent write rejection");
        } catch (IOException expected) {
            check(!Files.exists(parent.resolve("escaped")), "archive wrote through symlink parent");
        } finally {
            RootfsTarExtractor.deleteTreeNoFollow(parent);
        }
    }

    private static void testHardlinkParentReadRejected() throws Exception {
        Path parent = Files.createTempDirectory("hades-proot-hardlink-");
        Path root = parent.resolve("rootfs");
        Files.createDirectory(root);
        Path outside = parent.resolve("secret");
        Files.write(outside, "do-not-read".getBytes(StandardCharsets.UTF_8));
        try {
            RootfsTarExtractor.extractGzip(new ByteArrayInputStream(gzipTar(Arrays.asList(
                    Entry.symlink("portal", parent.toString()),
                    Entry.hardlink("inside", "portal/secret")))), root.toFile());
            throw new AssertionError("Expected hardlink parent-symlink rejection");
        } catch (IOException expected) {
            check(!Files.exists(root.resolve("inside")), "hardlink read through symlink parent");
        } finally {
            RootfsTarExtractor.deleteTreeNoFollow(parent);
        }
    }

    private static void testBadChecksumRejected() throws Exception {
        byte[] tar = rawTar(Arrays.asList(Entry.file("bad.txt", new byte[] {1}, 0644)));
        tar[0] ^= 1;
        Path root = newRoot();
        try {
            RootfsTarExtractor.extractGzip(new ByteArrayInputStream(gzip(tar)), root.toFile());
            throw new AssertionError("Expected tar checksum rejection");
        } catch (IOException expected) {
            check(expected.getMessage().contains("Checksum"), "unexpected checksum failure: " + expected);
        } finally {
            RootfsTarExtractor.deleteTreeNoFollow(root.getParent());
        }
    }

    private static void testPinnedRootfs(Path archive) throws Exception {
        Path parent = Files.createTempDirectory("hades-alpine-rootfs-");
        Path root = parent.resolve("rootfs");
        Files.createDirectory(root);
        try (FileInputStream input = new FileInputStream(archive.toFile())) {
            RootfsTarExtractor.extractGzip(input, root.toFile());
            check(Files.isSymbolicLink(root.resolve("bin/sh")), "pinned Alpine /bin/sh symlink is missing");
            equal("/bin/busybox", Files.readSymbolicLink(root.resolve("bin/sh")).toString(),
                    "pinned Alpine /bin/sh target");
            check(Files.isRegularFile(root.resolve("bin/busybox")), "pinned Alpine busybox is missing");
            check(!Files.exists(root.resolve("etc/resolv.conf")), "expected DNS setup to create resolv.conf at install");
            Set<PosixFilePermission> rootMode = EnumSet.of(
                    PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE,
                    PosixFilePermission.OWNER_EXECUTE);
            equal(rootMode, Files.getPosixFilePermissions(root.resolve("root")), "Alpine /root mode 0700");
        } finally {
            RootfsTarExtractor.deleteTreeNoFollow(parent);
        }
    }

    private static Path newRoot() throws IOException {
        Path parent = Files.createTempDirectory("hades-proot-test-");
        Path root = parent.resolve("rootfs");
        Files.createDirectory(root);
        return root;
    }

    private static byte[] gzipTar(List<Entry> entries) throws IOException {
        return gzip(rawTar(entries));
    }

    private static byte[] gzip(byte[] raw) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        try (GZIPOutputStream gzip = new GZIPOutputStream(output)) {
            gzip.write(raw);
        }
        return output.toByteArray();
    }

    private static byte[] rawTar(List<Entry> entries) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        for (Entry entry : entries) {
            byte[] header = new byte[BLOCK];
            putString(header, 0, 100, entry.name);
            putOctal(header, 100, 8, entry.mode);
            putOctal(header, 108, 8, 0);
            putOctal(header, 116, 8, 0);
            putOctal(header, 124, 12, entry.data.length);
            putOctal(header, 136, 12, 1);
            Arrays.fill(header, 148, 156, (byte) ' ');
            header[156] = (byte) entry.type;
            putString(header, 157, 100, entry.linkName);
            putString(header, 257, 6, "ustar\0");
            putString(header, 263, 2, "00");
            long checksum = 0;
            for (byte value : header) checksum += value & 0xff;
            String checksumText = String.format(java.util.Locale.ROOT, "%06o", checksum);
            putString(header, 148, 6, checksumText);
            header[154] = 0;
            header[155] = (byte) ' ';
            output.write(header);
            output.write(entry.data);
            int padding = (BLOCK - entry.data.length % BLOCK) % BLOCK;
            output.write(new byte[padding]);
        }
        output.write(new byte[BLOCK * 2]);
        return output.toByteArray();
    }

    private static void putString(byte[] target, int offset, int length, String value) {
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > length) throw new IllegalArgumentException("tar field too long: " + value);
        System.arraycopy(bytes, 0, target, offset, bytes.length);
    }

    private static void putOctal(byte[] target, int offset, int length, long value) {
        String text = String.format(java.util.Locale.ROOT, "%0" + (length - 1) + "o", value);
        if (text.length() > length - 1) throw new IllegalArgumentException("tar octal field overflow");
        putString(target, offset, length - 1, text);
        target[offset + length - 1] = 0;
    }

    private static void equal(Object expected, Object actual, String label) {
        if (!expected.equals(actual)) throw new AssertionError(label + ": expected " + expected + ", got " + actual);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    private static final class Entry {
        final String name;
        final int mode;
        final byte type;
        final String linkName;
        final byte[] data;

        private Entry(String name, int mode, byte type, String linkName, byte[] data) {
            this.name = name;
            this.mode = mode;
            this.type = type;
            this.linkName = linkName;
            this.data = data;
        }

        static Entry directory(String name, int mode) {
            return new Entry(name, mode, (byte) '5', "", new byte[0]);
        }

        static Entry file(String name, byte[] data, int mode) {
            return new Entry(name, mode, (byte) '0', "", data);
        }

        static Entry symlink(String name, String target) {
            return new Entry(name, 0777, (byte) '2', target, new byte[0]);
        }

        static Entry hardlink(String name, String target) {
            return new Entry(name, 0644, (byte) '1', target, new byte[0]);
        }
    }
}
