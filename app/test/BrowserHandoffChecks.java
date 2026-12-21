package io.github.danielsmk.hades;

/** Pure-Java checks exercise production handoff/ancestry/redaction code without Android runtime. */
public final class BrowserHandoffChecks {
    private static int checks;

    public static void main(String[] args) {
        consentRequiresExactNativeListenerIdentity();
        oneTokenAllowsAtMostOneCaptureAndPost();
        changedStateRevokesBeforeCaptureOrPost();
        ancestryMustReachRootOutsideWebView();
        addressRedactionUsesOnlyStableResourceId();
        System.out.println("BrowserHandoffChecks: " + checks + " checks passed");
    }

    private static void consentRequiresExactNativeListenerIdentity() {
        BrowserHandoffPolicy gate = new BrowserHandoffPolicy();
        Object button = new Object();
        Object window = new Object();
        BrowserHandoffPolicy.Snapshot stable = snapshot(button, window,
                "https://docs.example.test/guide", 4, 91, true, true, true, true, true);
        Object pageVirtualNodeWithSameLabel = new Object();
        check(gate.acceptNativeListener(pageVirtualNodeWithSameLabel, button, stable) == null,
                "virtual WebView node cannot impersonate listener source");
        check(gate.acceptNativeListener(new Object(), button, stable) == null,
                "different View identity is rejected");
        check(gate.acceptNativeListener(button, button, stable) != null,
                "retained native button's direct listener can consent");
        check(gate.acceptNativeListener(button, button, stable) == null,
                "duplicate callback cannot create a second token");

        BrowserHandoffPolicy invalidGate = new BrowserHandoffPolicy();
        check(invalidGate.acceptNativeListener(button, button,
                snapshot(button, window, "http://docs.example.test", 4, 91,
                        true, true, true, true, true)) == null,
                "non-HTTPS URL cannot be consent target");
        check(invalidGate.acceptNativeListener(button, button,
                snapshot(button, window, "https://docs.example.test", 4, 91,
                        false, true, true, true, true)) == null,
                "background Activity cannot accept consent");
        check(invalidGate.acceptNativeListener(button, button,
                snapshot(button, window, "https://docs.example.test", 4, 91,
                        true, false, true, true, true)) == null,
                "unfocused Activity cannot accept consent");
        check(invalidGate.acceptNativeListener(button, button,
                snapshot(button, window, "https://docs.example.test", 4, 91,
                        true, true, false, true, true)) == null,
                "page must be stable before consent");
        check(invalidGate.acceptNativeListener(button, button,
                snapshot(button, window, "https://docs.example.test", 4, 91,
                        true, true, true, false, true)) == null,
                "detached button is rejected");
        check(invalidGate.acceptNativeListener(button, button,
                snapshot(button, window, "https://docs.example.test", 4, 91,
                        true, true, true, true, false)) == null,
                "button ancestry entering WebView is rejected");
        check(invalidGate.acceptNativeListener(button, button,
                snapshot(button, window, "https://docs.example.test", 4, -1,
                        true, true, true, true, true)) == null,
                "unproven window id is rejected");
    }

    private static void oneTokenAllowsAtMostOneCaptureAndPost() {
        BrowserHandoffPolicy gate = new BrowserHandoffPolicy();
        Object button = new Object();
        Object window = new Object();
        BrowserHandoffPolicy.Snapshot stable = snapshot(button, window,
                "https://docs.example.test/guide", 7, 22, true, true, true, true, true);
        BrowserHandoffPolicy.Token token = gate.acceptNativeListener(button, button, stable);
        check(token != null, "valid native click issues token");
        check("https://docs.example.test".equals(token.origin), "token binds captured origin");
        check(gate.beginCapture(token, button, stable), "pre-capture check accepts stable token");
        check(!gate.beginCapture(token, button, stable), "token cannot capture twice");
        check(gate.completeCapture(token, 22), "capture must match authorized window id");
        check(!gate.completeCapture(token, 22), "capture completion cannot be replayed");
        check(gate.beginPost(token, button, stable), "pre-POST check accepts same stable state");
        check(!gate.beginPost(token, button, stable), "token cannot POST twice");
        gate.finish(token);
        check(!gate.isActive(token), "finished token is no longer active");
        check(gate.acceptNativeListener(button, button, stable) != null,
                "a later distinct native listener activation can issue a fresh token");
    }

    private static void changedStateRevokesBeforeCaptureOrPost() {
        Object button = new Object();
        Object window = new Object();
        BrowserHandoffPolicy.Snapshot stable = snapshot(button, window,
                "https://docs.example.test/a", 5, 33, true, true, true, true, true);

        BrowserHandoffPolicy beforeCapture = new BrowserHandoffPolicy();
        BrowserHandoffPolicy.Token t1 = beforeCapture.acceptNativeListener(button, button, stable);
        check(t1 != null, "setup before capture mutation");
        check(!beforeCapture.beginCapture(t1, button, snapshot(button, window,
                "https://docs.example.test/a", 6, 33, true, true, true, true, true)),
                "navigation epoch change blocks capture");
        check(!beforeCapture.isActive(t1), "pre-capture mismatch revokes token");

        BrowserHandoffPolicy beforePost = new BrowserHandoffPolicy();
        BrowserHandoffPolicy.Token t2 = beforePost.acceptNativeListener(button, button, stable);
        check(beforePost.beginCapture(t2, button, stable), "setup capture before post mutation");
        check(beforePost.completeCapture(t2, 33), "setup captured token");
        check(!beforePost.beginPost(t2, button, snapshot(button, new Object(),
                "https://docs.example.test/a", 5, 33, true, true, true, true, true)),
                "window identity change blocks POST");
        check(!beforePost.isActive(t2), "pre-POST mismatch revokes token");

        BrowserHandoffPolicy foreground = new BrowserHandoffPolicy();
        BrowserHandoffPolicy.Token t3 = foreground.acceptNativeListener(button, button, stable);
        check(!foreground.beginCapture(t3, button, snapshot(button, window,
                stable.url, 5, 33, false, false, true, true, true)),
                "foreground/focus loss before capture blocks capture");

        BrowserHandoffPolicy changedButton = new BrowserHandoffPolicy();
        BrowserHandoffPolicy.Token t4 = changedButton.acceptNativeListener(button, button, stable);
        check(!changedButton.beginCapture(t4, new Object(), stable),
                "replaced retained button blocks capture");

        BrowserHandoffPolicy changedUrl = new BrowserHandoffPolicy();
        BrowserHandoffPolicy.Token t5 = changedUrl.acceptNativeListener(button, button, stable);
        check(!changedUrl.beginCapture(t5, button, snapshot(button, window,
                "https://docs.example.test/b", 5, 33, true, true, true, true, true)),
                "visible URL change blocks capture");

        BrowserHandoffPolicy changedAncestry = new BrowserHandoffPolicy();
        BrowserHandoffPolicy.Token t6 = changedAncestry.acceptNativeListener(button, button, stable);
        check(!changedAncestry.beginCapture(t6, button, snapshot(button, window,
                stable.url, 5, 33, true, true, true, true, false)),
                "ancestry change after click blocks capture");

        BrowserHandoffPolicy explicitRevoke = new BrowserHandoffPolicy();
        BrowserHandoffPolicy.Token t7 = explicitRevoke.acceptNativeListener(button, button, stable);
        explicitRevoke.revokeAll();
        check(!explicitRevoke.beginCapture(t7, button, stable),
                "navigation/background explicit revoke cancels outstanding token");
    }

    private static void ancestryMustReachRootOutsideWebView() {
        FakeNode root = new FakeNode("root", false);
        FakeNode chrome = new FakeNode("chrome", false);
        FakeNode button = new FakeNode("button", false);
        chrome.parent = root;
        button.parent = chrome;
        BrowserViewAncestry.Access<FakeNode> access = new BrowserViewAncestry.Access<FakeNode>() {
            @Override public FakeNode parentOf(FakeNode node) { return node.parent; }
            @Override public boolean isWebView(FakeNode node) { return node.webView; }
        };
        check(BrowserViewAncestry.reachesOutsideWebView(button, root, access),
                "native chrome chain reaches Activity root");
        FakeNode web = new FakeNode("web", true);
        FakeNode virtualHost = new FakeNode("virtual", false);
        virtualHost.parent = web;
        web.parent = root;
        check(!BrowserViewAncestry.reachesOutsideWebView(virtualHost, root, access),
                "chain entering WebView is rejected");
        check(!BrowserViewAncestry.reachesOutsideWebView(button, new FakeNode("other-root", false), access),
                "chain not reaching expected decor root is rejected");
        FakeNode cycleA = new FakeNode("cycle-a", false);
        FakeNode cycleB = new FakeNode("cycle-b", false);
        cycleA.parent = cycleB;
        cycleB.parent = cycleA;
        check(!BrowserViewAncestry.reachesOutsideWebView(cycleA, root, access),
                "malformed/cyclic parent chain fails closed");
    }

    private static void addressRedactionUsesOnlyStableResourceId() {
        check(BrowserScreenRedactor.excludeNode(BrowserScreenRedactor.ADDRESS_RESOURCE_NAME),
                "stable browser address resource ID is excluded");
        check(!BrowserScreenRedactor.excludeNode("io.github.danielsmk.hades:id/page_text"),
                "unrelated page node remains");
        check(!BrowserScreenRedactor.excludeNode("some site text browser_address"),
                "matching text cannot trigger redaction");
        check(!BrowserScreenRedactor.excludeNode(null), "missing resource ID is not guessed");
    }

    private static BrowserHandoffPolicy.Snapshot snapshot(
            Object button, Object window, String url, long epoch, int windowId,
            boolean resumed, boolean focused, boolean pageReady,
            boolean attached, boolean outsideWebView) {
        return new BrowserHandoffPolicy.Snapshot(button, window, url, epoch, windowId,
                resumed, focused, pageReady, attached, outsideWebView);
    }

    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }

    private static final class FakeNode {
        final String name;
        final boolean webView;
        FakeNode parent;
        FakeNode(String name, boolean webView) {
            this.name = name;
            this.webView = webView;
        }
    }
}
