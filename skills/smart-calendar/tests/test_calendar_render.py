"""测试 CalendarRender 的纯逻辑部分（不启动 Playwright）"""

from __future__ import annotations

from datetime import date
from pathlib import Path
from urllib.parse import unquote, urlparse

import playwright.sync_api as playwright_sync_api
import pytest

from smart_calendar.storage.event_store import Event
from smart_calendar.render.calendar_render import CalendarRender
from smart_calendar.utils.config import Config


@pytest.fixture
def render(tmp_path):
    """创建一个 CalendarRender 实例"""
    config_dir = tmp_path / "data"
    config_dir.mkdir()
    config_file = config_dir / "config.yml"
    config_file.write_text("""
categories:
  会议:
    color: "#FF6B35"
    icon: "🤝"
    heatmap_cmap: "Oranges"
  技术:
    color: "#4ECDC4"
    icon: "💻"
    heatmap_cmap: "Blues"
  其他:
    color: "#DFE6E9"
    icon: "📌"
    heatmap_cmap: "Greys"

defaults:
  timezone: "Asia/Shanghai"
  data_dir: "./data"
  output_dir: "./output"
  work_hours: [9, 18]
""")
    config = Config(tmp_path)
    return CalendarRender(config)


def _make_event(dt, title, category="会议", time="10:00-11:00", participants=None):
    return Event(
        id="evt_test_001", date=dt, time=time, title=title,
        category=category, participants=participants or [],
        location="3楼会议室",
    )


class TestBuildEventData:
    """测试 _build_event_data 事件数据转换"""

    def test_basic_conversion(self, render):
        """基本事件转换"""
        events = [
            _make_event(date(2026, 3, 25), "进度会", time="14:00-15:30"),
        ]
        result = render._build_event_data(events)
        assert len(result) == 1

        item = result[0]
        assert item["id"] == "evt_test_001"
        assert item["category"] == "会议"
        assert item["title"] == "进度会"
        assert item["start_iso"] == "2026-03-25T14:00:00"
        assert item["end_iso"] == "2026-03-25T15:30:00"
        assert item["location"] == "3楼会议室"

    def test_no_end_time_defaults_1h(self, render):
        """没有结束时间默认 1 小时"""
        events = [_make_event(date(2026, 3, 25), "会议", time="14:00")]
        result = render._build_event_data(events)
        assert result[0]["start_iso"] == "2026-03-25T14:00:00"
        assert result[0]["end_iso"] == "2026-03-25T15:00:00"

    def test_participants(self, render):
        """参与人传递"""
        events = [_make_event(date(2026, 3, 25), "会议", participants=["张总", "李经理"])]
        result = render._build_event_data(events)
        assert result[0]["participants"] == ["张总", "李经理"]

    def test_multiple_events(self, render):
        """多个事件"""
        events = [
            _make_event(date(2026, 3, 25), "A", time="09:00-10:00"),
            _make_event(date(2026, 3, 25), "B", time="14:00-15:00"),
        ]
        result = render._build_event_data(events)
        assert len(result) == 2

    def test_empty_events(self, render):
        """空事件列表"""
        result = render._build_event_data([])
        assert result == []


class TestRenderHtml:
    """测试 render_html 输出"""

    def test_html_contains_title(self, render):
        """HTML 包含标题"""
        events = [_make_event(date(2026, 3, 25), "test_meeting")]
        html = render.render_html(events, title="Test Calendar")
        assert "Test Calendar" in html
        assert "test_meeting" in html

    def test_html_contains_events_js(self, render):
        """HTML 包含事件 JavaScript 数据"""
        events = [_make_event(date(2026, 3, 25), "进度会", time="14:00-15:30")]
        html = render.render_html(events)
        assert "2026-03-25T14:00:00" in html
        assert "2026-03-25T15:30:00" in html

    def test_html_view_type(self, render):
        """不同视图类型"""
        events = [_make_event(date(2026, 3, 25), "会议")]
        for view in ["week", "month"]:
            html = render.render_html(events, view=view)
            assert f"defaultView: '{view}'" in html
            assert "📅" not in html
            assert "🤝" not in html

    def test_day_html_uses_compact_agenda_layout(self, render):
        """day 视图输出紧凑议程卡片，不再使用时间轴空白布局"""
        events = [
            _make_event(
                date(2026, 3, 25),
                "高铁去香港",
                category="其他",
                time="20:15",
                participants=["张总"],
            )
        ]
        html = render.render_html(
            events,
            view="day",
            focus_date=date(2026, 3, 25),
            title="日程安排",
            date_range="3月25日 周三",
        )
        assert "event-card" in html
        assert "20:15" in html
        assert "3月25日 周三" in html
        assert "高铁去香港" in html
        assert "张总" in html
        assert "defaultView:" not in html
        assert "📅" not in html
        assert "📍" not in html
        assert "👥" not in html
        assert "📝" not in html
        assert "📌" not in html

    def test_render_html_strips_emoji_from_user_visible_text(self, render):
        """渲染 HTML 时应移除 emoji，避免服务器缺字体彩框"""
        events = [
            Event(
                id="evt_test_emoji",
                date=date(2026, 3, 25),
                time="20:15",
                title="🎉 高铁去香港",
                category="其他",
                participants=["👨‍💼 张总"],
                location="📍 虹桥火车站",
                notes="📝 带好证件",
            )
        ]
        html = render.render_html(
            events,
            view="day",
            focus_date=date(2026, 3, 25),
            title="📅 明日日程",
            date_range="📆 3月25日 周三",
        )

        assert "明日日程" in html
        assert "3月25日 周三" in html
        assert "高铁去香港" in html
        assert "张总" in html
        assert "虹桥火车站" in html
        assert "带好证件" in html
        assert "🎉" not in html
        assert "👨‍💼" not in html
        assert "📍" not in html
        assert "📝" not in html
        assert "📅" not in html
        assert "📆" not in html

    def test_html_dynamic_hours(self, render):
        """事件时间影响显示的小时范围"""
        events = [_make_event(date(2026, 3, 25), "早会", time="07:00-08:00")]
        html = render.render_html(events)
        # 07:00 的事件应使 hourStart 变为 7
        assert "hourStart: 7" in html
        assert "uicdn.toast.com" not in html
        assert "toastui-calendar.min.js" in html

    def test_light_category_uses_readable_text_color(self, render):
        """浅色类别会自动转成可读的前景/强调色"""
        tokens = render._build_color_tokens("#DFE6E9")
        assert tokens["color"] != "#dfe6e9"
        assert tokens["text_color"] in {"#0f172a", "#f8fafc"}

    def test_html_empty_events(self, render):
        """空事件仍生成有效 HTML"""
        html = render.render_html([])
        assert "<!doctype html>" in html.lower()
        assert "toastui-calendar" in html
        assert "uicdn.toast.com" not in html


class TestConfigWorkHours:
    """测试 Config.work_hours 属性"""

    def test_work_hours_from_config(self, render):
        """从配置读取工作时间"""
        work_start, work_end = render.config.work_hours
        assert work_start == 9
        assert work_end == 18


class TestRenderPng:
    """测试 render_png 调用浏览器的方式"""

    def test_render_png_loads_local_assets_via_file_url(self, render, monkeypatch, tmp_path):
        """render_png 应先落临时 HTML，再通过 file:// 打开，避免本地资源加载失败"""
        calls: dict[str, object] = {}

        class DummyLocator:
            def screenshot(self, path: str):
                Path(path).write_bytes(b"png")

        class DummyPage:
            def goto(self, url: str, wait_until: str = "load"):
                calls["goto"] = (url, wait_until)

            def wait_for_selector(self, *_args, **_kwargs):
                return None

            def wait_for_function(self, *_args, **_kwargs):
                return None

            def wait_for_timeout(self, *_args, **_kwargs):
                return None

            def locator(self, selector: str):
                calls["locator"] = selector
                return DummyLocator()

        class DummyBrowser:
            def new_page(self, **kwargs):
                calls["new_page"] = kwargs
                return DummyPage()

            def close(self):
                calls["closed"] = True

        class DummyChromium:
            def launch(self):
                calls["launch"] = True
                return DummyBrowser()

        class DummyPlaywright:
            chromium = DummyChromium()

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        monkeypatch.setattr(
            playwright_sync_api,
            "sync_playwright",
            lambda: DummyPlaywright(),
        )

        output_path = tmp_path / "calendar_week.png"
        render.render_png(
            [_make_event(date(2026, 3, 25), "进度会")],
            output_path=output_path,
            view="week",
            focus_date=date(2026, 3, 25),
            title="日历概览",
            date_range="3月24日 周二 ~ 3月30日 周一",
        )

        goto_url = calls["goto"][0]  # type: ignore[index]
        temp_html_path = Path(unquote(urlparse(goto_url).path))

        assert str(goto_url).startswith("file://")
        assert calls["goto"][1] == "domcontentloaded"  # type: ignore[index]
        assert calls["locator"] == "#capture-root"
        assert output_path.exists()
        assert not temp_html_path.exists()
