import unittest

from scripts.crawl_radar import curl_failure_message, dedupe_cross_sources, fm_project_lines, parse_fm_record


SOURCE = {
    "name": "天津交通广播实时路况",
    "publicUrl": "https://fm1068.vbegin.cn/wechat/traffic",
}


class Fm1068ParserTest(unittest.TestCase):
    def test_curl_timeout_has_readable_message(self):
        result = type("CurlResult", (), {"returncode": 28, "stderr": b""})()
        self.assertEqual(curl_failure_message(result), "请求超时（curl 28）")

    def test_splits_repeated_highway_notice_into_projects(self):
        content = """
        途经本市高速正常开启；<br />
        【施工信息】<br />
        因收费站区养护施工，<br />
        津沧高速前毕庄收费站出入口双向封闭，预计2026-12-31结束。<br />
        因高速路段改扩建施工，<br />
        京沪高速驶往北京方向56公里到42公里处主线封闭。<br />
        """
        projects = fm_project_lines(content)
        self.assertEqual(len(projects), 2)
        self.assertIn("津沧高速前毕庄收费站", projects[0])
        self.assertIn("京沪高速", projects[1])

    def test_ignores_normal_congestion_and_broken_vehicle(self):
        self.assertEqual(fm_project_lines("南京路车多；<br />快速路坏车占路。"), [])

    def test_uses_report_date_and_extracts_directional_route(self):
        rows = parse_fm_record(SOURCE, {
            "submit": "2026-07-21T14:01:37.8",
            "content": "黄河道从西马路向广开二马路方向施工占路。",
        })
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["startDate"], "2026-07-21")
        self.assertEqual(rows[0]["route"], "黄河道（西马路至广开二马路）")
        self.assertEqual(rows[0]["constructionType"], "市政施工")

    def test_does_not_treat_expected_end_as_start_date(self):
        rows = parse_fm_record(SOURCE, {
            "submit": "2026-07-23T17:01:59.177",
            "content": (
                "【施工信息】<br />因收费站区养护施工，<br />"
                "津沧高速前毕庄收费站双向封闭，预计2026-12-31结束。"
            ),
        })
        self.assertEqual(rows[0]["startDate"], "2026-07-23")
        self.assertEqual(rows[0]["route"], "津沧高速、前毕庄收费站")

    def test_cross_source_dedupe_keeps_first_authoritative_record(self):
        government = {
            "source": "天津市公安局交管通知公告",
            "startDate": "2026-07-23",
            "route": "津沧高速、前毕庄收费站",
            "constructionType": "道路养护",
            "constructionInfo": "津沧高速前毕庄收费站因养护施工双向封闭",
        }
        radio = {
            "source": "天津交通广播实时路况",
            "startDate": "2026-07-23",
            "route": "津沧高速、前毕庄收费站",
            "constructionType": "道路养护",
            "constructionInfo": "因收费站区养护施工，津沧高速前毕庄收费站出入口双向封闭",
        }
        rows, removed = dedupe_cross_sources([government, radio])
        self.assertEqual(rows, [government])
        self.assertEqual(removed, 1)

    def test_cross_source_dedupe_preserves_different_actions(self):
        base = {
            "startDate": "2026-07-23",
            "route": "京沪高速、泗村店互通立交",
            "constructionType": "市政施工",
        }
        rows, removed = dedupe_cross_sources([
            {**base, "source": "天津市公安局交管通知公告", "constructionInfo": "京沪高速主线施工封闭"},
            {**base, "source": "天津交通广播实时路况", "constructionInfo": "泗村店互通立交施工断交"},
        ])
        self.assertEqual(len(rows), 2)
        self.assertEqual(removed, 0)


if __name__ == "__main__":
    unittest.main()
