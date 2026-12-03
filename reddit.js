const origin = "https://old.reddit.com";
const profilePath = "/user/me/";
const loginUrl = "https://www.reddit.com/login/";
const requestSpacing = 1250;
const listingRoutes = { posts: "submitted", comments: "comments", upvotes: "upvoted" };

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export class RedditTab {
  id;

  async connect() {
    if (this.id !== undefined) {
      try {
        await chrome.tabs.get(this.id);
      } catch {
        this.id = undefined;
      }
    }

    if (this.id === undefined) {
      const tab = await chrome.tabs.create({ active: false, url: "about:blank" });
      this.id = tab.id;
    }

    await this.navigate(() => chrome.tabs.update(this.id, { url: origin + profilePath }));
    try {
      const profile = await this.inspect();
      return profile.account;
    } catch {
      return null;
    }
  }

  openSignIn() {
    return chrome.tabs.create({ url: loginUrl });
  }

  navigate(action) {
    const tabId = this.id;
    return new Promise((resolve, reject) => {
      function finish(error) {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.tabs.onRemoved.removeListener(onRemoved);
        if (error) reject(error);
        else resolve();
      }

      function onUpdated(id, change) {
        if (id === tabId && change.status === "complete") finish();
      }

      function onRemoved(id) {
        if (id === tabId) finish(new Error("The Old Reddit tab was closed. Connect and scan again."));
      }

      const timeout = setTimeout(() => {
        finish(new Error("Old Reddit took too long to load. Try again in a moment."));
      }, 30000);

      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.onRemoved.addListener(onRemoved);
      action().catch(() => finish(new Error("The Old Reddit tab is unavailable. Connect and scan again.")));
    });
  }

  async inspect(expected, account, kind, action) {
    let response;
    try {
      [response] = await chrome.scripting.executeScript({
        target: { tabId: this.id },
        func: readProfile,
        args: [expected ?? null, account ?? null, kind ?? null, action ?? null],
      });
    } catch {
      if (!expected) return { account: null };
      throw new Error("Old Reddit is unavailable in the connected tab. Check your sign-in and scan again.");
    }
    if (!response?.result) throw new Error("Chrome could not read the Old Reddit page.");
    if (response.result.error) throw new Error(response.result.error);
    return response.result;
  }

  async listing(url, account, kind) {
    // A real navigation runs Reddit's scripts for the page controls.
    await this.navigate(() => chrome.tabs.update(this.id, { url }));
    return this.inspect(url, account, kind);
  }

  async reload(url, account, kind) {
    await this.navigate(() => chrome.tabs.reload(this.id, { bypassCache: true }));
    return this.inspect(url, account, kind);
  }
}

// Chrome serializes this function into the Old Reddit tab. Keep it self-contained.
function readProfile(expected, account, kind, action) {
  function username(link) {
    if (!link) return null;
    const url = new URL(link.href);
    if (!["https://old.reddit.com", "https://www.reddit.com", "https://reddit.com"].includes(url.origin)) {
      return null;
    }
    return /^\/(?:user|u)\/([\w-]+)\/?$/i.exec(url.pathname)?.[1] ?? null;
  }

  function normalizedPath(url) {
    return url.pathname.toLowerCase().replace(/\/$/, "");
  }

  const signedIn = username(document.querySelector("#header-bottom-right .user > a"));
  if (!expected) return { account: signedIn };

  if (signedIn?.toLowerCase() !== account.toLowerCase()) {
    return { error: "Reddit could not verify the same signed-in account. Reconnect and scan again." };
  }

  const current = new URL(location.href);
  const requested = new URL(expected);
  current.searchParams.sort();
  requested.searchParams.sort();
  if (
    current.origin !== requested.origin ||
    normalizedPath(current) !== normalizedPath(requested) ||
    current.search !== requested.search
  ) {
    return { error: "The Old Reddit tab moved to a different page. Scan again to continue." };
  }

  const table = document.querySelector("#siteTable");
  if (!table) return { error: "Old Reddit did not show a profile listing. Try again in a moment." };

  const fullname = kind === "comments" ? /^t1_[a-z0-9]+$/ : /^t3_[a-z0-9]+$/;
  const rows = [...table.querySelectorAll(":scope > .thing[data-fullname]")];
  if (!rows.length && !table.querySelector("#noresults")) {
    return { error: "Reddit returned a profile layout this version does not recognize." };
  }

  const items = rows.filter((row) => fullname.test(row.dataset.fullname));

  function subreddit(row) {
    const name = row.dataset.subreddit;
    if (/^[a-z0-9_]+$/i.test(name ?? "")) return name.toLowerCase();

    const link = row.querySelector(":scope > .entry a.subreddit, :scope > .parent a.subreddit");
    if (!link) return null;
    const url = new URL(link.href);
    if (!["https://old.reddit.com", "https://www.reddit.com", "https://reddit.com"].includes(url.origin)) {
      return null;
    }
    return /^\/r\/([a-z0-9_]+)\/?$/i.exec(url.pathname)?.[1].toLowerCase() ?? null;
  }

  function ownDeleteControls(row) {
    const author = row.dataset.author || username(row.querySelector(":scope > .entry .tagline .author"));
    if (author?.toLowerCase() !== account.toLowerCase()) return null;
    const form = row.querySelector(":scope > .entry form.del-button");
    const toggle = form?.querySelector(".option.main.active a.togglebutton");
    const yes = form?.querySelector(".option.error a.yes");
    if (!toggle || !yes) return null;
    return { form, toggle, yes };
  }

  function removableUpvote(row) {
    return row.querySelector(":scope > .midcol .arrow.upmod[role='button']:not(.archived, .disabled, [aria-disabled='true'])");
  }

  if (action) {
    const row = items.find((item) => item.dataset.fullname === action.id);
    if (!row) return { error: "An item moved out of the listing. Scan again before continuing." };
    if (action.subreddit && subreddit(row) !== action.subreddit) {
      return { error: "Reddit could not verify an item's subreddit. Scan again before continuing." };
    }

    if (kind === "upvotes") {
      const arrow = removableUpvote(row);
      if (!arrow) return { error: "The active upvote is unavailable. Scan again before continuing." };
      arrow.click();
      return { requested: true };
    }

    const controls = ownDeleteControls(row);
    if (!controls) return { error: "An item changed or lost its Delete button. Scan again before continuing." };
    controls.toggle.click();
    if (!controls.form.querySelector(".option.error.active")?.contains(controls.yes)) {
      return { error: "Reddit did not open its delete confirmation. The cleanup stopped." };
    }
    controls.yes.click();
    return { requested: true };
  }

  const nextLink = table.querySelector(".nextprev a[rel~='next']");
  const next = nextLink ? new URL(nextLink.href) : null;
  if (next && (next.origin !== current.origin || normalizedPath(next) !== normalizedPath(current))) {
    return { error: "Reddit returned an unexpected next page. The cleanup stopped." };
  }
  if (next) next.hash = "";

  return {
    items: items.map((item) => ({
      id: item.dataset.fullname,
      subreddit: subreddit(item),
      actionable: Boolean(kind === "upvotes" ? removableUpvote(item) : ownDeleteControls(item)),
    })),
    next: next?.href ?? null,
  };
}

export async function scanHistory(reddit, account, kind, shouldStop, report) {
  const route = listingRoutes[kind];
  let url = `${origin}/user/${encodeURIComponent(account)}/${route}/`;
  const seenPages = new Set();
  const seenItems = new Set();
  const pages = [];

  while (url && !shouldStop()) {
    if (seenPages.has(url)) throw new Error("Reddit repeated a profile page. Scan again to retry.");
    seenPages.add(url);
    const listing = await reddit.listing(url, account, kind);
    const items = [];
    for (const item of listing.items) {
      if (seenItems.has(item.id)) continue;
      seenItems.add(item.id);
      items.push(item);
    }
    if (items.length) pages.push({ url, kind, items });
    report(items);
    url = listing.next;
    if (url && !shouldStop()) await delay(requestSpacing);
  }
  return pages;
}

export async function cleanHistory(reddit, account, plan, shouldStop, report) {
  // A listing cursor points to an item on an earlier page. Clean later pages first.
  for (const { url, kind, items } of plan.pages.toReversed()) {
    if (shouldStop()) return;
    let listing = await reddit.listing(url, account, kind);

    for (let offset = 0; offset < items.length && !shouldStop(); offset += 5) {
      const available = new Set(listing.items.filter((item) => item.actionable).map((item) => item.id));
      const attempted = [];
      let interrupted;

      for (const item of items.slice(offset, offset + 5)) {
        if (shouldStop()) break;
        if (!available.has(item.id)) {
          report({ kind, changed: 1 });
          continue;
        }
        try {
          await reddit.inspect(url, account, kind, item);
          attempted.push(item.id);
          await delay(requestSpacing);
        } catch (error) {
          interrupted = error;
          break;
        }
      }

      if (attempted.length) {
        listing = await reddit.reload(url, account, kind);
        let visible = new Set(listing.items.map((item) => item.id));
        if (attempted.some((id) => visible.has(id))) {
          await delay(requestSpacing);
          listing = await reddit.reload(url, account, kind);
          visible = new Set(listing.items.map((item) => item.id));
        }

        const remaining = attempted.filter((id) => visible.has(id)).length;
        report({ kind, confirmed: attempted.length - remaining });
        if (remaining) {
          if (kind === "upvotes") {
            throw new Error("Reddit still shows upvotes after the removal request. Wait a moment, then scan again.");
          }
          throw new Error("Reddit still shows items after the delete request. Wait a moment, then scan again.");
        }
      }

      if (interrupted) throw interrupted;
    }
  }
}
