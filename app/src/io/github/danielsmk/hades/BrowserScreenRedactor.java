package io.github.danielsmk.hades;

/** Resource-ID-only address-bar exclusion; intentionally never redacts by matching page text. */
final class BrowserScreenRedactor {
    static final String ADDRESS_RESOURCE_NAME = "io.github.danielsmk.hades:id/browser_address";

    private BrowserScreenRedactor() {}

    static boolean excludeNode(String nodeResourceName) {
        return ADDRESS_RESOURCE_NAME.equals(nodeResourceName);
    }
}
