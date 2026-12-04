export const origin = "https://old.reddit.com";
const routes = { posts: "submitted", comments: "comments", upvotes: "upvoted" };

export function listingUrl(account, kind) {
  const sort = kind === "upvotes" ? "" : "?sort=new";
  return `${origin}/user/${encodeURIComponent(account)}/${routes[kind]}/${sort}`;
}

export class RateLimitError extends Error {
  constructor(until) {
    super("Reddit paused requests (HTTP 429). Your progress is saved.");
    this.until = until;
  }
}

export class ListingError extends Error {
  constructor(status) {
    super(`Reddit could not load this listing (HTTP ${status}).`);
    this.status = status;
  }
}

function retryTime(headers) {
  const now = Date.now();
  const value = headers?.find(({ name }) => name.toLowerCase() === "retry-after")?.value?.trim();
  if (/^\d+$/.test(value ?? "") && Number.isFinite(Number(value) * 1000)) {
    return now + Math.max(1000, Number(value) * 1000);
  }
  const date = Date.parse(value);
  return date > now ? date : now + 10 * 60 * 1000;
}

export class RedditTab {
  id;
  blockedUntil = 0;
  navigation;
  responseListener;
  action;

  constructor(saveCooldown) {
    this.saveCooldown = saveCooldown;
  }

  checkCooldown() {
    if (this.blockedUntil > Date.now()) throw new RateLimitError(this.blockedUntil);
  }

  async ensureTab() {
    if (this.id !== undefined) {
      try {
        await chrome.tabs.get(this.id);
        return;
      } catch {
        chrome.webRequest.onHeadersReceived.removeListener(this.responseListener);
      }
    }

    const tab = await chrome.tabs.create({ active: false, url: "about:blank" });
    this.id = tab.id;
    this.responseListener = (details) => {
      if (details.statusCode === 429) {
        this.blockedUntil = Math.max(this.blockedUntil, retryTime(details.responseHeaders));
        this.cooldownSaved = this.saveCooldown(this.blockedUntil);
        this.cooldownSaved.catch(() => {});
        this.navigation?.finish(new RateLimitError(this.blockedUntil));
        this.action?.received(429);
      }
      if (details.type === "main_frame" && this.navigation) this.navigation.status = details.statusCode;
      if (details.method === "POST" && this.action?.path === new URL(details.url).pathname) {
        this.action.received(details.statusCode);
      }
    };
    chrome.webRequest.onHeadersReceived.addListener(this.responseListener, {
      tabId: this.id,
      urls: [origin + "/*"],
      types: ["main_frame", "xmlhttprequest"],
    }, ["responseHeaders"]);
  }

  async navigate(url, reload = false) {
    this.checkCooldown();
    await this.ensureTab();
    const tabId = this.id;
    return new Promise((resolve, reject) => {
      const state = {
        status: 0,
        finish: (error) => {
          if (this.navigation !== state) return;
          this.navigation = null;
          clearTimeout(timeout);
          chrome.tabs.onUpdated.removeListener(onUpdated);
          chrome.tabs.onRemoved.removeListener(onRemoved);
          if (error) reject(error);
          else resolve(state.status);
        },
      };
      function onUpdated(id, change, tab) {
        if (id === tabId && change.status === "complete" && tab.url !== "about:blank") state.finish();
      }
      function onRemoved(id) {
        if (id === tabId) state.finish(new Error("The Old Reddit tab closed. Your progress is saved."));
      }
      const timeout = setTimeout(() => {
        state.finish(new Error("Old Reddit took too long to load. Your progress is saved."));
      }, 30000);
      this.navigation = state;
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.onRemoved.addListener(onRemoved);
      const navigation = reload ? chrome.tabs.reload(tabId, { bypassCache: true }) : chrome.tabs.update(tabId, { url });
      navigation.catch(() => state.finish(new Error("Chrome could not open the Old Reddit page.")));
    });
  }

  async connect() {
    await this.navigate(origin + "/user/me/");
    return (await this.inspect({})).account;
  }

  openSignIn() {
    return chrome.tabs.create({ url: "https://www.reddit.com/login/" });
  }

  async inspect(options) {
    this.checkCooldown();
    let response;
    try {
      [response] = await chrome.scripting.executeScript({
        target: { tabId: this.id },
        func: readPage,
        args: [options],
      });
    } catch {
      this.checkCooldown();
      if (!options.url) return { account: null };
      throw new Error("Old Reddit is unavailable in the connected tab. Check your sign-in and try again.");
    }
    if (!response?.result) throw new Error("Chrome could not read the Old Reddit page.");
    if (response.result.error) throw new Error(response.result.error);
    return response.result;
  }

  async listing(url, account, kind, reload = false) {
    const status = await this.navigate(url, reload);
    if (status >= 400) throw new ListingError(status);
    return this.inspect({ url, account, kind });
  }

  async itemPage(item, verifying = false) {
    const status = await this.navigate(item.permalink, verifying);
    if (status === 404) return { missing: true };
    if (status >= 400) throw new Error(`Reddit could not load this item (HTTP ${status}).`);
    return this.inspect({
      url: item.permalink, account: item.account, kind: item.kind, id: item.id, direct: true,
    });
  }

  async change(url, item, direct = false) {
    this.checkCooldown();
    let received;
    const result = new Promise((resolve) => { received = resolve; });
    this.action = { path: item.kind === "upvotes" ? "/api/vote" : "/api/del", received };
    const timeout = setTimeout(() => received(0), 15000);
    try {
      await this.inspect({
        url, account: item.account, kind: item.kind, id: item.id, subreddit: item.subreddit, direct, apply: true,
      });
      const status = await result;
      this.checkCooldown();
      if (status < 200 || status >= 300) {
        throw new Error(status
          ? `Reddit rejected the change (HTTP ${status}).`
          : "Reddit did not confirm that it received the change.");
      }
    } finally {
      clearTimeout(timeout);
      this.action = null;
    }
  }
}

// Chrome serializes this function into the Old Reddit tab.
function readPage({ url, account, kind, id, subreddit, direct, apply }) {
  function redditLink(value) {
    if (!value) return null;
    const link = new URL(value, location.href);
    return ["https://old.reddit.com", "https://www.reddit.com", "https://reddit.com"].includes(link.origin)
      ? link : null;
  }

  function username(element) {
    const link = redditLink(element?.href);
    return /^\/(?:user|u)\/([\w-]+)\/?$/i.exec(link?.pathname ?? "")?.[1] ?? null;
  }

  function path(link) {
    return link.pathname.toLowerCase().replace(/\/$/, "");
  }

  const signedIn = username(document.querySelector("#header-bottom-right .user > a"));
  if (!url) return { account: signedIn };
  if (signedIn?.toLowerCase() !== account.toLowerCase()) {
    return { error: "The signed-in Reddit account changed. Connect to the account you want to clean up." };
  }

  const current = new URL(location.href);
  const expected = new URL(url);
  current.searchParams.sort();
  expected.searchParams.sort();
  if (current.origin !== expected.origin || path(current) !== path(expected)
      || (!direct && current.search !== expected.search)) {
    return { error: "The Old Reddit tab moved to a different page. Try again to continue." };
  }

  const table = document.querySelector("#siteTable");
  const fullname = kind === "comments" ? /^t1_[a-z0-9]+$/ : /^t3_[a-z0-9]+$/;
  const rows = direct
    ? [...document.querySelectorAll(".thing[data-fullname]")].filter((row) => row.dataset.fullname === id)
    : table ? [...table.querySelectorAll(":scope > .thing[data-fullname]")] : [];

  function community(row) {
    const name = row.dataset.subreddit;
    if (/^[a-z0-9_]+$/i.test(name ?? "")) return name.toLowerCase();
    const link = redditLink(row.querySelector(":scope > .entry a.subreddit, :scope > .parent a.subreddit")?.href);
    return /^\/r\/([a-z0-9_]+)\/?$/i.exec(link?.pathname ?? "")?.[1].toLowerCase() ?? null;
  }

  function actionControl(row) {
    if (kind === "upvotes") {
      const arrow = row.querySelector(":scope > .midcol .arrow.upmod[role='button']:not(.archived, .disabled, [aria-disabled='true'])");
      return arrow ? { arrow } : null;
    }
    const author = row.dataset.author || username(row.querySelector(":scope > .entry .tagline .author"));
    if (author?.toLowerCase() !== account.toLowerCase()) return null;
    const form = row.querySelector(":scope > .entry form.del-button");
    const toggle = form?.querySelector(".option.main.active a.togglebutton");
    const yes = form?.querySelector(".option.error a.yes");
    return toggle && yes ? { form, toggle, yes } : null;
  }

  if (id) {
    const row = rows.find((candidate) => candidate.dataset.fullname === id);
    const controls = row && actionControl(row);
    if (apply) {
      if (!controls) return { error: "Reddit no longer offers the selected action for this item." };
      if (subreddit && community(row) !== subreddit) {
        return { error: "Reddit could not verify the item's subreddit." };
      }
      if (controls.arrow) controls.arrow.click();
      else {
        controls.toggle.click();
        if (!controls.form.querySelector(".option.error.active")?.contains(controls.yes)) {
          return { error: "Reddit did not open its delete confirmation." };
        }
        controls.yes.click();
      }
    }
    const unvoted = kind === "upvotes" && row?.querySelector(":scope > .midcol.unvoted .arrow.up");
    return {
      actionable: Boolean(controls),
      missing: !row && Boolean(table || document.querySelector(".commentarea")),
      unvoted: Boolean(unvoted),
    };
  }

  if (!table || (!rows.length && !table.querySelector("#noresults"))) {
    return { error: "Old Reddit did not show a profile listing this version recognizes." };
  }
  const next = redditLink(table.querySelector(".nextprev a[rel~='next']")?.href);
  if (next && (next.origin !== current.origin || path(next) !== path(current))) {
    return { error: "Reddit returned an unexpected next page. Your progress is saved." };
  }
  if (next) next.hash = "";

  return {
    items: rows.filter((row) => fullname.test(row.dataset.fullname)).map((row) => {
      const rowId = row.dataset.fullname;
      const link = redditLink(row.dataset.permalink || row.querySelector(kind === "comments"
        ? ":scope > .entry a.bylink" : ":scope > .entry a.comments")?.href);
      const parts = /^\/(?:r\/[\w-]+\/|user\/[\w-]+\/)?comments\/([a-z0-9]+)(?:\/[^/]+(?:\/([a-z0-9]+))?)?\/?$/i
        .exec(link?.pathname ?? "");
      const permalink = parts?.[kind === "comments" ? 2 : 1]?.toLowerCase() === rowId.slice(3)
        ? current.origin + link.pathname : null;
      const title = row.querySelector(":scope > .entry a.title, :scope > .parent a.title")?.textContent?.trim() ?? "";
      let text = row.querySelector(":scope > .entry .usertext-body .md")?.textContent?.trim() ?? "";
      const cached = row.querySelector(":scope > .entry .expando[data-cachedhtml]")?.dataset.cachedhtml;
      if (!text && cached && kind === "posts") {
        const template = document.createElement("template");
        template.innerHTML = cached;
        text = template.content.querySelector(".usertext-body .md")?.textContent?.trim() ?? "";
      }
      const createdAt = Date.parse(row.querySelector(":scope > .entry .tagline time")?.dateTime) || null;
      return { id: rowId, subreddit: community(row), title, text, permalink, createdAt, actionable: Boolean(actionControl(row)) };
    }),
    next: next?.href ?? null,
  };
}
