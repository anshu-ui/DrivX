#!/usr/bin/env python3
"""Check the public sitemap, crawler rules, metadata and Hosting protections."""

import json
import re
import unittest
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlparse
from urllib.robotparser import RobotFileParser
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "public-site"


class PageMetadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.canonical = None
        self.meta = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "link" and attrs.get("rel") == "canonical":
            self.canonical = attrs.get("href")
        if tag == "meta" and "name" in attrs:
            self.meta[attrs["name"]] = attrs.get("content")


class WebsiteSeoTests(unittest.TestCase):
    def test_sitemap_and_canonicals(self):
        root = ElementTree.parse(SITE / "sitemap.xml").getroot()
        ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
        urls = [node.text for node in root.findall("s:url/s:loc", ns)]
        self.assertGreater(len(urls), 1)
        self.assertEqual(len(urls), len(set(urls)))
        for url in urls:
            parsed = urlparse(url)
            self.assertEqual((parsed.scheme, parsed.netloc), ("https", "drivx.in"))
            self.assertFalse(parsed.query or parsed.fragment)
            filename = parsed.path.lstrip("/") or "index.html"
            page = PageMetadata()
            page.feed((SITE / filename).read_text())
            self.assertEqual(page.canonical, url, filename)
            self.assertNotIn("noindex", page.meta.get("robots", ""), filename)

    def test_crawlers_can_read_public_pages_only(self):
        text = (SITE / "robots.txt").read_text()
        self.assertIn("Sitemap: https://drivx.in/sitemap.xml", text)
        parser = RobotFileParser()
        parser.parse(text.splitlines())
        for bot in ["Googlebot", "Bingbot", "OAI-SearchBot", "GPTBot",
                    "Claude-SearchBot", "PerplexityBot", "Applebot", "UnknownBot"]:
            for path in ["/", "/download-apps.html", "/driver-privacy-policy.html"]:
                self.assertTrue(parser.can_fetch(bot, "https://drivx.in" + path), (bot, path))
            for path in ["/admin", "/customer/trips", "/driver/trips", "/api/example"]:
                self.assertFalse(parser.can_fetch(bot, "https://drivx.in" + path), (bot, path))

    def test_structured_data(self):
        html = (SITE / "index.html").read_text()
        match = re.search(r'<script type="application/ld\+json">\s*(.*?)\s*</script>', html, re.S)
        self.assertIsNotNone(match)
        data = json.loads(match.group(1))
        self.assertEqual(data["@context"], "https://schema.org")
        self.assertTrue({"Organization", "WebSite", "Service"}.issubset(
            {item["@type"] for item in data["@graph"]}))

    def test_service_guides_are_linked_and_distinct(self):
        homepage = (SITE / "index.html").read_text()
        descriptions = set()
        guides = list((SITE / "services").glob("*.html"))
        self.assertEqual(len(guides), 4)
        for guide in guides:
            page = PageMetadata()
            page.feed(guide.read_text())
            self.assertIn("/services/" + guide.name, homepage)
            description = page.meta.get("description", "")
            self.assertGreater(len(description), 50)
            self.assertNotIn(description, descriptions)
            descriptions.add(description)

    def test_hosting_headers(self):
        config = json.loads((ROOT / "firebase.json").read_text())["hosting"][0]
        headers = config["headers"]
        global_headers = {h["key"].lower(): h["value"] for rule in headers
                          if rule["source"] == "**" for h in rule["headers"]}
        self.assertEqual(global_headers["x-content-type-options"], "nosniff")
        self.assertIn("frame-ancestors", global_headers["content-security-policy"])
        self.assertIn("max-age", global_headers["strict-transport-security"])
        noindex = {rule["source"] for rule in headers for h in rule["headers"]
                   if h["key"] == "X-Robots-Tag" and "noindex" in h["value"]}
        self.assertTrue({"/admin", "/admin/**", "/customer", "/customer/**",
                         "/driver", "/driver/**", "/api/**"}.issubset(noindex))


if __name__ == "__main__":
    unittest.main(verbosity=2)
