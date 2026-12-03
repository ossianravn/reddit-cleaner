# Reddit Cleaner

Reddit Cleaner is a free, open-source Chrome extension for bulk deleting your own Reddit posts and comments and removing your upvotes on posts. There is no daily quota set by the extension.

## Install

1. [Download the source ZIP](https://github.com/ossianravn/reddit-cleaner/archive/refs/heads/main.zip) and unzip it, or clone this repository.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Open **Reddit Cleaner** from the Chrome Extensions menu.

## Use

1. Click **Connect to Reddit**. Sign in on Reddit if prompted, then return to the extension and click **Check sign-in**.
2. Check the displayed username and choose what to clean up. For upvotes only, select **Remove post upvotes** and clear both delete options. To limit the cleanup to specific subreddits, enter names such as `r/books, r/gardening`. Leave the field blank for all subreddits.
3. Scan and review the counts. **Change selection** lets you change the filters and review the completed scan again. Adding a content type only scans that type if needed.
4. Confirm the cleanup. Keep the cleaner tab and the Old Reddit tab open. Click **Stop** to stop sending more cleanup requests.

Post and comment deletion is permanent. Upvote removal covers the posts with active vote controls that Old Reddit shows under **Upvoted**. Comment votes aren't in that listing. If older items appear after a cleanup, click **Scan again**. If Reddit slows or blocks requests, the cleaner stops when it cannot verify the change.

## How it works

The extension reads your own Old Reddit profile in a dedicated tab and filters matching subreddits in your browser. It uses Reddit's built-in Delete controls or clicks an already-active upvote arrow to clear it. It reloads the listing to see which items disappeared, checks the signed-in account before each change, and processes one item at a time.

Reddit Cleaner has no server, telemetry, payment service, or separate login. Scan results and progress stay in the cleaner tab's memory until you close or reload it. After a cleanup, a new scan picks up the changed profile. The Chrome permission covers `old.reddit.com`, where the cleaner reads your profile and uses its controls.

There is no build step. After editing the source, click **Reload** on the extension's card in `chrome://extensions`, then reopen Reddit Cleaner.

## Test

The browser smoke test loads the unpacked extension in a temporary Chromium profile and uses a simulated Reddit listing.

```sh
python -m pip install playwright
python -m playwright install chromium
python tests/smoke.py
```

## License

[MIT](LICENSE)
