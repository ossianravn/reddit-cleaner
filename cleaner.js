import { deleteHistory, RedditTab, scanHistory } from "./reddit.js";

const byId = (id) => document.getElementById(id);
const reddit = new RedditTab();
const choose = byId("choose");
const confirm = byId("confirm");
const panels = ["connect", "choose", "review", "activity", "result"];
const number = new Intl.NumberFormat();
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

function describeCounts(counts) {
  return `${itemCount(counts.posts, "post")} and ${itemCount(counts.comments, "comment")}`;
}

function selectedKinds() {
  return new FormData(choose).getAll("kind");
}

function updateScope() {
  byId("scan-button").disabled = selectedKinds().length === 0;
}

async function connect() {
  show("connect");
  message("account", "");
  message("connect-message", "Checking your Reddit sign-in…");
  byId("sign-in").hidden = true;
  const button = byId("connect-button");
  button.disabled = true;

  try {
    account = await reddit.connect();
    if (!account) {
      message("connect-message", "Sign in to Reddit, then return here and check again.");
      button.textContent = "Check sign-in";
      byId("sign-in").hidden = false;
      return;
    }

    message("account", `u/${account}`);
    button.textContent = "Connect to Reddit";
    updateScope();
    show("choose", "scan-button");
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
  const total = plan.counts.posts + plan.counts.comments;
  byId("review-title").textContent = total ? "Review your cleanup" : "No deletable items found";
  byId("counts").replaceChildren(...kinds.map((kind) => {
    const row = document.createElement("div");
    const label = document.createElement("dt");
    const count = document.createElement("dd");
    label.textContent = kind === "posts" ? "Posts" : "Comments";
    count.textContent = number.format(plan.counts[kind]);
    row.append(label, count);
    return row;
  }));
  message("review-message", plan.counts.unavailable
    ? `Old Reddit did not offer a Delete button for ${itemCount(plan.counts.unavailable)}.`
    : "");
  byId("review-delete").hidden = total === 0;
  byId("review-delete").textContent = `Delete ${itemCount(total)}…`;
  show("review", "review-title");
}

async function scan() {
  const kinds = selectedKinds();
  if (!kinds.length) {
    show("choose");
    return;
  }

  plan = null;
  activity("Scanning your profile", "Looking for items you can delete…");
  try {
    const scanned = await scanHistory(reddit, account, kinds, () => stopRequested, (counts) => {
      byId("activity-summary").textContent = `Found ${describeCounts(counts)} so far.`;
    });
    if (stopRequested) {
      result("Scan stopped", "Your Reddit history is untouched.");
      return;
    }
    plan = scanned;
    review(kinds);
  } catch (error) {
    result("Scan stopped", "Your Reddit history is untouched.", error.message);
  }
}

async function runDeletion() {
  const total = plan.counts.posts + plan.counts.comments;
  const deleted = { posts: 0, comments: 0 };
  let changed = 0;
  activity("Deleting your history", `0 of ${itemCount(total)} confirmed deleted.`, total);

  let failure;
  try {
    await navigator.locks.request("reddit-cleaner-delete", { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error("Another Reddit Cleaner tab is already deleting items.");
      await deleteHistory(reddit, account, plan, () => stopRequested, (change) => {
        deleted[change.kind] += change.deleted ?? 0;
        changed += change.changed ?? 0;
        const done = deleted.posts + deleted.comments;
        byId("progress").value = done;
        byId("activity-summary").textContent = `${number.format(done)} of ${itemCount(total)} confirmed deleted.`;
      });
    });
  } catch (error) {
    failure = error;
  }

  const done = deleted.posts + deleted.comments;
  const summary = `Confirmed deletion of ${describeCounts(deleted)}.`;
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
byId("result-back").addEventListener("click", () => show("choose", "scan-button"));
byId("again").addEventListener("click", scan);
byId("back").addEventListener("click", () => show("choose", "scan-button"));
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

byId("review-delete").addEventListener("click", () => {
  const total = plan.counts.posts + plan.counts.comments;
  byId("confirm-detail").textContent = `Delete ${describeCounts(plan.counts)} from u/${account}?`;
  byId("confirm-delete").textContent = `Delete ${itemCount(total)}`;
  confirm.returnValue = "";
  confirm.showModal();
});
confirm.addEventListener("close", () => {
  const choice = confirm.returnValue;
  confirm.returnValue = "";
  if (choice === "delete") runDeletion();
});
