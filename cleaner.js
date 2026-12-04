import { clearLibrary, getCheckpoint, getSettings, listItems, saveCooldown, saveSettings, updateItem } from "./library.js";
import { cleanHistory, syncHistory } from "./history.js";
import { RateLimitError, RedditTab } from "./reddit.js";

const byId = (id) => document.getElementById(id);
const kinds = { posts: "Post", comments: "Comment", upvotes: "Post upvote" };
const statuses = {
  available: "Available", protected: "Protected", removed: "Removed", pending: "Needs check", unavailable: "Unavailable",
};
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const reddit = new RedditTab(saveCooldown);
const selected = new Set();
const pageSize = 25;
const runLock = "reddit-cleaner-work";
let account;
let preferences;
let entries = [];
let matches = [];
let checkpoints = new Map();
let page = 0;
let run;
let cooldownTimer;
let review = [];

function key(item) {
  return `${item.kind}:${item.id}`;
}

function notice(text, error = false) {
  const element = byId("notice");
  element.textContent = text;
  element.hidden = !text;
  element.classList.toggle("notice-error", error);
}

function plural(count, singular, multiple = singular + "s") {
  return `${number.format(count)} ${count === 1 ? singular : multiple}`;
}

function scopedKinds() {
  const kind = byId("kind").value;
  return kind === "all" ? Object.keys(kinds) : [kind];
}

function statusOf(item) {
  if (item.status === "removed") return "removed";
  if (item.protected) return "protected";
  if (item.status === "pending") return "pending";
  return item.actionable ? "available" : "unavailable";
}

function selectable(item) {
  const status = statusOf(item);
  return status === "available" || status === "pending";
}

function readSubreddits() {
  const input = byId("subreddits");
  const text = input.value.trim().toLowerCase();
  const names = text.split(/[\s,]+/).filter(Boolean).map((name) => name.replace(/^\/?r\//, ""));
  const valid = (!text || names.length > 0) && names.every((name) => /^[a-z0-9_]+$/.test(name));
  input.setCustomValidity(valid ? "" : "Enter names like r/books, separated by commas.");
  return valid ? new Set(names) : null;
}

function filterItems() {
  const subreddits = readSubreddits();
  const query = byId("query").value.trim().toLowerCase();
  const kind = byId("kind").value;
  const status = byId("status").value;
  return entries.filter((item) => {
    if (!subreddits || (subreddits.size && !subreddits.has(item.subreddit))) return false;
    if (kind !== "all" && item.kind !== kind) return false;
    if (status !== "all" && statusOf(item) !== status) return false;
    return !query || [item.title, item.text, item.subreddit, `r/${item.subreddit ?? ""}`, item.id]
      .some((value) => value?.toLowerCase().includes(query));
  });
}

function cooldownMessage(until) {
  return `Reddit paused requests (HTTP 429). Progress is saved. Try again after ${date.format(until)}.`;
}

function updateToolbar() {
  const currentKinds = scopedKinds();
  const resume = currentKinds.some((kind) => checkpoints.get(kind)?.job);
  const updated = currentKinds.every((kind) => checkpoints.get(kind)?.completedAt);
  const scope = currentKinds.length === 1 ? kinds[currentKinds[0]].toLowerCase() + "s" : "history";
  const blockedUntil = Math.max(preferences?.blockedUntil ?? 0, reddit.blockedUntil);
  const blocked = blockedUntil > Date.now();
  const sync = byId("sync");
  sync.textContent = resume ? "Resume sync" : updated ? "Sync latest" : `Sync ${scope}`;
  sync.disabled = Boolean(run) || blocked;
  byId("restart").disabled = Boolean(run) || blocked;
  byId("connect-button").disabled = Boolean(run) || blocked;
  byId("account").disabled = Boolean(run) || blocked;
  byId("settings-button").disabled = Boolean(run);
  byId("stop").hidden = !run?.stoppable;
  byId("stop").disabled = Boolean(run?.controller.signal.aborted);
  byId("stop").textContent = run?.controller.signal.aborted ? "Stopping…" : "Stop";
  byId("forget").disabled = Boolean(run);
  clearTimeout(cooldownTimer);
  if (blocked) {
    cooldownTimer = setTimeout(() => {
      if (Date.now() >= blockedUntil && byId("notice").textContent.startsWith("Reddit paused requests")) {
        notice("The pause ended. You can resume when ready.");
      }
      updateToolbar();
      updateSelection();
    }, Math.min(blockedUntil - Date.now() + 50, 2 ** 31 - 1));
  }
}

function updateSelection() {
  const outside = selected.size - matches.filter((item) => selected.has(key(item))).length;
  const hidden = outside ? ` (${number.format(outside)} outside these filters)` : "";
  byId("matches").textContent = `${plural(matches.length, "match", "matches")} · ${number.format(selected.size)} selected${hidden}`;
  byId("select-matches").disabled = Boolean(run) || !matches.some((item) => selectable(item) && !selected.has(key(item)));
  byId("clear-selection").disabled = Boolean(run) || !selected.size;
  byId("review").disabled = Boolean(run) || !selected.size
    || Math.max(preferences?.blockedUntil ?? 0, reddit.blockedUntil) > Date.now();
}

async function protect(item) {
  try {
    const updated = await navigator.locks.request(runLock, { ifAvailable: true }, (lock) => {
      if (!lock) throw new Error("Another Reddit Cleaner tab is using this library.");
      return updateItem(item, (current) => ({ ...current, protected: !current.protected }));
    });
    Object.assign(item, updated);
    if (item.protected) selected.delete(key(item));
    render();
    byId("items").querySelector(`[data-protect="${key(item)}"]`)?.focus();
  } catch (error) {
    notice(error.message, true);
  }
}

function itemRow(item) {
  const row = document.createElement("li");
  row.className = "history-item";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.disabled = Boolean(run) || !selectable(item);
  checkbox.checked = selected.has(key(item));
  const body = document.createElement("div");
  body.className = "item-body";
  const meta = document.createElement("p");
  meta.className = "item-meta";
  const community = item.subreddit ? ` · r/${item.subreddit}` : "";
  const time = item.removedAt && item.status === "removed" ? ` · ${date.format(item.removedAt)} · ${item.id}` : "";
  meta.textContent = `${kinds[item.kind]}${community}${time}`;
  const title = document.createElement(item.permalink ? "a" : "span");
  title.className = "item-title";
  const titleText = item.title || item.text || (item.status === "removed" ? `Removed ${kinds[item.kind].toLowerCase()}` : item.id);
  title.textContent = titleText.slice(0, 170);
  if (item.permalink) {
    title.href = item.permalink;
    title.target = "_blank";
    title.rel = "noopener noreferrer";
  }
  checkbox.setAttribute("aria-label", `Select ${title.textContent}`);
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) selected.add(key(item));
    else selected.delete(key(item));
    updateSelection();
  });
  body.append(meta, title);
  if (item.text && item.title) {
    const excerpt = document.createElement("p");
    excerpt.className = "item-excerpt";
    excerpt.textContent = item.text.slice(0, 200);
    body.append(excerpt);
  }
  const actions = document.createElement("div");
  actions.className = "item-actions";
  const status = statusOf(item);
  if (status !== "available") {
    const badge = document.createElement("span");
    badge.className = "item-status";
    badge.textContent = statuses[status];
    actions.append(badge);
  }
  if (item.status !== "removed") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "text-button protect";
    button.dataset.protect = key(item);
    button.textContent = item.protected ? "Unprotect" : "Protect";
    button.disabled = Boolean(run);
    button.addEventListener("click", () => protect(item));
    actions.append(button);
  }
  row.append(checkbox, body, actions);
  return row;
}

function render() {
  const connected = Boolean(account);
  document.body.classList.toggle("connected", connected);
  byId("connect").hidden = connected;
  byId("history").hidden = !connected;
  byId("account").hidden = !connected;
  byId("account").textContent = connected ? `u/${account}` : "";
  updateToolbar();
  if (!connected) return;

  matches = filterItems();
  const totalPages = Math.ceil(matches.length / pageSize);
  page = Math.max(0, Math.min(page, totalPages - 1));
  byId("items").replaceChildren(...matches.slice(page * pageSize, (page + 1) * pageSize).map(itemRow));
  byId("empty").hidden = matches.length > 0;
  byId("empty").textContent = entries.length ? "No saved items match these filters." : "Sync to find your Reddit history.";
  byId("pagination").hidden = totalPages < 2;
  byId("page").textContent = `${page + 1} of ${totalPages}`;
  byId("previous").disabled = page === 0;
  byId("next").disabled = page + 1 === totalPages;
  updateSelection();
}

async function loadLibrary() {
  preferences = await getSettings();
  if (account) {
    const [saved, savedCheckpoints] = await Promise.all([
      listItems(account),
      Promise.all(Object.keys(kinds).map((kind) => getCheckpoint(account, kind))),
    ]);
    entries = saved.sort((a, b) => (b.createdAt ?? b.firstSeenAt) - (a.createdAt ?? a.firstSeenAt));
    checkpoints = new Map(savedCheckpoints.filter(Boolean).map((state) => [state.kind, state]));
    const eligible = new Set(entries.filter(selectable).map(key));
    for (const id of selected) if (!eligible.has(id)) selected.delete(id);
  }
  render();
}

async function network(stoppable, task) {
  if (run) return;
  run = { controller: new AbortController(), stoppable };
  render();
  try {
    await navigator.locks.request(runLock, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("Another Reddit Cleaner tab is using Reddit.");
      const settings = await getSettings();
      reddit.blockedUntil = Math.max(reddit.blockedUntil, settings.blockedUntil);
      try {
        reddit.checkCooldown();
        await task(run.controller.signal, settings);
      } finally {
        await reddit.cooldownSaved;
        reddit.cooldownSaved = undefined;
      }
    });
  } catch (error) {
    notice(error instanceof RateLimitError ? cooldownMessage(error.until) : error.message, true);
  } finally {
    run = null;
    try {
      await loadLibrary();
    } catch (error) {
      notice(error.message, true);
    }
  }
}

function connect() {
  return network(false, async () => {
    notice("Checking your Reddit sign-in…");
    const signedIn = await reddit.connect();
    if (!signedIn) {
      account = null;
      entries = [];
      selected.clear();
      byId("sign-in").hidden = false;
      byId("connect-button").textContent = "Check sign-in";
      notice("Sign in on Reddit, then return here and check again.");
      return;
    }
    const next = signedIn.toLowerCase();
    if (account !== next) selected.clear();
    account = next;
    page = 0;
    await saveSettings({ account });
    notice("");
  });
}

function sync(restart = false) {
  return network(true, async (signal, settings) => {
    notice("Checking Reddit for new items…");
    const progress = await syncHistory(reddit, account, scopedKinds(), {
      signal,
      restart,
      delay: settings.syncDelay,
      report: ({ pages, added }) => notice(`Saved ${plural(added, "new item")} · checked ${plural(pages, "page")}.`),
    });
    const label = signal.aborted ? "Sync stopped" : "Sync complete";
    notice(`${label}. Saved ${plural(progress.added, "new item")}.`);
  });
}

function reviewCleanup() {
  review = entries.filter((item) => selectable(item) && selected.has(key(item)));
  if (!review.length) return;
  const counts = Object.keys(kinds)
    .map((kind) => ({ kind, count: review.filter((item) => item.kind === kind).length }))
    .filter(({ count }) => count);
  const details = counts.map(({ kind, count }) =>
    `${kind === "upvotes" ? "Remove" : "Delete"} ${plural(count, kinds[kind].toLowerCase())}`);
  byId("confirm-detail").textContent = `${details.join(". ")} from u/${account}.`;
  const visible = new Set(matches.map(key));
  const outside = review.filter((item) => !visible.has(key(item))).length;
  byId("confirm-scope").hidden = !outside;
  byId("confirm-scope").textContent = `${plural(outside, "selected item")} outside these filters.`;
  byId("confirm-warning").hidden = counts.every(({ kind }) => kind === "upvotes");
  byId("confirm").returnValue = "";
  byId("confirm").showModal();
}

byId("connect-button").addEventListener("click", connect);
byId("account").addEventListener("click", connect);
byId("sign-in").addEventListener("click", () => reddit.openSignIn().catch((error) => notice(error.message, true)));
byId("sync").addEventListener("click", () => sync());
byId("stop").addEventListener("click", () => {
  run?.controller.abort();
  updateToolbar();
});
byId("filters").addEventListener("submit", (event) => event.preventDefault());
byId("filters").addEventListener("input", () => {
  page = 0;
  render();
});
byId("select-matches").addEventListener("click", () => {
  for (const item of matches) if (selectable(item)) selected.add(key(item));
  render();
});
byId("clear-selection").addEventListener("click", () => {
  selected.clear();
  render();
});
byId("previous").addEventListener("click", () => { page--; render(); });
byId("next").addEventListener("click", () => { page++; render(); });
byId("review").addEventListener("click", reviewCleanup);
byId("confirm").addEventListener("close", () => {
  if (byId("confirm").returnValue !== "apply") return;
  const planned = review;
  network(true, async (signal, settings) => {
    let removed = 0;
    let skipped = 0;
    notice(`Cleaning up ${plural(planned.length, "item")}…`);
    await cleanHistory(reddit, account, planned, {
      signal,
      delay: settings.delay,
      report: (confirmed) => {
        if (confirmed) removed++;
        else skipped++;
        notice(`Confirmed ${plural(removed, "removal")}. ${plural(skipped, "item")} skipped.`);
      },
    });
    notice(`${signal.aborted ? "Cleanup stopped" : "Cleanup complete"}. Confirmed ${plural(removed, "removal")}. ${plural(skipped, "item")} skipped.`);
  });
});

byId("settings-button").addEventListener("click", () => {
  byId("delay").value = preferences.delay;
  byId("sync-delay").value = preferences.syncDelay;
  byId("settings").showModal();
});
byId("close-settings").addEventListener("click", () => byId("settings").close());
byId("preferences").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const delay = byId("delay").valueAsNumber;
    const syncDelay = byId("sync-delay").valueAsNumber;
    await saveSettings({ delay, syncDelay });
    preferences = await getSettings();
    byId("settings").close();
    notice("Settings saved.");
  } catch (error) {
    notice(error.message, true);
  }
});
byId("restart").addEventListener("click", () => {
  byId("settings").close();
  sync(true);
});
byId("forget").addEventListener("click", async () => {
  if (!window.confirm(`Clear the saved history and protections for u/${account} in this browser?`)) return;
  try {
    await navigator.locks.request(runLock, { ifAvailable: true }, (lock) => {
      if (!lock) throw new Error("Another Reddit Cleaner tab is using this library.");
      return clearLibrary(account);
    });
    selected.clear();
    byId("settings").close();
    await loadLibrary();
    notice("Local history cleared.");
  } catch (error) {
    notice(error.message, true);
  }
});

try {
  preferences = await getSettings();
  account = preferences.account;
  await loadLibrary();
  if (preferences.blockedUntil > Date.now()) notice(cooldownMessage(preferences.blockedUntil), true);
} catch (error) {
  notice(error.message, true);
}
