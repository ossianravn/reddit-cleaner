import { cleanHistory, RedditTab, scanHistory } from "./reddit.js";

const byId = (id) => document.getElementById(id);
const reddit = new RedditTab();
const choose = byId("choose");
const subredditInput = byId("subreddits");
const confirm = byId("confirm");
const panels = ["connect", "choose", "review", "activity", "result"];
const number = new Intl.NumberFormat();
const list = new Intl.ListFormat();
const kindNames = { posts: "post", comments: "comment", upvotes: "post upvote" };
const scans = new Map();
let account;
let plan;
let stopRequested = false;

function show(panel, focusTarget) {
  for (const id of panels) byId(id).hidden = id !== panel;
  byId(focusTarget)?.focus();
}

function message(id, text) {
  const element = byId(id);
  element.textContent = text;
  element.hidden = !text;
}

function itemCount(count, noun = "item") {
  return `${number.format(count)} ${noun}${count === 1 ? "" : "s"}`;
}

function describeCounts(counts, kinds = ["posts", "comments"]) {
  return list.format(kinds.map((kind) => itemCount(counts[kind], kindNames[kind])));
}

function emptyCounts() {
  return { posts: 0, comments: 0, upvotes: 0 };
}

function deletionCount(counts) {
  return counts.posts + counts.comments;
}

function cleanupButton(counts) {
  if (!counts.upvotes) return `Delete ${itemCount(deletionCount(counts))}`;
  if (!deletionCount(counts)) return `Remove ${itemCount(counts.upvotes, "upvote")}`;
  return "Delete items and remove upvotes";
}

function selectedKinds() {
  return new FormData(choose).getAll("kind");
}

function updateScope() {
  const kinds = selectedKinds();
  const missing = kinds.filter((kind) => !scans.has(kind));
  const ready = kinds.length > 0 && missing.length === 0;
  const button = byId("scan-button");
  button.disabled = kinds.length === 0;
  button.textContent = ready ? "Review matches" : missing.length === 1 ? `Scan ${missing[0]}` : "Scan profile";
  byId("rescan").hidden = !ready;
  message("scan-message", ready ? "Using your completed scan." : "");
}

function showSelection() {
  updateScope();
  show("choose", "scan-button");
}

function readSubreddits() {
  const text = subredditInput.value.trim();
  const names = text.split(/[\s,]+/).filter(Boolean).map((name) => name.toLowerCase().replace(/^\/?r\//, ""));
  const valid = (!text || names.length > 0) && names.every((name) => /^[a-z0-9_]+$/.test(name));
  subredditInput.setCustomValidity(valid ? "" : "Enter subreddit names like r/books, separated by commas.");
  return subredditInput.reportValidity() ? new Set(names) : null;
}

function subredditNames(subreddits) {
  return [...subreddits].map((name) => `r/${name}`).join(", ");
}

function matchesSubreddit(item, subreddits) {
  return subreddits.size === 0 || subreddits.has(item.subreddit);
}

function buildPlan(kinds, subreddits) {
  const counts = emptyCounts();
  const unavailable = emptyCounts();
  const pages = [];
  for (const kind of kinds) {
    for (const page of scans.get(kind) ?? []) {
      const items = [];
      for (const item of page.items) {
        if (!matchesSubreddit(item, subreddits)) continue;
        if (item.actionable) items.push(item);
        else unavailable[kind]++;
      }
      if (items.length) pages.push({ ...page, items });
      counts[kind] += items.length;
    }
  }
  return { counts, unavailable, pages, subreddits };
}

async function connect() {
  show("connect");
  message("account", "");
  message("connect-message", "Checking your Reddit sign-in…");
  byId("sign-in").hidden = true;
  const button = byId("connect-button");
  button.disabled = true;

  try {
    const signedIn = await reddit.connect();
    if (signedIn?.toLowerCase() !== account?.toLowerCase()) scans.clear();
    account = signedIn;
    if (!account) {
      message("connect-message", "Sign in to Reddit, then return here and check again.");
      button.textContent = "Check sign-in";
      byId("sign-in").hidden = false;
      return;
    }

    message("account", `u/${account}`);
    button.textContent = "Connect to Reddit";
    showSelection();
  } catch (error) {
    message("connect-message", error.message);
  } finally {
    const shouldFocus = !byId("connect").hidden && document.activeElement === document.body;
    button.disabled = false;
    if (shouldFocus) button.focus();
  }
}

function activity(title, summary, total) {
  stopRequested = false;
  byId("activity-title").textContent = title;
  byId("activity-summary").textContent = summary;
  byId("stop").textContent = "Stop";
  byId("stop").disabled = false;

  const progress = byId("progress");
  if (total) {
    progress.max = total;
    progress.value = 0;
  } else {
    progress.removeAttribute("value");
  }
  show("activity", "activity-title");
}

function result(title, summary, note = "") {
  byId("result-title").textContent = title;
  byId("result-summary").textContent = summary;
  message("result-message", note);
  show("result", "result-title");
}

function review(kinds) {
  const total = deletionCount(plan.counts) + plan.counts.upvotes;
  message("review-subreddits", subredditNames(plan.subreddits));
  byId("review-title").textContent = total ? "Review your cleanup" : "No items available for cleanup";
  byId("counts").replaceChildren(...kinds.map((kind) => {
    const row = document.createElement("div");
    const label = document.createElement("dt");
    const count = document.createElement("dd");
    const name = kindNames[kind];
    label.textContent = name[0].toUpperCase() + name.slice(1) + "s";
    count.textContent = number.format(plan.counts[kind]);
    row.append(label, count);
    return row;
  }));
  const notes = [];
  const unavailableDeletes = deletionCount(plan.unavailable);
  if (unavailableDeletes) {
    notes.push(`Old Reddit did not offer a Delete button for ${itemCount(unavailableDeletes)}.`);
  }
  if (plan.unavailable.upvotes) {
    notes.push(`Old Reddit did not offer a way to remove ${itemCount(plan.unavailable.upvotes, "upvote")}.`);
  }
  message("review-message", notes.join(" "));
  byId("review-action").hidden = total === 0;
  byId("review-action").textContent = `${cleanupButton(plan.counts)}…`;
  show("review", "review-title");
}

async function scan(refresh = false) {
  const kinds = selectedKinds();
  if (!kinds.length) {
    show("choose");
    return;
  }

  const subreddits = readSubreddits();
  if (!subreddits) return;
  const missing = kinds.filter((kind) => refresh || !scans.has(kind));
  if (missing.length) {
    const { counts } = buildPlan(kinds.filter((kind) => !missing.includes(kind)), subreddits);
    activity("Scanning your profile", `Found ${describeCounts(counts, kinds)} so far.`);
    try {
      for (const kind of missing) {
        const pages = await scanHistory(reddit, account, kind, () => stopRequested, (items) => {
          counts[kind] += items.filter((item) => item.actionable && matchesSubreddit(item, subreddits)).length;
          byId("activity-summary").textContent = `Found ${describeCounts(counts, kinds)} so far.`;
        });
        if (stopRequested) {
          result("Scan stopped", "You can change your selection or start a new scan.");
          return;
        }
        scans.set(kind, pages);
      }
    } catch (error) {
      result("Scan stopped", error.message);
      return;
    }
  }

  plan = buildPlan(kinds, subreddits);
  review(kinds);
}

async function runCleanup() {
  const { counts } = plan;
  const total = deletionCount(counts) + counts.upvotes;
  const confirmed = emptyCounts();
  let changed = 0;
  activity("Cleaning up your history", `0 of ${itemCount(total, "change")} confirmed.`, total);

  let failure;
  try {
    await navigator.locks.request("reddit-cleaner-delete", { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("Another Reddit Cleaner tab is already cleaning up items.");
      scans.clear();
      await cleanHistory(reddit, account, plan, () => stopRequested, (change) => {
        confirmed[change.kind] += change.confirmed ?? 0;
        changed += change.changed ?? 0;
        const done = deletionCount(confirmed) + confirmed.upvotes;
        byId("progress").value = done;
        byId("activity-summary").textContent = `${number.format(done)} of ${itemCount(total, "change")} confirmed.`;
      });
    });
  } catch (error) {
    failure = error;
  }

  const done = deletionCount(confirmed) + confirmed.upvotes;
  const summaries = [];
  if (deletionCount(counts)) summaries.push(`Confirmed deletion of ${describeCounts(confirmed)}.`);
  if (counts.upvotes) summaries.push(`Confirmed removal of ${itemCount(confirmed.upvotes, "post upvote")}.`);
  const summary = summaries.join(" ");
  if (failure) {
    result("Cleanup stopped", summary, failure.message);
  } else if (stopRequested && done + changed < total) {
    result("Cleanup stopped", summary, "Scan again when you’re ready to continue.");
  } else if (changed) {
    result("Cleanup finished with changes", summary, `${itemCount(changed)} changed during cleanup. Scan again to check.`);
  } else {
    result("Cleanup complete", summary, "Scan again to check whether Reddit now shows older items.");
  }
  plan = null;
}

byId("connect-button").addEventListener("click", connect);
byId("sign-in").addEventListener("click", () => {
  reddit.openSignIn().catch(() => message("connect-message", "Could not open Reddit sign-in. Try again."));
});
byId("reconnect").addEventListener("click", connect);
byId("result-back").addEventListener("click", showSelection);
byId("again").addEventListener("click", () => scan(true));
byId("rescan").addEventListener("click", () => scan(true));
byId("back").addEventListener("click", showSelection);
subredditInput.addEventListener("input", () => subredditInput.setCustomValidity(""));
choose.addEventListener("change", updateScope);
choose.addEventListener("submit", (event) => {
  event.preventDefault();
  scan();
});
byId("stop").addEventListener("click", () => {
  stopRequested = true;
  byId("stop").textContent = "Stopping…";
  byId("stop").disabled = true;
});

byId("review-action").addEventListener("click", () => {
  const { counts } = plan;
  const deletes = deletionCount(counts);
  const upvotes = itemCount(counts.upvotes, "post upvote");
  let title = "Remove these post upvotes?";
  let action = `Remove ${upvotes}`;
  if (deletes) {
    title = counts.upvotes ? "Delete items and remove upvotes?" : "Permanently delete these items?";
    action = `Delete ${describeCounts(counts)}`;
    if (counts.upvotes) action += ` and remove ${upvotes}`;
  }
  const scope = plan.subreddits.size ? ` in ${subredditNames(plan.subreddits)}` : "";
  byId("confirm-title").textContent = title;
  byId("confirm-detail").textContent = `${action} from u/${account}${scope}?`;
  byId("confirm-warning").hidden = !deletes;
  byId("confirm-action").textContent = cleanupButton(counts);
  confirm.returnValue = "";
  confirm.showModal();
});
confirm.addEventListener("close", () => {
  const choice = confirm.returnValue;
  confirm.returnValue = "";
  if (choice === "apply") runCleanup();
});
