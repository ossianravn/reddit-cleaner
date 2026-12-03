"""Exercise the unpacked extension in Playwright Chromium with a fake Reddit profile."""

import argparse
import re
import sys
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
  if (target.matches(".arrow")) {
    const active = target.classList.contains("upmod");
    target.classList.replace("upmod", "up");
    await fetch("/fixture-vote/" + thing.dataset.fullname + "?active=" + active, { method: "POST" });
    return;
  }
  if (target.matches(".togglebutton")) {
    thing.querySelector(".main").classList.remove("active");
    thing.querySelector(".error").classList.add("active");
    return;
  }
  thing.remove();
  await fetch("/fixture-delete/" + thing.dataset.fullname, { method: "POST" });
});
</script>
"""


def listing(ids, next_page="", votes=None):
    subreddits = {
        "t3_new": "CATS",
        "t3_blocked": "cats",
        "t1_comment": "dogs",
        "t1_other": "birds",
        "t1_unavailable": "birds",
        "t3_voteother": "birds",
    }
    rows = []
    for item in ids:
        controls = "" if item == "t1_unavailable" else CONTROLS
        author = "test-account"
        midcol = ""
        if votes is not None:
            subreddits.setdefault(item, "cats")
            controls = ""
            author = "another-user"
            midcol = f'<div class="midcol"><div class="arrow {votes[item]}" role="button"></div></div>'
        subreddit = f' data-subreddit="{subreddits[item]}"' if item in subreddits else ""
        parent = '<div class="parent"><a class="subreddit" href="/r/cats/">cats</a></div>' if item == "t3_old" else ""
        rows.append(
            f'<div class="thing" data-fullname="{item}" data-author="{author}"{subreddit}>'
            f'{parent}{midcol}<div class="entry">{controls}</div></div>'
        )
    return (
        '<!doctype html>' + HEADER + '<div id="siteTable">'
        + ("".join(rows) or '<p id="noresults">No items</p>') + next_page + "</div>" + SCRIPT
    )


def run(executable, preview):
    remaining = {"t3_new", "t3_old", "t1_comment", "t1_other", "t1_unlabeled", "t1_unavailable"}
    requests = []
    vote_requests = []
    votes = {
        "t3_votenew": "upmod",
        "t3_voteold": "upmod",
        "t3_voteother": "upmod",
        "t3_votearchived": "upmod archived",
        "t3_voteneutral": "up",
        "t3_votedown": "downmod",
    }
    listing_reads = []
    signed_in = False
    account_changed = False

    def serve(route):
        url = urlparse(route.request.url)
        path = url.path.rstrip("/")
        if url.hostname != "old.reddit.com":
            route.abort()
            return
        if path == "/user/me":
            route.fulfill(content_type="text/html", body=HEADER if signed_in else "<h1>Sign in</h1>")
        elif path == PROFILE + "/submitted":
            listing_reads.append("posts")
            if parse_qs(url.query).get("after") == ["t3_new"]:
                if "t3_new" not in remaining:
                    route.fulfill(status=400, body="Cursor was deleted")
                    return
                body = listing(["t3_old"] if "t3_old" in remaining else [])
            else:
                ids = [item for item in ("t3_new", "t3_blocked") if item in remaining]
                next_page = ""
                if "t3_old" in remaining:
                    next_page = '<span class="nextprev"><a rel="nofollow next" href="?after=t3_new">next</a></span>'
                body = listing(ids, next_page)
            if account_changed:
                body = body.replace("test-account", "another-account")
            route.fulfill(content_type="text/html", body=body)
        elif path == PROFILE + "/comments":
            listing_reads.append("comments")
            ids = [item for item in ("t1_comment", "t1_other", "t1_unlabeled", "t1_unavailable") if item in remaining]
            route.fulfill(content_type="text/html", body=listing(ids))
        elif path == PROFILE + "/upvoted":
            listing_reads.append("upvotes")
            if parse_qs(url.query).get("after") == ["t3_votenew"]:
                if "t3_votenew" not in votes:
                    route.fulfill(status=400, body="Cursor was removed")
                    return
                body = listing(["t3_voteold"] if "t3_voteold" in votes else [], votes=votes)
            else:
                ids = [item for item in votes if item != "t3_voteold"]
                next_page = ""
                if "t3_voteold" in votes:
                    next_page = '<span class="nextprev"><a rel="nofollow next" href="?after=t3_votenew">next</a></span>'
                body = listing(ids, next_page, votes=votes)
            route.fulfill(content_type="text/html", body=body)
        elif path.startswith("/fixture-vote/") and route.request.method == "POST":
            item = path.rsplit("/", 1)[1]
            vote_requests.append((item, url.query))
            if item == "t3_voteblocked":
                route.fulfill(status=429, body="Slow down")
            else:
                votes.pop(item)
                route.fulfill(status=200, body="{}")
        elif path.startswith("/fixture-delete/") and route.request.method == "POST":
            item = path.rsplit("/", 1)[1]
            requests.append(item)
            if item == "t3_blocked":
                route.fulfill(status=429, body="Slow down")
            else:
                remaining.remove(item)
                route.fulfill(status=200, body="{}")
        else:
            route.fulfill(status=404, body="Unexpected fixture route")

    with TemporaryDirectory(prefix="reddit-cleaner-") as profile_dir, sync_playwright() as playwright:
        browser = playwright.chromium.launch_persistent_context(
            profile_dir,
            executable_path=executable,
            channel="chromium",
            args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}"],
            viewport={"width": 1000, "height": 760},
        )
        try:
            browser.route(re.compile(r"^https?://"), serve)
            worker = browser.service_workers[0] if browser.service_workers else browser.wait_for_event("serviceworker")
            extension_id = urlparse(worker.url).hostname
            page = browser.pages[0]
            page.set_default_timeout(12000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(f"chrome-extension://{extension_id}/cleaner.html")
            expect(page.get_by_role("heading", name="Clear your Reddit history.")).to_be_visible()
            page.get_by_role("button", name="Connect to Reddit").click()
            expect(page.get_by_role("button", name="Open Reddit sign-in")).to_be_visible()

            signed_in = True
            page.get_by_role("button", name="Check sign-in").click()
            expect(page.get_by_text("u/test-account", exact=True)).to_be_visible()
            expect(page.get_by_text("Delete posts", exact=True)).to_have_css("font-size", "16px")
            expect(page.get_by_role("checkbox", name="Remove post upvotes")).not_to_be_checked()
            if preview:
                page.screenshot(path=preview)

            page.set_viewport_size({"width": 360, "height": 720})
            page.emulate_media(color_scheme="dark")
            assert page.evaluate("document.documentElement.scrollWidth") == 360
            expect(page.get_by_role("button", name="Scan profile")).to_be_in_viewport()
            if preview:
                compact = Path(preview).with_stem(Path(preview).stem + "-compact")
                page.screenshot(path=compact)
            page.set_viewport_size({"width": 1000, "height": 760})
            page.emulate_media(color_scheme="light")

            page.get_by_role("checkbox", name="Comments").uncheck()
            page.get_by_role("button", name="Scan posts").click()
            expect(page.get_by_role("button", name="Delete 2 items…")).to_be_visible(timeout=20000)
            assert listing_reads == ["posts", "posts"], listing_reads

            page.get_by_role("button", name="Change selection").click()
            page.get_by_role("checkbox", name="Comments").check()
            page.get_by_role("button", name="Scan comments").click()
            expect(page.get_by_role("button", name="Delete 5 items…")).to_be_visible()
            assert listing_reads == ["posts", "posts", "comments"], listing_reads
            expect(page.get_by_text("Old Reddit did not offer a Delete button for 1 item.")).to_be_visible()

            page.get_by_role("button", name="Change selection").click()
            expect(page.get_by_text("Using your completed scan.")).to_be_visible()
            page.get_by_role("button", name="Review matches").click()
            expect(page.get_by_role("button", name="Delete 5 items…")).to_be_visible()
            assert listing_reads == ["posts", "posts", "comments"], listing_reads

            page.get_by_role("button", name="Change selection").click()
            subreddits = page.get_by_role("textbox", name="Subreddits")
            subreddits.fill("r/")
            page.get_by_role("button", name="Review matches").click()
            assert subreddits.evaluate("(input) => input.validity.customError")
            subreddits.fill("r/CATS")
            page.get_by_role("button", name="Review matches").click()
            expect(page.get_by_role("button", name="Delete 2 items…")).to_be_visible()
            assert listing_reads == ["posts", "posts", "comments"], listing_reads

            page.get_by_role("button", name="Change selection").click()
            subreddits.fill("r/CATS, /r/dogs, cats")
            page.get_by_role("button", name="Review matches").click()
            expect(page.get_by_text("r/cats, r/dogs", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Delete 3 items…")).to_be_visible()
            assert listing_reads == ["posts", "posts", "comments"], listing_reads
            assert requests == [], requests
            page.get_by_role("button", name="Delete 3 items…").click()
            expect(page.get_by_role("dialog").get_by_text("in r/cats, r/dogs?")).to_be_visible()
            expect(page.get_by_role("button", name="Cancel")).to_be_focused()
            page.keyboard.press("Escape")
            expect(page.get_by_role("dialog")).to_have_count(0)
            assert requests == [], requests

            page.get_by_role("button", name="Delete 3 items…").click()
            page.get_by_role("dialog").get_by_role("button", name="Delete 3 items").click()
            expect(page.get_by_role("heading", name="Cleanup complete")).to_be_visible(timeout=30000)
            expect(page.get_by_text("Confirmed deletion of 2 posts and 1 comment.")).to_be_visible()
            assert requests == ["t1_comment", "t3_old", "t3_new"], requests
            assert remaining == {"t1_other", "t1_unlabeled", "t1_unavailable"}, remaining

            remaining.add("t3_blocked")
            page.get_by_role("button", name="Scan again").click()
            page.get_by_role("button", name="Delete 1 item…").click()
            page.get_by_role("dialog").get_by_role("button", name="Delete 1 item").click()
            expect(page.get_by_role("heading", name="Cleanup stopped")).to_be_visible(timeout=20000)
            expect(page.get_by_text("Confirmed deletion of 0 posts and 0 comments.")).to_be_visible()
            assert requests.count("t3_blocked") == 1 and "t3_blocked" in remaining

            page.get_by_role("button", name="Scan again").click()
            page.get_by_role("button", name="Delete 1 item…").click()
            account_changed = True
            page.get_by_role("dialog").get_by_role("button", name="Delete 1 item").click()
            expect(page.get_by_text("Reddit could not verify the same signed-in account.")).to_be_visible()
            assert requests.count("t3_blocked") == 1

            account_changed = False
            page.get_by_role("button", name="Change selection").click()
            page.get_by_role("checkbox", name="Delete comments").uncheck()
            page.get_by_role("checkbox", name="Remove post upvotes").check()
            subreddits.fill("r/cats")
            page.get_by_role("button", name="Scan profile").click()
            page.get_by_role("button", name="Delete items and remove upvotes…").click()
            expect(page.get_by_role("dialog").get_by_text("and remove 2 post upvotes")).to_be_visible()
            page.get_by_role("button", name="Cancel").click()
            assert vote_requests == []

            reads_before_review = listing_reads.copy()
            page.get_by_role("button", name="Change selection").click()
            page.get_by_role("checkbox", name="Delete posts").uncheck()
            page.get_by_role("button", name="Review matches").click()
            expect(page.get_by_text("Old Reddit did not offer a way to remove 3 upvotes.")).to_be_visible()
            assert listing_reads == reads_before_review
            page.get_by_role("button", name="Remove 2 upvotes…").click()
            expect(page.get_by_role("dialog").get_by_text("Remove 2 post upvotes from u/test-account in r/cats?")).to_be_visible()
            page.get_by_role("dialog").get_by_role("button", name="Remove 2 upvotes").click()
            expect(page.get_by_text("Confirmed removal of 2 post upvotes.")).to_be_visible(timeout=20000)
            assert vote_requests == [("t3_voteold", "active=true"), ("t3_votenew", "active=true")], vote_requests
            assert set(votes) == {"t3_voteother", "t3_votearchived", "t3_voteneutral", "t3_votedown"}
            assert requests == ["t1_comment", "t3_old", "t3_new", "t3_blocked"], requests

            votes["t3_voteblocked"] = "upmod"
            page.get_by_role("button", name="Scan again").click()
            page.get_by_role("button", name="Remove 1 upvote…").click()
            page.get_by_role("dialog").get_by_role("button", name="Remove 1 upvote").click()
            expect(page.get_by_role("heading", name="Cleanup stopped")).to_be_visible(timeout=20000)
            expect(page.get_by_text("Confirmed removal of 0 post upvotes.")).to_be_visible()
            assert vote_requests.count(("t3_voteblocked", "active=true")) == 1
            assert "t3_voteblocked" in votes
            assert not errors, errors
            print("Passed: extension load, sign-in retry, responsive layout, scan, cancel,")
            print("scan reuse, subreddit filtering, paginated deletion, rejected deletion, and account change.")
            print("Passed: upvote confirmation, pagination, filtering, and rejected removal.")
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium", help="Path to a Playwright Chromium executable")
    parser.add_argument("--preview", help="Save a screenshot of the selection screen")
    args = parser.parse_args()
    run(args.chromium, args.preview)
