# Privacy

Bluesky Enhancer operates only on the official `https://bsky.app` website. It processes failed public image resource URLs and observes their HTTP status locally. It does not read login credentials, cookies, direct messages, or page text, and does not transmit the URL of the page you are viewing.

When an image fails, the extension sends its public account DID to `https://plc.directory` and its DID and blob CID to the account's supported Bluesky-hosted Personal Data Server. A supported PDS may redirect the download to its storage provider; the browser follows that redirect without credentials or referrer, and the extension does not obtain new host permissions. The report retains the original request URL, not a temporary signed redirect URL. These requests are necessary to resolve and retrieve the original image, are sent without credentials or referrer, and may reveal the network address of the requester and which public image is requested to the relevant service. The extension declares website-content and browsing-activity transmission for this purpose using Firefox's built-in consent. No data is sent to the extension developer or used for analytics, advertising, tracking, or profiling.

The extension stores recovery reports and caches only in memory. Recovery reports are scoped to the current document and reset on a full page reload; the short-lived PDS cache may remain until the background event page unloads. No personal data is persisted by the extension.

Permissions:
- `bsky.app`: detect and display image fallbacks.
- `cdn.bsky.app` and `webRequest`: observe errors for Bluesky images; no interception, blocking, or modification of HTTP requests.
- `plc.directory`: resolve public DIDs to their PDS.
- `*.host.bsky.network`: retrieve public original image blobs from supported PDS servers.

You can stop this processing at any time by disabling or uninstalling the extension.
