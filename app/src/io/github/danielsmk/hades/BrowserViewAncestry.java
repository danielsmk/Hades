package io.github.danielsmk.hades;

/** Identity-preserving traversal used to prove a retained native control stays outside WebView. */
final class BrowserViewAncestry {
    interface Access<T> {
        T parentOf(T node);
        boolean isWebView(T node);
    }

    private BrowserViewAncestry() {}

    /** True only when the exact live chain reaches the expected root without a WebView or cycle. */
    static <T> boolean reachesOutsideWebView(T child, T expectedRoot, Access<T> access) {
        if (child == null || expectedRoot == null || access == null) return false;
        Object[] seen = new Object[128];
        int count = 0;
        T node = child;
        while (node != null && count < seen.length) {
            if (access.isWebView(node)) return false;
            for (int i = 0; i < count; i++) {
                if (seen[i] == node) return false;
            }
            seen[count++] = node;
            if (node == expectedRoot) return true;
            node = access.parentOf(node);
        }
        return false;
    }
}
