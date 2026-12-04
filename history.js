import { confirmRemoval, getCheckpoint, listItems, savePage, updateItem } from "./library.js";
import { listingUrl, ListingError } from "./reddit.js";

const cleanupOrder = ["upvotes", "comments", "posts"];

function wait(ms, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function syncHistory(reddit, account, kinds, { signal, restart, delay, report }) {
  const known = await listItems(account);
  let added = 0;
  let pages = 0;
  for (const kind of kinds) {
    if (signal.aborted) break;
    const previous = await getCheckpoint(account, kind);
    const active = previous?.job;
    const job = !restart && active ? active : {
      url: listingUrl(account, kind),
      since: restart ? null : previous?.completedAt ?? null,
    };
    if (job !== active) {
      await savePage({ account, kind, completedAt: previous?.completedAt ?? null, job }, []);
    }
    const baseline = new Set(known
      .filter((item) => item.kind === kind && item.status !== "removed" && item.firstSeenAt <= job.since)
      .map((item) => item.id));
    const seenItems = new Set(known.filter((item) => item.kind === kind).map((item) => item.id));
    const seenPages = new Set();
    let url = job.url;

    while (url && !signal.aborted) {
      if (pages) await wait(delay * 1000, signal);
      if (signal.aborted) break;
      if (seenPages.has(url)) throw new Error("Reddit repeated a page. Use Start over in Settings to refresh this listing.");
      seenPages.add(url);
      const listing = await reddit.listing(url, account, kind);
      const now = Date.now();
      const rows = listing.items.map((row) => ({ ...row, account, kind, source: url, firstSeenAt: now }));
      // One completely known page provides overlap without following the older listing.
      const overlap = job.since !== null && rows.length > 0 && rows.every(({ id }) => baseline.has(id));
      const next = overlap ? null : listing.next;
      await savePage({
        account,
        kind,
        completedAt: next ? previous?.completedAt ?? null : now,
        job: next ? { url: next, since: job.since } : null,
      }, rows);
      for (const { id } of rows) {
        if (!seenItems.has(id)) added++;
        seenItems.add(id);
      }
      report({ pages: ++pages, added, kind });
      url = next;
    }
  }
  return { pages, added };
}

function pageOrder(source) {
  return Number(new URL(source).searchParams.get("count")) || 0;
}

async function submit(reddit, url, item, direct) {
  const pending = await updateItem(item, (current) => {
    if (current.protected || current.status === "removed") return current;
    return { ...current, status: "pending", acceptedAt: null };
  });
  if (pending.protected || pending.status !== "pending") return false;
  await reddit.change(url, pending, direct);
  await updateItem(pending, (current) => ({ ...current, acceptedAt: Date.now() }));
  return true;
}

async function singleItem(reddit, item, pace, signal) {
  if (!item.permalink || signal.aborted) return false;
  const current = await reddit.itemPage(item);
  if ((current.missing || current.unvoted) && item.acceptedAt) {
    await confirmRemoval(item);
    return true;
  }
  if (!current.actionable || signal.aborted) return false;
  if (!await submit(reddit, item.permalink, item, true)) return false;
  await wait(pace, signal);
  const verified = await reddit.itemPage(item, true);
  if (verified.missing || verified.unvoted) {
    await confirmRemoval(item);
    return true;
  }
  throw new Error("Reddit still shows this item after the cleanup request. Its status is Needs check.");
}

export async function cleanHistory(reddit, account, selected, { signal, delay, report }) {
  const pace = delay * 1000;
  const groups = new Map();
  for (const item of selected) {
    const key = `${item.kind}:${item.source}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  // Later pages use cursors anchored in earlier pages. Remove votes before deleting posts.
  const ordered = [...groups.values()].sort(([a], [b]) =>
    cleanupOrder.indexOf(a.kind) - cleanupOrder.indexOf(b.kind) || pageOrder(b.source) - pageOrder(a.source));

  for (const group of ordered) {
    if (signal.aborted) break;
    const [{ source, kind }] = group;
    let listing;
    try {
      listing = await reddit.listing(source, account, kind);
    } catch (error) {
      if (!(error instanceof ListingError) || ![400, 404].includes(error.status)) throw error;
      listing = { items: [] };
    }
    const moved = [];
    for (let offset = 0; offset < group.length && !signal.aborted; offset += 5) {
      const available = new Set(listing.items.filter((item) => item.actionable).map((item) => item.id));
      const attempted = [];
      for (const item of group.slice(offset, offset + 5)) {
        if (signal.aborted) break;
        if (!available.has(item.id)) {
          moved.push(item);
          continue;
        }
        if (await submit(reddit, source, item, false)) {
          attempted.push(item);
          await wait(pace, signal);
        } else {
          report(false);
        }
      }
      if (!attempted.length) continue;

      listing = await reddit.listing(source, account, kind, true);
      const visible = new Set(listing.items.map((item) => item.id));
      let outstanding = false;
      for (const item of attempted) {
        if (!visible.has(item.id)) {
          await confirmRemoval(item);
          report(true);
        } else {
          outstanding = true;
        }
      }
      if (outstanding) {
        throw new Error("Reddit still shows some items after the cleanup request. Their status is Needs check.");
      }
    }
    for (const item of moved) {
      if (signal.aborted) break;
      report(await singleItem(reddit, item, pace, signal));
    }
  }
}
