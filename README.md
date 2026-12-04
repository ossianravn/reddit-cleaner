# Reddit Cleaner

Reddit Cleaner is a free, open-source Chrome extension for bulk deleting your own Reddit posts and comments and removing your upvotes on posts. There is no daily quota set by the extension.

## Install

1. [Download the source ZIP](https://github.com/ossianravn/reddit-cleaner/archive/refs/heads/main.zip) and unzip it, or clone this repository.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Open **Reddit Cleaner** from the Chrome Extensions menu.

## Use

1. Click **Connect to Reddit**. Sign in on Reddit if prompted, then return to the extension and click **Check sign-in**.
2. Click **Sync history** to build the local library. Pick an activity type first to sync only posts, comments, or post upvotes.
3. Search saved titles and text, or filter by activity type, subreddit, or status. Use the checkboxes or **Select matches**, and click **Protect** on anything you want to keep. Protection stays in place after closing the extension.
4. Click **Review cleanup** and confirm the selected actions. The selection stays visible when filters hide some selected items. Keep the cleaner tab and the Old Reddit tab open. Click **Stop** to stop sending more cleanup actions.

Post and comment deletion is permanent. Upvote removal covers posts with active vote controls in Old Reddit's **Upvoted** listing. The library uses **Needs check** when a change started and the extension could not confirm the result.

## Sync and rate limits

The first sync reads the available history for each selected activity type. Each page is saved as it arrives, with a checkpoint for the next page. **Resume sync** picks up a stopped run. **Sync latest** starts at the newest page and stops at a page already in the library. Use **Start over** in Settings if you want to look for older items or a saved page link has expired.

**Settings** lets you set the delay between cleanup actions and between sync pages. The defaults are four seconds for cleanup actions and two seconds for sync pages. If Old Reddit responds with HTTP 429, Reddit Cleaner pauses and saves the earliest retry time. It uses Reddit's `Retry-After` header if present and otherwise waits ten minutes before letting you resume. Reddit publishes a ten-minute averaging window for its Data API. The Old Reddit site can use different limits. [Reddit Data API Wiki](https://support.reddithelp.com/hc/en-us/articles/16160319875092-Reddit-Data-API-Wiki)

## What stays in your browser

Reddit Cleaner saves the items it finds, your protections, and cleanup history in the extension's local IndexedDB database. When it verifies a removal, the saved record keeps the item type, subreddit, ID, and time. The saved title, text, and link are cleared. You can erase your local library from Settings.

The extension reads your own Old Reddit profile in a dedicated tab. It uses Reddit's built-in Delete buttons or clicks an already-active upvote arrow to clear it. It verifies the signed-in account before each change and rechecks the listing or item before marking it removed.

There is no server, telemetry, payment service, or separate login. The web request permission lets the extension read status codes and `Retry-After` for Old Reddit requests in its own tab.

There is no build step. After editing the source, click **Reload** on the extension's card in `chrome://extensions`, then reopen Reddit Cleaner.

## Test

The browser smoke test loads the unpacked extension in a temporary Chromium profile and uses a simulated Reddit listing.

```sh
python -m pip install playwright
python -m playwright install chromium
python tests/smoke.py
```

## License

The extension code is licensed under [MIT](LICENSE). The bundled typeface is [Clear Coast](https://github.com/ossianravn/clear-coast).
