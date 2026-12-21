package io.github.danielsmk.hades;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Builds the fixed local guest command; callers never inject host bind paths. */
final class PRootCommand {
    private PRootCommand() { }

    static List<String> build(File prootBinary, File rootfs) {
        List<String> command = new ArrayList<>();
        command.add(prootBinary.getAbsolutePath());
        command.add("-0");
        command.add("--link2symlink");
        command.add("--kill-on-exit");
        command.add("-r");
        command.add(rootfs.getAbsolutePath());
        command.add("-b");
        command.add("/dev");
        command.add("-b");
        command.add("/proc");
        command.add("-b");
        command.add("/sys");
        command.add("-w");
        command.add("/root");
        command.add("/bin/busybox");
        command.add("env");
        command.add("-u");
        command.add("LD_LIBRARY_PATH");
        command.add("-u");
        command.add("PROOT_LOADER");
        command.add("-u");
        command.add("PROOT_LOADER_32");
        command.add("HOME=/root");
        command.add("PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
        command.add("TERM=dumb");
        command.add("NO_COLOR=1");
        command.add("LANG=C.UTF-8");
        command.add("CHARSET=UTF-8");
        command.add("/bin/sh");
        return command;
    }

    static void configureEnvironment(ProcessBuilder builder, File nativeLibraryDir) {
        Map<String, String> environment = builder.environment();
        environment.clear();
        String nativePath = nativeLibraryDir.getAbsolutePath();
        environment.put("LD_LIBRARY_PATH", nativePath);
        environment.put("PROOT_LOADER", new File(nativeLibraryDir, "libproot-loader.so").getAbsolutePath());
        environment.put("PROOT_LOADER_32", new File(nativeLibraryDir, "libproot-loader32.so").getAbsolutePath());
    }
}
