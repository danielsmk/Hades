# Android WebView / Accessibility review evidence

## Official references cited by the independent review

| API | Official reference | Review finding |
|---|---|---|
| WebView interception | [WebViewClient.shouldInterceptRequest](https://developer.android.com/reference/android/webkit/WebViewClient#shouldInterceptRequest(android.webkit.WebView,android.webkit.WebResourceRequest)) | Interception is not sufficient to validate each redirect target; a custom transport must follow redirects manually and re-apply policy on every hop. This is not the Service Worker interception API. |
| Service Workers | [ServiceWorkerController](https://developer.android.com/reference/android/webkit/ServiceWorkerController), [ServiceWorkerClient](https://developer.android.com/reference/android/webkit/ServiceWorkerClient) | Worker requests need a separate client, installed before workers are active. The controller/client scope is shared among WebViews in its process. |
| Cookies | [CookieManager](https://developer.android.com/reference/android/webkit/CookieManager) | `setAcceptCookie` controls WebViews in the process, not one Activity/WebView; isolate Browser in its own process and restore state with a tested lifecycle lease. |
| Accessibility nodes | [AccessibilityNodeInfo](https://developer.android.com/reference/android/view/accessibility/AccessibilityNodeInfo), [AccessibilityNodeProvider](https://developer.android.com/reference/android/view/accessibility/AccessibilityNodeProvider) | The public API exposes node metadata/hierarchy operations but no getter returning the exact source `View`, accessibility-view ID, or virtual-descendant ID. `getUniqueId()` is settable metadata, not provenance proof. |

An independent local API inspection of `/home/ubuntu/Android/Sdk/platforms/android-36/android.jar` found public `getWindowId()`, `getViewIdResourceName()`, `getUniqueId()`, `setUniqueId()`, `getParent()`, and `getChild()`, but no public source-`View` getter. A retained native `View` reference can be checked through its actual `ViewParent` ancestry. The revised consent oracle therefore uses the direct listener on the retained BrowserActivity button and that button's real `ViewParent` chain; it does not attempt an `AccessibilityNodeInfo`-to-`View` mapping.

These are pre-implementation review findings, not runtime verification. The Browser contract still requires fail-closed handling, tests linked to implementation code, and a separate implementation review.