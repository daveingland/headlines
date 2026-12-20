#!/usr/bin/env python3
"""Headlines builder: fetches the feeds in feeds.json and writes a static site.

Run by GitHub Actions on a schedule. Standard library only.
"""
import hashlib
import html
import json
import os
import re
import shutil
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

BASE = Path(__file__).resolve().parent
OUT = Path(os.environ.get("OUT_DIR", BASE / "site"))
SITE_URL = os.environ.get("SITE_URL", "").rstrip("/")  # where the last build is published
USER_AGENT = "Mozilla/5.0 (compatible; HeadlinesReader/1.0)"
MAX_FEED_BYTES = 3_000_000
FETCH_TIMEOUT = 15
KEEP_OLD_SECONDS = 3 * 86400  # how long a failing feed keeps its last good stories


# ---------------------------------------------------------------- parsing

def local(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def child(el, *names):
    for c in el:
        if local(c.tag) in names:
            return c
    return None


def child_text(el, *names):
    c = child(el, *names)
    return (c.text or "").strip() if c is not None else ""


def strip_html(s):
    s = re.sub(r"<[^>]+>", " ", s or "")
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def parse_date(s):
    if not s:
        return None
    s = s.strip()
    d = None
    try:
        d = parsedate_to_datetime(s)
    except Exception:
        d = None
    if d is None:
        try:
            d = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except Exception:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return min(int(d.timestamp()), int(time.time()))


def safe_url(u):
    u = (u or "").strip()
    return u if u.lower().startswith(("http://", "https://")) else ""


IMG_EXT = re.compile(r"\.(jpe?g|png|webp|gif)(\?|$)", re.I)


def find_image(item, raw_desc):
    for el in item.iter():
        t = local(el.tag)
        url = el.get("url", "")
        if t == "thumbnail" and safe_url(url):
            return safe_url(url)
        if t in ("content", "enclosure") and safe_url(url):
            kind = (el.get("type") or el.get("medium") or "").lower()
            if kind.startswith("image") or IMG_EXT.search(url):
                return safe_url(url)
    m = re.search(r'<img[^>]+src=["\']([^"\']+)["\']', raw_desc or "", re.I)
    return safe_url(html.unescape(m.group(1))) if m else ""


def item_link(item):
    for c in item:
        if local(c.tag) != "link":
            continue
        if c.text and c.text.strip():
            return safe_url(c.text)
        if c.get("href") and c.get("rel", "alternate") == "alternate":
            return safe_url(c.get("href"))
    return safe_url(child_text(item, "guid", "id"))


def parse_feed(data, is_google):
    root = ET.fromstring(data)
    now = int(time.time())
    out = []
    for el in root.iter():
        if local(el.tag) not in ("item", "entry"):
            continue
        title = strip_html(child_text(el, "title"))
        link = item_link(el)
        if not title or not link:
            continue
        raw_desc = ""
        d = child(el, "description", "summary", "encoded", "content")
        if d is not None:
            raw_desc = d.text or ""
        source = child_text(el, "source")
        if source and title.endswith(" - " + source):
            title = title[: -len(source) - 3].strip()
        summary = "" if is_google else strip_html(raw_desc)
        if summary.lower().startswith(title.lower()[:40]):
            summary = ""
        ts = parse_date(child_text(el, "pubDate", "published", "updated", "date")) or now
        out.append({
            "id": hashlib.sha1(link.encode()).hexdigest()[:12],
            "title": title[:300],
            "link": link,
            "source": source[:60],
            "ts": ts,
            "summary": summary[:220],
            "image": "" if is_google else find_image(el, raw_desc),
        })
    return out


# ---------------------------------------------------------------- fetching

def resolve(feed, city):
    return feed["url"].replace("{city}", urllib.parse.quote(city))


def get(url, limit):
    req = urllib.request.Request(url, headers={
        "User-Agent": USER_AGENT,
        "Accept": "application/rss+xml, application/xml, text/xml, */*"})
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT) as r:
        data = r.read(limit + 1)
    if len(data) > limit:
        raise ValueError("response too large")
    return data


def previous_cache():
    """Stories from the last published build, used when a feed fails."""
    if not SITE_URL:
        return {}
    try:
        data = json.loads(get(SITE_URL + "/data/cache.json", 20_000_000))
        return data if isinstance(data, dict) else {}
    except Exception as e:
        print(f"No previous build to fall back on: {e}")
        return {}


def fetch_all(urls, old):
    now = int(time.time())

    def one(url):
        error = ""
        for attempt in range(2):
            try:
                items = parse_feed(get(url, MAX_FEED_BYTES), "news.google.com" in url)
                if not items:
                    raise ValueError("no stories in feed")
                return url, {"items": items[:60], "ts": now, "error": None}
            except Exception as e:
                error = str(e)[:120]
                time.sleep(2 * (1 - attempt))
        prev = old.get(url) or {"items": [], "ts": 0}
        if now - prev["ts"] > KEEP_OLD_SECONDS:
            prev = {"items": [], "ts": 0}
        return url, {"items": prev["items"], "ts": prev["ts"], "error": error}

    with ThreadPoolExecutor(max_workers=6) as pool:
        return dict(pool.map(one, sorted(set(urls))))


def norm(title):
    return re.sub(r"[^\w ]", "", title.lower())


def build_section(sec, cache, city):
    items, errors, newest = [], [], 0
    for f in sec["feeds"]:
        fc = cache[resolve(f, city)]
        if fc["error"]:
            errors.append(f["name"])
        newest = max(newest, fc["ts"])
        for it in fc["items"][: sec.get("per_feed", 20)]:
            items.append(dict(it, source=it["source"] or f["name"]))
    seen, out = set(), []
    for it in sorted(items, key=lambda i: i["ts"], reverse=True):
        key = norm(it["title"])
        if key in seen:
            continue
        seen.add(key)
        out.append(it)
    return {"id": sec["id"], "title": sec["title"], "items": out[: sec.get("limit", 60)],
            "errors": errors, "updated": newest}


# ---------------------------------------------------------------- output

def main():
    config = json.loads((BASE / "feeds.json").read_text(encoding="utf-8"))
    city, sections = config.get("default_city", ""), config["sections"]
    for s in sections:
        if not re.fullmatch(r"[a-z0-9-]+", s["id"]):
            sys.exit(f"feeds.json: bad section id {s['id']!r} (use a-z, 0-9 and -)")
    cache = fetch_all([resolve(f, city) for s in sections for f in s["feeds"]], previous_cache())

    failed = {u: c["error"] for u, c in cache.items() if c["error"]}
    print(f"{len(cache) - len(failed)} of {len(cache)} feeds loaded")
    for u, e in sorted(failed.items()):
        print(f"  FAILED {u}: {e}")
    if len(failed) == len(cache):
        sys.exit("Every feed failed, so the published page is left as it was.")

    if OUT.exists():
        shutil.rmtree(OUT)
    shutil.copytree(BASE / "static", OUT)
    data = OUT / "data"
    data.mkdir()

    def write(name, obj):
        (data / name).write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    for s in sections:
        write(f"section-{s['id']}.json", build_section(s, cache, city))
    write("sections.json", {"sections": [{"id": s["id"], "title": s["title"]} for s in sections],
                            "built": int(time.time())})
    write("cache.json", cache)


if __name__ == "__main__":
    main()
