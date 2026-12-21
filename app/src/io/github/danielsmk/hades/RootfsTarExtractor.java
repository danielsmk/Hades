package io.github.danielsmk.hades;

import java.io.EOFException;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.nio.file.attribute.PosixFilePermission;
import java.util.zip.GZIPInputStream;

/** Safe, dependency-free extractor for the pinned Alpine mini-rootfs tar.gz. */
final class RootfsTarExtractor {
    private static final int BLOCK_SIZE = 512;
    private static final int MAX_ENTRIES = 100_000;
    private static final long MAX_ENTRY_BYTES = 64L * 1024L * 1024L;
    private static final long MAX_TOTAL_BYTES = 256L * 1024L * 1024L;

    private RootfsTarExtractor() { }

    static void extractGzip(InputStream compressed, File destination) throws IOException {
        Path root = destination.toPath().toAbsolutePath().normalize();
        if (Files.exists(root, LinkOption.NOFOLLOW_LINKS)) {
            if (Files.isSymbolicLink(root) || !Files.isDirectory(root, LinkOption.NOFOLLOW_LINKS)) {
                throw new IOException("Destinația rootfs nu este un director sigur");
            }
        } else {
            Files.createDirectories(root);
        }

        Map<Path, Integer> directoryModes = new HashMap<>();
        long totalBytes = 0;
        int entries = 0;
        try (InputStream gzip = new GZIPInputStream(compressed)) {
            byte[] header = new byte[BLOCK_SIZE];
            while (true) {
                int count = readBlock(gzip, header);
                if (count == 0 || isZeroBlock(header)) break;
                if (count != BLOCK_SIZE) throw new EOFException("Antet tar trunchiat");
                verifyChecksum(header);
                if (++entries > MAX_ENTRIES) throw new IOException("Arhiva rootfs are prea multe intrări");

                String name = field(header, 0, 100);
                String prefix = field(header, 345, 155);
                String fullName = prefix.isEmpty() ? name : prefix + "/" + name;
                if (fullName.isEmpty()) throw new IOException("Intrare tar fără nume");
                long mode = octal(header, 100, 8);
                long size = octal(header, 124, 12);
                if (size < 0 || size > MAX_ENTRY_BYTES || totalBytes + size > MAX_TOTAL_BYTES) {
                    throw new IOException("Limită de dimensiune depășită la " + fullName);
                }
                char type = (char) (header[156] & 0xff);
                String linkName = field(header, 157, 100);
                Path output = safeEntryPath(root, fullName);

                switch (type) {
                    case '\0':
                    case '0':
                        ensureSafeParents(root, output.getParent());
                        deleteLeafIfPresent(output);
                        try (OutputStream file = Files.newOutputStream(output,
                                StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)) {
                            copyExactly(gzip, file, size);
                        }
                        skipPadding(gzip, size);
                        totalBytes += size;
                        applyFileMode(output, mode);
                        continue;
                    case '5':
                        ensureDirectories(root, output);
                        directoryModes.put(output, (int) mode);
                        break;
                    case '2':
                        ensureSafeParents(root, output.getParent());
                        deleteLeafIfPresent(output);
                        if (linkName.isEmpty() || linkName.indexOf('\0') >= 0) {
                            throw new IOException("Țintă symlink invalidă pentru " + fullName);
                        }
                        // Absolute targets are valid Linux-rootfs links (e.g. /bin/busybox).
                        // No extraction operation follows the link; descendants are rejected by
                        // ensureSafeParents if the archive tries to write through this path.
                        Files.createSymbolicLink(output, Paths.get(linkName));
                        break;
                    case '1':
                        ensureSafeParents(root, output.getParent());
                        Path hardTarget = safeEntryPath(root, linkName);
                        ensureSafeParents(root, hardTarget.getParent());
                        if (Files.isSymbolicLink(hardTarget)
                                || !Files.isRegularFile(hardTarget, LinkOption.NOFOLLOW_LINKS)) {
                            throw new IOException("Țintă hardlink invalidă pentru " + fullName);
                        }
                        deleteLeafIfPresent(output);
                        Files.copy(hardTarget, output, StandardCopyOption.COPY_ATTRIBUTES);
                        applyFileMode(output, mode);
                        break;
                    default:
                        throw new IOException("Tip tar nesuportat " + Integer.toHexString(type)
                                + " pentru " + fullName);
                }
                if (size > 0) {
                    skipExactly(gzip, size);
                    totalBytes += size;
                }
                skipPadding(gzip, size);
            }
        }

        List<Map.Entry<Path, Integer>> directories = new ArrayList<>(directoryModes.entrySet());
        directories.sort(Comparator.comparingInt((Map.Entry<Path, Integer> e) -> e.getKey().getNameCount()).reversed());
        for (Map.Entry<Path, Integer> entry : directories) applyFileMode(entry.getKey(), entry.getValue());
    }

    static void deleteTreeNoFollow(Path path) throws IOException {
        if (!Files.exists(path, LinkOption.NOFOLLOW_LINKS)) return;
        if (Files.isSymbolicLink(path) || !Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) {
            Files.deleteIfExists(path);
            return;
        }
        try (DirectoryStream<Path> children = Files.newDirectoryStream(path)) {
            for (Path child : children) deleteTreeNoFollow(child);
        }
        Files.deleteIfExists(path);
    }

    private static Path safeEntryPath(Path root, String rawName) throws IOException {
        String name = rawName;
        while (name.startsWith("./")) name = name.substring(2);
        if (name.isEmpty() || name.equals(".")) return root;
        if (name.startsWith("/") || name.indexOf('\0') >= 0) {
            throw new IOException("Cale absolută/nulă în arhiva rootfs: " + rawName);
        }
        String[] parts = name.split("/");
        for (String part : parts) {
            if (part.equals("..")) throw new IOException("Cale traversal în arhiva rootfs: " + rawName);
        }
        Path relative = Paths.get(name).normalize();
        if (relative.isAbsolute() || relative.startsWith("..")) {
            throw new IOException("Cale în afara rootfs: " + rawName);
        }
        Path result = root.resolve(relative).normalize();
        if (!result.startsWith(root)) throw new IOException("Cale în afara rootfs: " + rawName);
        return result;
    }

    private static void ensureDirectories(Path root, Path directory) throws IOException {
        if (directory == null) return;
        Path current = root;
        for (Path part : root.relativize(directory)) {
            current = current.resolve(part);
            if (Files.exists(current, LinkOption.NOFOLLOW_LINKS)) {
                if (Files.isSymbolicLink(current) || !Files.isDirectory(current, LinkOption.NOFOLLOW_LINKS)) {
                    throw new IOException("Părinte nesigur în arhiva rootfs: " + current);
                }
            } else {
                Files.createDirectory(current);
            }
        }
    }

    private static void ensureSafeParents(Path root, Path parent) throws IOException {
        ensureDirectories(root, parent);
    }

    private static void deleteLeafIfPresent(Path path) throws IOException {
        if (!Files.exists(path, LinkOption.NOFOLLOW_LINKS)) return;
        if (Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS) && !Files.isSymbolicLink(path)) {
            throw new IOException("Intrare tar încearcă să înlocuiască un director: " + path);
        }
        Files.delete(path);
    }

    private static void applyFileMode(Path path, long mode) throws IOException {
        Set<PosixFilePermission> permissions = EnumSet.noneOf(PosixFilePermission.class);
        if ((mode & 0400) != 0) permissions.add(PosixFilePermission.OWNER_READ);
        if ((mode & 0200) != 0) permissions.add(PosixFilePermission.OWNER_WRITE);
        if ((mode & 0100) != 0) permissions.add(PosixFilePermission.OWNER_EXECUTE);
        if ((mode & 0040) != 0) permissions.add(PosixFilePermission.GROUP_READ);
        if ((mode & 0020) != 0) permissions.add(PosixFilePermission.GROUP_WRITE);
        if ((mode & 0010) != 0) permissions.add(PosixFilePermission.GROUP_EXECUTE);
        if ((mode & 0004) != 0) permissions.add(PosixFilePermission.OTHERS_READ);
        if ((mode & 0002) != 0) permissions.add(PosixFilePermission.OTHERS_WRITE);
        if ((mode & 0001) != 0) permissions.add(PosixFilePermission.OTHERS_EXECUTE);
        try {
            Files.setPosixFilePermissions(path, permissions);
        } catch (UnsupportedOperationException unsupported) {
            throw new IOException("Sistemul de fișiere nu acceptă permisiuni POSIX pentru " + path, unsupported);
        }
    }

    private static int readBlock(InputStream input, byte[] block) throws IOException {
        int offset = 0;
        while (offset < block.length) {
            int count = input.read(block, offset, block.length - offset);
            if (count < 0) return offset;
            if (count == 0) continue;
            offset += count;
        }
        return offset;
    }

    private static boolean isZeroBlock(byte[] block) {
        for (byte value : block) if (value != 0) return false;
        return true;
    }

    private static void verifyChecksum(byte[] header) throws IOException {
        long expected = octal(header, 148, 8);
        long actual = 0;
        for (int i = 0; i < header.length; i++) {
            actual += (i >= 148 && i < 156) ? 32 : (header[i] & 0xff);
        }
        if (actual != expected) throw new IOException("Checksum tar invalid");
    }

    private static long octal(byte[] bytes, int offset, int length) throws IOException {
        String value = field(bytes, offset, length).trim();
        if (value.isEmpty()) return 0;
        long parsed = 0;
        for (int i = 0; i < value.length(); i++) {
            char digit = value.charAt(i);
            if (digit < '0' || digit > '7') throw new IOException("Câmp octal tar invalid");
            parsed = (parsed << 3) + (digit - '0');
        }
        return parsed;
    }

    private static String field(byte[] bytes, int offset, int length) {
        int end = offset;
        int limit = Math.min(bytes.length, offset + length);
        while (end < limit && bytes[end] != 0) end++;
        return new String(bytes, offset, end - offset, java.nio.charset.StandardCharsets.UTF_8);
    }

    private static void copyExactly(InputStream input, OutputStream output, long size) throws IOException {
        byte[] buffer = new byte[16 * 1024];
        long remaining = size;
        while (remaining > 0) {
            int count = input.read(buffer, 0, (int) Math.min(buffer.length, remaining));
            if (count < 0) throw new EOFException("Fișier tar trunchiat");
            if (count == 0) continue;
            output.write(buffer, 0, count);
            remaining -= count;
        }
    }

    private static void skipExactly(InputStream input, long size) throws IOException {
        long remaining = size;
        byte[] buffer = new byte[8192];
        while (remaining > 0) {
            int count = input.read(buffer, 0, (int) Math.min(buffer.length, remaining));
            if (count < 0) throw new EOFException("Intrare tar trunchiată");
            if (count == 0) continue;
            remaining -= count;
        }
    }

    private static void skipPadding(InputStream input, long size) throws IOException {
        int padding = (int) ((BLOCK_SIZE - (size % BLOCK_SIZE)) % BLOCK_SIZE);
        skipExactly(input, padding);
    }
}
