# Bluesky Enhancer

A Firefox Manifest V3 extension that attempts to recover broken public images on `bsky.app` from their original AT Protocol Personal Data Server (PDS). No custom backend or account login is necessary.

## Features

- Leave working CDN images alone; recover failed avatars, banners, post images and full-size images.
- Observe CDN HTTP errors, network errors and image-element errors, including images added as you scroll. Preserve failed Expo Image elements while recovery runs, so Bluesky does not remove an avatar before its fallback loads. Supports inline background images when their network failure is observed.
- Resolve the author's DID via the PLC Directory, fetch the original blob from their PDS (including authorized storage redirects), verify the SHA-256 CID and allow only recognized raster image formats.
- Cache DID resolution in memory for one hour, deduplicate concurrent downloads, and limit response size and concurrency. Verified original image bytes are cached by CID in extension-private IndexedDB (500 MiB or 10,000 images maximum, whichever is reached first), with least-recently-used eviction. Cache hits do not resolve the DID or download the blob again.
- Click the toolbar icon to see unique failed CDN URLs, confirmed replacements, unrecovered images, pending attempts, HTTP status (when observed), and recent resource URLs. Failed requests identify the failing stage (DID resolution versus original download) and its URL; missing host permissions are reported explicitly. Cached replacements are labeled “From local cache.” The report refreshes while the popup is open and resets on full page reload; the media cache persists across reloads and normal browser restarts (subject to browser storage availability). It keeps up to 1,000 unique failed URLs per document; the last 12 are displayed.
- The popup shows cached image count, byte usage, and **Clear Cache** on any tab. Clearing removes stored originals without changing recovery statistics or images currently displayed; downloads that started before clearing cannot put their bytes back into storage. New recovery requests may populate the cache again. No analytics, account data, or persistent page history.

## Install for local testing

1. Clone this repository.
2. Open `about:debugging#/runtime/this-firefox` in desktop Firefox (140 or newer).
3. Click **Load Temporary Add-on**, choose `manifest.json`, and reload your Bluesky tab.
4. Open the extension icon from the toolbar/puzzle menu. Pin it if desired.

The manifest requires Firefox for Android 142 or newer for data-collection permission compatibility; live Android verification is still pending. Temporary extensions are removed on browser restart. Permanent installation requires Firefox signing. This repository does not include a signed XPI.

## Self-distribution

For the first submission, choose **On your own** in the Firefox Add-ons Developer Hub and upload the extension package for signing. Download the signed XPI and install or distribute that file. For subsequent releases, upload a new version of the same add-on. Do not delete the add-on to change the distribution channel: AMO permanently retires a deleted extension ID.

Version 0.1.6 uses the new ID `bluesky-enhancer-v2@stevenjoe0906` after the original ID was retired. Firefox treats this as a separate add-on; existing installations and their IndexedDB media cache are not transferred automatically.

## Tests

Run `node --test tests/*.test.js` (Node.js 22+). Tests are offline and cover URL parsing, PDS validation, CID verification, response limits, reporting semantics, the avatar error/recovery lifecycle, persistent-cache behavior (using an asynchronous IndexedDB test double), and eviction and clearing semantics. With Playwright and its Chromium browser installed, run the optional mocked browser integration test using `node tests/browser-smoke.cjs` (or set `CHROMIUM_PATH` to an installed Chromium binary). Manually test on your own browser/network using a known failed CDN image to confirm end-to-end rendering and usage with Bluesky's current website.

## Scope and limitations

Version 0.1 supports `did:plc` accounts hosted on Bluesky-operated `*.host.bsky.network` PDS servers and standard Bluesky image presets. It does not request access to arbitrary third-party servers. Other identity/PDS hosts, video, SVG, unavailable/deleted blobs, explicit access restrictions and nonstandard CDN paths are left untouched. A supported PDS may redirect to its storage provider; the extension follows the redirect without credentials and does not request additional host permissions. If an original image cannot be fetched, verified, decoded or displayed (for example because of a page CSP or server restriction), it remains unrecovered. The extension cannot guarantee that every Bluesky UI rendering technique will be covered; it currently handles HTML images and observed inline background images.

The extension only replaces images the official client already tries to display. It does not change content moderation or visibility settings. Original images may be larger than CDN variants, so fallback consumes extra bandwidth; images are rendered with the existing element styles. Recovery refuses responses over 20 MiB and makes no automatic repeated network retries on a failed element with unchanged source. The extension caches only original images that it recovers; normal CDN images use Firefox’s own HTTP cache, and videos are not handled. Storage quota or IndexedDB failures do not prevent network recovery, but may prevent an image from being cached. Counts represent unique CDN URLs, not individual DOM nodes or HTTP requests; a URL is marked replaced if at least one occurrence was successfully displayed.

## Privacy and permissions

See [PRIVACY.md](PRIVACY.md). The extension uses the public DID and CID present in failed image URLs to retrieve the original content from the PLC Directory and the account's PDS; there is no developer-operated server or telemetry.
