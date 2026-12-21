package io.github.danielsmk.hades;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;

public final class BrowserResponseStreamChecks {
    private static int checks;

    private static void check(boolean value, String message) {
        checks++;
        if (!value) throw new AssertionError(message);
    }

    private static final class Tracked extends ByteArrayInputStream {
        int closes;
        Tracked() { super(new byte[]{1, 2, 3}); }
        @Override public void close() throws IOException { closes++; super.close(); }
    }

    public static void main(String[] args) throws Exception {
        Tracked success = new Tracked();
        InputStream transferred = BrowserResponseStream.transfer(success, body -> body);
        check(transferred == success && success.closes == 0, "successful construction transfers body ownership");

        Tracked failed = new Tracked();
        try {
            BrowserResponseStream.transfer(failed, body -> { throw new IOException("construction failure"); });
            throw new AssertionError("consumer failure expected");
        } catch (IOException expected) {
            check(failed.closes == 1, "construction failure closes body exactly once");
        }

        Tracked missing = new Tracked();
        try {
            BrowserResponseStream.transfer(missing, body -> null);
            throw new AssertionError("null consumer result expected to fail");
        } catch (IllegalStateException expected) {
            check(missing.closes == 1, "null response result closes body");
        }

        System.out.println("BrowserResponseStreamChecks: " + checks + " checks passed");
    }
}
