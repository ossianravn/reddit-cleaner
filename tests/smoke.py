"""Exercise the unpacked extension in a separate Chromium profile."""

import argparse
import re
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parents[1]
PROFILE = "/user/test-account"
HEADER = '<div id="header-bottom-right"><span class="user"><a href="/user/test-account/">test-account</a></span></div>'
CONTROLS = """
<form class="del-button">
  <span class="option main active"><a class="togglebutton" href="#">delete</a></span>
  <span class="option error"><a class="yes" href="#">yes</a></span>
</form>
"""
SCRIPT = """
<script>
document.addEventListener("click", async (event) => {
  const { target } = event;
  if (!target.matches(".togglebutton, .yes, .arrow")) return;
  event.preventDefault();
  const thing = target.closest(".thing");
  if (target.matches(".togglebutton")) {
    thing.querySelector(".main").classList.remove("active");
    thing.querySelector(".error").classList.add("active");
    return;
  }
  const voting = target.matches(".arrow");
  const active = target.classList.contains("upmod");
  thing.remove();
  await fetch(voting ? "/api/vote" : "/api/del", {
    method: "POST",
    body: new URLSearchParams({ id: thing.dataset.fullname, active }),
  });
});
</script>
"""

ITEMS = {
    "t3_keep": ("cats", "Keep this post", "Birch tree"),
    "t3_delete": ("cats", "Old post to delete", "Cedar tree"),
    "t3_recent": ("cats", "Newest post", "Linden tree"),
    "t3_old": ("birds", "Older post", ""),
    "t3_deep": ("dogs", "Deep history", ""),
    "t1_comment": ("dogs", "A thread", "Searchable comment body"),
    "t3_vote": ("cats", "Active upvote", ""),
    "t3_other": ("birds", "Other subreddit upvote", ""),
    "t3_neutral": ("cats", "Already neutral", ""),
    "t3_blocked": ("cats", "Rate-limited upvote", ""),
}


def markup(ids, next_link="", votes=None):
    rows = []
    for item in ids:
        community, title, body = ITEMS[item]
        controls = "" if votes is not None else CONTROLS
        arrow = "" if votes is None else f'<div class="midcol"><div class="arrow {votes[item]}" role="button"></div></div>'
        path = f"/r/{community}/comments/{item[3:]}/post/"
        if item.startswith("t1_"):
            path = f"/r/{community}/comments/thread/post/{item[3:]}/"
        row_author = "another-user" if votes is not None else "test-account"
        rows.append(
            f'<div class="thing" data-fullname="{item}" data-author="{row_author}" data-subreddit="{community}">'
            f'{arrow}<div class="entry"><a class="title">{title}</a>'
            f'<div class="usertext-body"><div class="md">{body}</div></div>'
            f'<a class="comments bylink" href="{path}">link</a>{controls}</div></div>'
        )
    return (
        "<!doctype html>" + HEADER + '<div id="siteTable">'
        + ("".join(rows) or '<p id="noresults">No items</p>') + next_link + "</div>" + SCRIPT
    )


def run(executable, preview):
    remaining = {"t3_keep", "t3_delete", "t3_old", "t3_deep", "t1_comment"}
    votes = {"t3_vote": "upmod", "t3_other": "upmod", "t3_neutral": "up"}
    reads = []
    changes = []
    signed_in = False
    listing_limit = True
    other_account = False
    moved_post = False

    def serve(route):
        nonlocal listing_limit
        url = urlparse(route.request.url)
        path = url.path.rstrip("/")
        if url.hostname != "old.reddit.com":
            route.abort()
            return
        if path == "/user/me":
            route.fulfill(content_type="text/html", body=HEADER if signed_in else "<h1>Sign in</h1>")
        elif path == PROFILE + "/submitted":
            after = parse_qs(url.query).get("after", ["head"])[0]
            reads.append(("posts", after))
            if after == "t3_delete" and listing_limit:
                listing_limit = False
                route.fulfill(status=429, headers={"retry-after": "4"}, body="Slow down")
                return
            if after == "t3_delete":
                ids = [] if moved_post else ["t3_old"]
                next_page = '<a rel="next" href="?sort=new&amp;count=50&amp;after=t3_old">next</a>'
            elif after == "t3_old":
                ids, next_page = ["t3_deep"], ""
            else:
                ids = ["t3_recent", "t3_keep", "t3_delete"]
                next_page = '<a rel="next" href="?sort=new&amp;count=25&amp;after=t3_delete">next</a>'
            body = markup([item for item in ids if item in remaining], f'<span class="nextprev">{next_page}</span>')
            if other_account:
                body = body.replace("test-account", "another-account")
            route.fulfill(content_type="text/html", body=body)
        elif path == PROFILE + "/comments":
            reads.append(("comments", "head"))
            route.fulfill(content_type="text/html", body=markup(["t1_comment"] if "t1_comment" in remaining else []))
        elif path == PROFILE + "/upvoted":
            reads.append(("upvotes", "head"))
            route.fulfill(content_type="text/html", body=markup(votes, votes=votes))
        elif path == "/r/birds/comments/old/post":
            if "t3_old" in remaining:
                route.fulfill(content_type="text/html", body=markup(["t3_old"]))
            else:
                route.fulfill(status=404, body="This post has been deleted")
        elif path in {"/api/del", "/api/vote"} and route.request.method == "POST":
            form = parse_qs(route.request.post_data)
            item = form["id"][0]
            changes.append((path, item, time.monotonic(), form["active"][0]))
            if item == "t3_blocked":
                route.fulfill(status=429, body="Slow down")
                return
            if path == "/api/del":
                remaining.remove(item)
            else:
                votes.pop(item)
            route.fulfill(status=200, content_type="application/json", body="{}")
        else:
            route.fulfill(status=404, body="Unexpected fixture route")

    with TemporaryDirectory(prefix="reddit-cleaner-") as directory, sync_playwright() as playwright:
        browser = playwright.chromium.launch_persistent_context(
            directory, executable_path=executable, channel="chromium",
            args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}"],
            viewport={"width": 1080, "height": 800},
        )
        try:
            browser.route(re.compile(r"^https?://"), serve)
            worker = browser.service_workers[0] if browser.service_workers else browser.wait_for_event("serviceworker")
            extension_id = urlparse(worker.url).hostname
            page = browser.pages[0]
            ordinary_errors = []
            page.on("pageerror", lambda error: ordinary_errors.append(str(error)))
            page.goto(f"chrome-extension://{extension_id}/cleaner.html")
            expect(page.get_by_role("heading", name="Your Reddit history")).to_have_css(
                "font-family", re.compile(r'^"Clear Coast",')
            )
            assert page.evaluate("""async () => {
                for (const weight of [400, 600, 700, 800]) {
                    const faces = await document.fonts.load(`${weight} 16px "Clear Coast"`);
                    if (faces.length !== 1 || faces[0].status !== "loaded") return false;
                }
                return true;
            }""")
            page.get_by_role("button", name="Connect to Reddit", exact=True).click()
            expect(page.get_by_role("button", name="Open Reddit sign-in")).to_be_visible()
            signed_in = True
            page.get_by_role("button", name="Check sign-in").click()
            expect(page.get_by_text("u/test-account", exact=True)).to_be_visible()

            page.get_by_role("button", name="Settings", exact=True).click()
            page.get_by_label("Seconds between cleanup actions").fill("1")
            page.get_by_label("Seconds between sync pages").fill("1")
            page.get_by_role("button", name="Save settings").click()
            page.get_by_label("Activity type").select_option("posts")
            page.get_by_role("button", name="Sync posts").click()
            expect(page.get_by_text("Reddit paused requests (HTTP 429)", exact=False)).to_be_visible(timeout=12000)
            expect(page.get_by_text("Keep this post", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Resume sync")).to_be_disabled()
            assert reads == [("posts", "head"), ("posts", "t3_delete")], reads
            page.reload()
            expect(page.get_by_text("Keep this post", exact=True)).to_be_visible()
            page.get_by_label("Activity type").select_option("posts")
            expect(page.get_by_role("button", name="Resume sync")).to_be_enabled(timeout=8000)
            page.get_by_role("button", name="Resume sync").click()
            expect(page.get_by_text("Deep history", exact=True)).to_be_visible(timeout=15000)
            assert reads[2:] == [("posts", "t3_delete"), ("posts", "t3_old")], reads

            page.get_by_role("checkbox", name="Select Keep this post").check()
            page.get_by_role("listitem").filter(has_text="Keep this post").get_by_role("button", name="Protect").click()
            expect(page.get_by_role("checkbox", name="Select Keep this post")).to_be_disabled()
            page.reload()
            expect(page.get_by_role("checkbox", name="Select Keep this post")).to_be_disabled()
            page.get_by_role("button", name="Settings", exact=True).click()
            expect(page.get_by_label("Seconds between cleanup actions")).to_have_value("1")
            expect(page.get_by_label("Seconds between sync pages")).to_have_value("1")
            page.get_by_role("button", name="Cancel", exact=True).click()

            remaining.add("t3_recent")
            page.get_by_label("Activity type").select_option("posts")
            before_latest = len(reads)
            page.get_by_role("button", name="Sync latest").click()
            try:
                expect(page.get_by_text("Newest post", exact=True)).to_be_visible(timeout=15000)
            except AssertionError as error:
                notice = page.locator("#notice").text_content()
                raise AssertionError(f"Latest sync notice: {notice!r}. Requests: {reads[before_latest:]!r}.") from error
            assert reads[before_latest:] == [("posts", "head"), ("posts", "t3_delete")], reads

            page.get_by_label("Search saved history").fill("Cedar tree")
            expect(page.get_by_text("Old post to delete", exact=True)).to_be_visible()
            expect(page.get_by_text("Newest post", exact=True)).to_have_count(0)
            page.get_by_label("Search saved history").clear()
            page.get_by_label("Subreddits").fill("r/cats")
            page.get_by_role("button", name="Select matches").click()
            expect(page.get_by_text("3 matches · 2 selected", exact=True)).to_be_visible()
            page.get_by_role("checkbox", name="Select Newest post").uncheck()
            expect(page.get_by_text("3 matches · 1 selected", exact=True)).to_be_visible()
            page.get_by_role("checkbox", name="Select Newest post").check()
            if preview:
                page.screenshot(path=preview)
            page.set_viewport_size({"width": 390, "height": 780})
            assert page.evaluate("document.documentElement.scrollWidth") == 390
            page.set_viewport_size({"width": 1080, "height": 800})
            page.get_by_role("button", name="Review cleanup").click()
            expect(page.get_by_role("dialog").get_by_text("Delete 2 posts from u/test-account.")).to_be_visible()
            page.keyboard.press("Escape")
            assert changes == []
            other_account = True
            page.get_by_role("button", name="Review cleanup").click()
            page.get_by_role("button", name="Clean up selected").click()
            expect(page.get_by_text("The signed-in Reddit account changed", exact=False)).to_be_visible(timeout=12000)
            assert changes == []
            other_account = False
            page.get_by_role("button", name="Review cleanup").click()
            page.get_by_role("button", name="Clean up selected").click()
            expect(page.get_by_text("Confirmed 2 removals", exact=False)).to_be_visible(timeout=20000)
            assert {item for _, item, _, _ in changes} == {"t3_delete", "t3_recent"}, changes
            assert changes[1][2] - changes[0][2] >= .9, changes
            assert "t3_keep" in remaining
            page.reload()
            page.get_by_role("combobox", name="Status", exact=True).select_option("removed")
            expect(page.get_by_text("Removed post", exact=True)).to_have_count(2)
            expect(page.get_by_text("Cedar tree", exact=False)).to_have_count(0)

            page.get_by_role("combobox", name="Status", exact=True).select_option("all")
            moved_post = True
            page.get_by_role("checkbox", name="Select Older post").check()
            page.get_by_role("button", name="Review cleanup").click()
            page.get_by_role("button", name="Clean up selected").click()
            expect(page.get_by_text("Confirmed 1 removal.", exact=False)).to_be_visible(timeout=15000)
            assert "t3_old" not in remaining

            page.get_by_label("Activity type").select_option("comments")
            page.get_by_role("button", name="Sync comments").click()
            expect(page.get_by_text("Searchable comment body", exact=True)).to_be_visible(timeout=12000)
            page.get_by_role("checkbox", name="Select A thread").check()
            page.get_by_role("button", name="Review cleanup").click()
            page.get_by_role("button", name="Clean up selected").click()
            expect(page.get_by_text("Cleanup complete. Confirmed 1 removal.", exact=False)).to_be_visible(timeout=15000)
            assert "t1_comment" not in remaining
            page.get_by_label("Activity type").select_option("upvotes")
            page.get_by_label("Subreddits").fill("r/cats")
            page.get_by_role("button", name="Sync post upvotes").click()
            expect(page.get_by_text("Active upvote", exact=True)).to_be_visible()
            page.get_by_role("button", name="Select matches").click()
            expect(page.get_by_text("2 matches · 1 selected", exact=True)).to_be_visible()
            page.get_by_role("button", name="Review cleanup").click()
            page.get_by_role("button", name="Clean up selected").click()
            expect(page.get_by_text("Confirmed 1 removal.", exact=False)).to_be_visible(timeout=15000)
            assert [change[:2] for change in changes if change[0] == "/api/vote"] == [("/api/vote", "t3_vote")]
            assert changes[-1][-1] == "true"

            votes["t3_blocked"] = "upmod"
            page.get_by_role("button", name="Sync latest").click()
            expect(page.get_by_text("Rate-limited upvote", exact=True)).to_be_visible()
            page.get_by_role("checkbox", name="Select Rate-limited upvote").check()
            page.get_by_role("button", name="Review cleanup").click()
            page.get_by_role("button", name="Clean up selected").click()
            expect(page.get_by_text("Reddit paused requests (HTTP 429)", exact=False)).to_be_visible(timeout=12000)
            page.reload()
            expect(page.get_by_text("Reddit paused requests (HTTP 429)", exact=False)).to_be_visible()
            page.get_by_role("combobox", name="Status", exact=True).select_option("pending")
            expect(page.get_by_text("Rate-limited upvote", exact=True)).to_be_visible()
            assert sum(item == "t3_blocked" for _, item, _, _ in changes) == 1
            assert "t3_blocked" in votes
            assert not ordinary_errors, ordinary_errors
            print("Passed: IndexedDB reload, page and action 429s, resume, incremental sync,")
            print("search and filters, persistent protection, selection, paced deletes, and upvote removal.")
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium", help="Path to a Playwright Chromium executable")
    parser.add_argument("--preview", help="Save a screenshot of the library")
    args = parser.parse_args()
    run(args.chromium, args.preview)
