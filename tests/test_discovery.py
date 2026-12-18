import json
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

from scripts import discover as worker

NOW = datetime(2026, 12, 17, 12, tzinfo=timezone.utc)
FEED = "https://example.org/feed"
URL = "https://example.org/pendulums"
TEXT = ("An experiment in clockmaking took place in a small museum. " * 15)
RSS = f"""<rss xmlns:dc="urn:example"><channel><item>
<title>How a pendulum keeps time</title><link>{URL}?utm_medium=rss#fragment</link>
<pubDate>Wed, 16 Dec 2026 10:00:00 GMT</pubDate><dc:creator>Ada Example</dc:creator>
<description><![CDATA[<p>{TEXT}</p>]]></description></item></channel></rss>"""
ATOM = f"""<feed xmlns="http://www.w3.org/2005/Atom"><entry>
<title>The rhythm of time</title><link rel="self" href="{FEED}"/><link href="{URL}" />
<author><name>Ada Example</name></author><published>2026-12-15T10:00:00Z</published>
<summary>{TEXT}</summary></entry></feed>"""
APPROVE = dict(standalone=True, grounded=True, safe=True, original=True, quality=5)
DRAFT = dict(title="The patience of a clockmaker", collection="Science",
             tags=["curiosity"], idea="Slow observation reveals small changes",
             opening="A museum clock had developed a curious habit of losing a little time each afternoon. Rather than take the mechanism apart straight away,",
             background="the keeper decided to watch it throughout the day and record the exact moment its hands started to slip behind those of the other clocks in the room.",
             context="The notes revealed a pattern. The delay began as sunlight reached the case and ended when the",
             evidence="room fell into shadow again. Moving the case away from the window stopped the daily drift. The test gave the",
             outcome="keeper a practical fix, although the observations alone could not tell her which part of the clock was sensitive to the change.",
             reflection="On a familiar walk, choose one detail and give it a little longer than usual. Try coming back at",
             example="a different hour. The same stretch of pavement might feel quite different once you notice where the light falls.",
             question="What has become invisible through familiarity?")


def parse(xml):
    return worker.parse_feed("Science News", FEED, xml.encode(), NOW)


class Discovery(unittest.TestCase):
    def test_rss_and_atom_keep_source_not_tracking(self):
        for xml in [RSS, ATOM]:
            row, = parse(xml)
            self.assertEqual(row["source_url"], URL)
            self.assertEqual(row["author"], "Ada Example")
            self.assertEqual(row["excerpt"], TEXT.strip())

    def test_rejects_offsite_stale_future_ads_and_entities(self):
        for a, b in [(URL, "https://example.org@evil.test/news"), (URL, "http://example.org/news"),
                     ("2026", "2021"), ("2026", "2027"), ("How", "Sponsored")]:
            self.assertEqual(parse(RSS.replace(a, b)), [])
        with self.assertRaises(ValueError):
            parse("<!DOCTYPE rss>" + RSS)

    def test_editor_cannot_change_source_or_insert_links(self):
        with patch.object(worker, "model", side_effect=[
            dict(DRAFT, source_url="https://other.test"),
            APPROVE,
        ]):
            row, = worker.compose(parse(RSS), [], 5)
        self.assertEqual(row["source_url"], URL)
        self.assertIn("## Something to reflect on", row["content"])
        self.assertNotIn("excerpt", row)
        for change in [dict(title="[Click](https://spam.test)"), dict(opening=TEXT), dict(tags=[])]:
            with patch.object(worker, "model", return_value=dict(DRAFT, **change)):
                self.assertEqual(worker.compose(parse(RSS), [], 5), [])

    def test_context_and_length_required(self):
        self.assertEqual(parse(RSS.replace(TEXT, TEXT[:300])), [])
        for change in [dict(context=""), dict(context=DRAFT["opening"], evidence=DRAFT["background"], outcome=DRAFT["background"]),
                       dict(opening="Short text. " * 5, context="Extra details. " * 3),
                       dict(context="Extra details. " * 31, reflection="Much longer. " * 35)]:
            with patch.object(worker, "model", return_value=dict(DRAFT, **change)) as model:
                self.assertEqual(worker.compose(parse(RSS), [], 5), [])
                model.assert_called_once()
        with patch.object(worker, "model", side_effect=[DRAFT, dict(APPROVE, standalone=False)]):
            self.assertEqual(worker.compose(parse(RSS), [], 5), [])

    def test_long_feed_preserves_outcome_for_writer_and_reviewer(self):
        article = TEXT * 12 + "The clock recovered."
        rows = parse(RSS.replace(TEXT, article))
        with patch.object(worker, "model", side_effect=[DRAFT, APPROVE]) as model:
            result, = worker.compose(rows, [], 1)
        writer, reviewer = model.call_args_list
        source = writer.args[1]
        self.assertEqual(source, reviewer.args[1]["source"])
        self.assertIn("The clock recovered.", source["text"])
        self.assertLessEqual(len(source["text"]), 7005)
        self.assertEqual(result["content"].split("\n\n")[1],
                         " ".join(DRAFT[k] for k in ("context", "evidence", "outcome")))

    def test_repetition_and_review_veto(self):
        with patch.object(worker, "model", return_value=DRAFT):
            self.assertEqual(worker.compose(parse(RSS), [DRAFT["idea"]], 5), [])
        with patch.object(worker, "model", side_effect=[DRAFT, dict(APPROVE, original=False)]):
            self.assertEqual(worker.compose(parse(RSS), [], 5), [])

    def test_one_dead_feed_does_not_stop_publication(self):
        with (patch.object(worker, "FEEDS", [("Unavailable", FEED), ("Science News", FEED)]),
              patch.object(worker, "datetime", wraps=datetime) as clock,
              patch.object(worker, "model", side_effect=[DRAFT,
                APPROVE]),
              patch.object(worker, "request", side_effect=[OSError(), RSS.encode()]),
              patch.object(worker, "rpc", side_effect=[dict(pending=0, seen=[], history=[]), 1]) as rpc):
            clock.now.return_value = NOW
            worker.run(False)
            call = rpc.call_args.args
            self.assertEqual(call[0], "queue_thoughts")
            self.assertEqual(call[1]["items"][0]["source_url"], URL)
            self.assertNotIn("excerpt", json.dumps(call[1]))

    def test_dry_run_has_no_database_access(self):
        with (patch.object(worker, "FEEDS", [("Science News", FEED)]),
              patch.object(worker, "datetime", wraps=datetime) as clock,
              patch.object(worker, "request", return_value=RSS.encode()),
              patch.object(worker, "model", return_value={}),
              patch.object(worker, "rpc") as rpc):
            clock.now.return_value = NOW
            with self.assertRaisesRegex(RuntimeError, "No drafts"):
                worker.run(True)
            rpc.assert_not_called()
