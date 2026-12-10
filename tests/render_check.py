"""로컬 정적 서 버 + Headless Chromium 렌더링 점검.

- mock 모드: 릴레이 API와 Google 로그인 스크립트를 가짜로 응답해 화면 흐름 전체를 확인합니다.
- live 모드: 실제 Google 스크립트와 실제 릴레이 서버로 로그인 화면/세션 만료 처리를 확인합니다.

실행:
    python3 tests/render_check.py mock
    python3 tests/render_check.py live
"""

from __future__ import annotations

import functools
import http.server
import json
import os
import socket
import socketserver
import subprocess
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DOWNLOADS = ROOT.parent.parent / "downloads"
RELAY = "https://ai-office-relay-68ap.onrender.com"
PORT = 5500


# --------------------------------------------------------------------------- server
def free_port(preferred: int) -> int:
    for port in (preferred, preferred + 1, preferred + 2, 0):
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
            return probe.getsockname()[1]
    raise RuntimeError("no free port")


def start_server(port: int) -> socketserver.TCPServer:
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):  # noqa: D401 - 조용히
            pass

    class Server(socketserver.ThreadingTCPServer):
        allow_reuse_address = True
        daemon_threads = True

    quiet = functools.partial(Quiet, directory=str(ROOT))
    httpd = Server(("127.0.0.1", port), quiet)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd


# --------------------------------------------------------------------------- fixtures
def iso(day: str, hh: int, mm: int, ss: int = 0) -> str:
    return f"{day}T{hh:02d}:{mm:02d}:{ss:02d}.000000Z"


FEED = [
    # 비서실에서 보낸 1회 질문 — 메타 뮤즈 답변
    {
        "id": "f1",
        "message": "오늘 마감인 공모전 세 건 확인해줘",
        "source": "web",
        "status": "done",
        "reply": "세 건 모두 확인했어요. 마감이 가장 가까운 건 오늘 18시예요.",
        "created_at": iso("2026-12-09", 14, 12),
        "replied_at": iso("2026-12-09", 14, 13),
        "acked": True,
        "acked_at": iso("2026-12-09", 14, 14),
    },
    # 채팅방 1회 질문 — 메타 뮤즈 답변 (연보라)
    {
        "id": "f2",
        "message": "오늘 할 일 목록 정리해서 보여줘",
        "source": "agent-room",
        "status": "done",
        "reply": "할 일 네 개를 정리했어요. 먼저 마감이 가까운 것부터 볼까요?",
        "created_at": iso("2026-12-10", 0, 5),
        "replied_at": iso("2026-12-10", 0, 6),
        "acked": False,
        "acked_at": None,
    },
    # 피클AI에게 보낸 1회 질문 — 피클 답변 (민트)
    {
        "id": "f3",
        "message": "피클 쪽 잔액도 같이 봐줘",
        "source": "pickle",
        "status": "done",
        "reply": "피클 쪽은 아직 직접 연결 전이라 릴레이 큐에만 쌓여 있어요.",
        "created_at": iso("2026-12-10", 0, 20),
        "replied_at": iso("2026-12-10", 0, 21),
        "acked": True,
        "acked_at": iso("2026-12-10", 0, 22),
    },
    # 아직 답변을 기다리는 1회 질문
    {
        "id": "f4",
        "message": "내일 아침 브리핑 준비해줘",
        "source": "web",
        "status": "pending",
        "reply": None,
        "created_at": iso("2026-12-10", 1, 2),
        "replied_at": None,
        "acked": False,
        "acked_at": None,
    },
    # 자동 회의 1/4 — 내가 보낸 주제 (서버가 머리말을 붙여도 원문만 보여야 함)
    {
        "id": "m1-1",
        "message": "[자동 회의 1/4] 주제: 부산 청년 지원금 전략 같이 회의하자",
        "source": "agent-room",
        "status": "done",
        "reply": "먼저 신청 자격과 마감일을 정리했어요. 피클은 어떤 순서가 좋을까요?",
        "created_at": iso("2026-12-10", 1, 10),
        "replied_at": iso("2026-12-10", 1, 11),
        "acked": True,
        "acked_at": iso("2026-12-10", 1, 12),
        "meeting_id": "meeting-demo",
        "topic": "부산 청년 지원금 전략 같이 회의하자",
        "turn_index": 1,
        "max_turns": 4,
        "turns_left": 3,
    },
    # 자동 회의 2/4 — 피클에게 넘긴 중계문 + 피클 답변
    {
        "id": "m1-2",
        "message": "[자동 회의 2/4] 주제: 부산 청년 지원금 전략 같이 회의하자\n\n상대방 직전 의견:\n먼저 신청 자격과 마감일을 정리했어요.\n\n위 의견에 이어서 답하거나 보완해 주세요.",
        "source": "pickle",
        "status": "done",
        "reply": "자격은 만 19~34세, 부산 6개월 이상 거주가 핵심이에요. 신청은 12월 20일까지예요.",
        "created_at": iso("2026-12-10", 1, 20),
        "replied_at": iso("2026-12-10", 1, 25),
        "acked": True,
        "acked_at": iso("2026-12-10", 1, 26),
        "meeting_id": "meeting-demo",
        "topic": "부산 청년 지원금 전략 같이 회의하자",
        "turn_index": 2,
        "max_turns": 4,
        "turns_left": 2,
    },
    # 자동 회의 3/4 — 뮤즈에게 넘긴 중계문 + 뮤즈 답변
    {
        "id": "m1-3",
        "message": "[자동 회의 3/4] 주제: 부산 청년 지원금 전략 같이 회의하자\n\n상대방 직전 의견:\n자격은 만 19~34세, 부산 6개월 이상 거주가 핵심이에요.\n\n위 의견에 이어서 답하거나 보완해 주세요.",
        "source": "agent-room",
        "status": "done",
        "reply": "좋아요. 그럼 서류 준비 순서를 정리해 볼게요.",
        "created_at": iso("2026-12-10", 1, 30),
        "replied_at": iso("2026-12-10", 1, 31),
        "acked": True,
        "acked_at": iso("2026-12-10", 1, 32),
        "meeting_id": "meeting-demo",
        "topic": "부산 청년 지원금 전략 같이 회의하자",
        "turn_index": 3,
        "max_turns": 4,
        "turns_left": 1,
    },
    # 자동 회의 4/4 — 피클에게 넘긴 중계문 (아직 대기)
    {
        "id": "m1-4",
        "message": "[자동 회의 4/4] 주제: 부산 청년 지원금 전략 같이 회의하자\n\n상대방 직전 의견:\n좋아요. 그럼 서류 준비 순서를 정리해 볼게요.\n\n위 의견에 이어서 답하거나 보완해 주세요.",
        "source": "pickle",
        "status": "pending",
        "reply": None,
        "created_at": iso("2026-12-10", 1, 40),
        "replied_at": None,
        "acked": False,
        "acked_at": None,
        "meeting_id": "meeting-demo",
        "topic": "부산 청년 지원금 전략 같이 회의하자",
        "turn_index": 4,
        "max_turns": 4,
        "turns_left": 0,
    },
    # 피클AI가 스스로 보낸 업무 지시 (sender=pickle) — 노란 '나'가 아니라 민트 말풍선
    {
        "id": "p1",
        "message": "뮤즈야, 오늘 18시 마감 공모전 3건 접수 상태만 다시 확인해 줄래?",
        "source": "agent-room",
        "sender": "pickle",
        "status": "done",
        "reply": "3건 모두 접수 완료예요. 18시 마감 두 건은 서류만 남았어요.",
        "created_at": iso("2026-12-10", 0, 40),
        "replied_at": iso("2026-12-10", 0, 41),
        "acked": True,
        "acked_at": iso("2026-12-10", 0, 42),
    },
    # 메타 뮤즈가 스스로 보낸 메시지 (sender=muse) — 연보라 말풍선
    {
        "id": "p2",
        "message": "피클아, 어제 보낸 썸네일 시안 검수 결과 알려줘.",
        "source": "pickle",
        "sender": "muse",
        "status": "pending",
        "reply": None,
        "created_at": iso("2026-12-10", 0, 50),
        "replied_at": None,
        "acked": False,
        "acked_at": None,
    },
]

NEW_REPLY = {
    "id": "r1",
    "message": "뮤즈야, 오늘 마감 공모전 3건만 다시 확인해 줄래?",
    "source": "agent-room",
    "sender": "pickle",
    "status": "done",
    "reply": "테스트 답변이 도착했어요.",
    "created_at": iso("2026-12-10", 3, 0),
    "replied_at": iso("2026-12-10", 3, 1),
    "acked": False,
    "acked_at": None,
}

CORS = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "content-type": "application/json",
}

GSI_STUB = """
window.google = { accounts: { id: {
  initialize: function (cfg) { window.__gsiConfig = cfg; },
  renderButton: function (target, options) {
    var button = document.createElement('button');
    button.type = 'button';
    button.id = 'stub-google-signin';
    button.textContent = 'Google로 로그인';
    button.style.cssText = 'height:44px;padding:0 20px;border-radius:999px;border:1px solid #dadce0;background:#fff;font-weight:600;font-size:14px';
    button.addEventListener('click', function () {
      if (window.__gsiConfig && window.__gsiConfig.callback) {
        window.__gsiConfig.callback({ credential: 'stub-credential' });
      }
    });
    target.appendChild(button);
  },
  disableAutoSelect: function () {}
} } };
"""


class Recorder:
    def __init__(self) -> None:
        self.entries: list[dict] = []

    def add(self, method: str, url: str, body: str | None) -> None:
        self.entries.append({"method": method, "url": url, "body": body})

    def count(self, path: str, method: str | None = None) -> int:
        return len(
            [
                item
                for item in self.entries
                if path in item["url"] and (method is None or item["method"] == method)
            ]
        )

    def bodies(self, path: str, method: str | None = None) -> list[str]:
        return [
            item["body"] or ""
            for item in self.entries
            if path in item["url"] and (method is None or item["method"] == method)
        ]


def parse_bodies(recorder: Recorder, path: str) -> list[dict]:
    parsed: list[dict] = []
    for body in recorder.bodies(path, "POST"):
        try:
            value = json.loads(body or "{}")
        except ValueError:
            continue
        if isinstance(value, dict):
            parsed.append(value)
    return parsed


def attach_mocks(page, recorder: Recorder) -> None:
    reply_calls = {"n": 0}

    def handle(route):
        request = route.request
        url = request.url
        method = request.method

        if method == "OPTIONS":
            route.fulfill(status=204, headers=CORS, body="")
            return

        if "accounts.google.com/gsi/client" in url:
            route.fulfill(status=200, headers={"content-type": "application/javascript", "access-control-allow-origin": "*"}, body=GSI_STUB)
            return

        if not url.startswith(RELAY):
            route.continue_()
            return

        recorder.add(method, url, request.post_data)
        path = url.split(RELAY, 1)[1].split("?", 1)[0]

        if path == "/api/auth/google":
            route.fulfill(
                status=200,
                headers=CORS,
                body=json.dumps(
                    {
                        "ok": True,
                        "token": "stub-session-token",
                        "expires_at": "2026-12-11T03:00:00.000000Z",
                        "user": {"name": "테스트 비서", "picture": ""},
                    }
                ),
            )
            return
        if path == "/api/auth/me":
            route.fulfill(
                status=200,
                headers=CORS,
                body=json.dumps(
                    {"ok": True, "authenticated": True, "user": {"name": "테스트 비서", "picture": ""}}
                ),
            )
            return
        if path == "/api/muse-chat/send":
            try:
                sent = json.loads(request.post_data or "{}")
            except ValueError:
                sent = {}
            turns = int(sent.get("meeting_turns") or 1)
            body = {
                "ok": True,
                "id": "sent-%d" % (len(recorder.entries) + 1),
                "status": "pending",
                "created_at": iso("2026-12-10", 3, 30),
                "meeting_id": "meeting-sent" if turns > 1 else None,
                "turn_index": 1 if turns > 1 else None,
                "max_turns": turns if turns > 1 else None,
                "turns_left": (turns - 1) if turns > 1 else None,
            }
            route.fulfill(status=200, headers=CORS, body=json.dumps(body))
            return
        if path == "/api/muse-chat/replies":
            reply_calls["n"] += 1
            items = [NEW_REPLY] if reply_calls["n"] == 1 else []
            route.fulfill(status=200, headers=CORS, body=json.dumps({"ok": True, "count": len(items), "items": items}))
            return
        if path == "/api/muse-chat/ack":
            route.fulfill(status=200, headers=CORS, body=json.dumps({"ok": True, "applied": True}))
            return
        if path == "/api/agent-chat/feed":
            route.fulfill(status=200, headers=CORS, body=json.dumps({"ok": True, "count": len(FEED), "items": FEED}))
            return

        route.fulfill(status=404, headers=CORS, body=json.dumps({"detail": "not mocked"}))

    page.route("**/*", handle)


# --------------------------------------------------------------------------- helpers
def collect_errors(page, sink: list[str]) -> None:
    def on_console(message):
        if message.type == "error":
            sink.append("console: " + message.text)

    def on_page_error(error):
        sink.append("pageerror: " + str(error))

    page.on("console", on_console)
    page.on("pageerror", on_page_error)


def shot(page, name: str) -> Path:
    DOWNLOADS.mkdir(parents=True, exist_ok=True)
    path = DOWNLOADS / name
    page.screenshot(path=str(path), full_page=False)
    return path


def quiet(page, settle_ms: int = 450) -> None:
    """토스트와 CSS 전환을 걷어낸 뒤 찍기 위해 잠깐 기다립니다."""
    page.evaluate(
        "() => { const t = document.querySelector('#toast'); if (t) t.className = 'toast'; }"
    )
    page.wait_for_timeout(settle_ms)


def box(page, selector: str) -> dict:
    return page.eval_on_selector(
        selector,
        """(el) => {
            const rect = el.getBoundingClientRect();
            const parent = el.parentElement.getBoundingClientRect();
            return { width: rect.width, left: rect.left, right: rect.right,
                     pleft: parent.left, pright: parent.right,
                     vw: window.innerWidth, docWidth: document.documentElement.scrollWidth };
        }""",
    )


def launch(pw):
    """Headless Chromium. 이 샌드박스처럼 시스템 라이브러리가 빠진 곳은 AIO_CHROMIUM_PATH / AIO_LD_LIBRARY_PATH로 보완합니다."""
    env = dict(os.environ)
    libs = os.environ.get(
        "AIO_LD_LIBRARY_PATH",
        "/workspace/work/tools/sysroot/usr/lib/x86_64-linux-gnu:/workspace/work/tools/sysroot/lib/x86_64-linux-gnu",
    )
    if libs and Path(libs.split(":")[0]).is_dir():
        env["LD_LIBRARY_PATH"] = libs + (":" + env["LD_LIBRARY_PATH"] if env.get("LD_LIBRARY_PATH") else "")
    chrome = os.environ.get("AIO_CHROMIUM_PATH", "/workspace/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome")
    if chrome and Path(chrome).exists():
        return pw.chromium.launch(executable_path=chrome, headless=True, env=env)
    return pw.chromium.launch(headless=True)


# --------------------------------------------------------------------------- mock mode
def run_mock(pw) -> int:
    failures: list[str] = []
    results: list[str] = []

    def check(condition, message):
        if condition:
            results.append("PASS " + message)
        else:
            failures.append("FAIL " + message)

    browser = launch(pw)
    context = browser.new_context(viewport={"width": 1280, "height": 800}, timezone_id="Asia/Seoul", locale="ko-KR")
    page = context.new_page()
    errors: list[str] = []
    collect_errors(page, errors)
    recorder = Recorder()
    attach_mocks(page, recorder)

    page.goto(f"http://127.0.0.1:{PORT}/index.html", wait_until="networkidle")
    page.wait_for_selector("#stub-google-signin", timeout=10000)
    check(page.is_visible("#loginGate"), "로그아웃 상태에서 로그인 화면이 보임")
    shot(page, "ai-office-web-login.png")

    page.click("#stub-google-signin")
    page.wait_for_selector("#app:not([hidden])", timeout=15000)
    page.wait_for_selector(".msg", timeout=15000)
    check(recorder.count("/api/auth/google", "POST") == 1, "Google credential을 /api/auth/google로 전송")
    check(page.is_visible("#panel-office"), "로그인 후 비서실 지시 탭이 열림")

    stored = page.evaluate("() => sessionStorage.getItem('aio.session')")
    check(bool(stored) and "stub-session-token" in (stored or ""), "세션 토큰이 sessionStorage에만 저장됨")

    page.wait_for_function("() => document.querySelectorAll('#officeFeed .msg').length >= 2", timeout=15000)
    check(recorder.count("/api/muse-chat/replies") >= 1, "로그인 직후 /api/muse-chat/replies 호출")
    history = page.evaluate("() => sessionStorage.getItem('aio.office.history')")
    check(bool(history), "대화 기록을 sessionStorage에 저장")

    # ack가 화면 표시 뒤에 호출되는지
    page.wait_for_function("() => true", timeout=500)
    time.sleep(0.6)
    ack_bodies = recorder.bodies("/api/muse-chat/ack", "POST")
    check(any("r1" in body for body in ack_bodies), "답변을 화면에 띄운 뒤 /api/muse-chat/ack 호출")
    check(page.locator("#officeFeed .msg").count() >= 2, "답변 말풍선이 대화 피드에 표시됨")
    check(
        "확인됨" in page.inner_text("#officeFeed"),
        "ack 뒤 상태가 '확인됨'으로 바뀜",
    )

    # ---- 발신자 구분: 피클AI가 보낸 지시는 비서실 탭에서도 민트 말풍선
    office_agent = page.evaluate(
        """() => {
            const row = document.querySelector("#officeFeed .msg[data-sender='pickle']");
            if (!row) return null;
            const bubble = row.querySelector('.bubble');
            const name = row.querySelector('.msg-name');
            return {
                text: bubble.textContent,
                bg: getComputedStyle(bubble).backgroundColor,
                name: name ? name.textContent : '',
                isMe: !!row.querySelector('.bubble--me'),
                avatar: (row.querySelector('.msg-avatar') || {}).textContent || ''
            };
        }"""
    )
    check(office_agent is not None, "비서실 탭에 피클AI 발신(sender=pickle) 메시지가 있음")
    check(
        bool(office_agent) and office_agent["bg"] == "rgb(233, 248, 238)",
        f"비서실 탭 피클AI 발신 메시지도 민트 말풍선 (측정 {office_agent and office_agent['bg']})",
    )
    check(
        bool(office_agent) and not office_agent["isMe"],
        "피클AI 발신 메시지가 '나'의 노란 말풍선으로 그려지지 않음",
    )
    check(
        bool(office_agent) and office_agent["name"] == "피클AI" and office_agent["avatar"] == "🥒",
        f"비서실 탭 발신자 이름·아바타가 피클AI (이름 {office_agent and office_agent['name']})",
    )
    check(
        bool(office_agent) and "에게" not in office_agent["name"],
        "피클AI가 쓴 메시지에는 '에게'(지시 대상) 표시가 붙지 않음",
    )
    shot(page, "ai-office-web-preview.png")

    # 지시 대상 전환
    check(page.get_attribute(".target--muse", "aria-checked") == "true", "기본 지시 대상은 메타 뮤즈")
    page.click(".target--pickle")
    check(page.get_attribute(".target--pickle", "aria-checked") == "true", "피클AI 선택 시 aria-checked 전환")
    check(page.get_attribute(".target--muse", "aria-checked") == "false", "메타 뮤즈는 선택 해제됨")
    check("5분마다" in page.inner_text("#targetNote"), "피클AI 선택 시 5분 자동 확인 안내 표시")

    # 피클AI 앞으로 보내기 (source=pickle)
    page.fill("#messageInput", "피클 잔액 확인해줘")
    page.keyboard.press("Enter")
    page.wait_for_timeout(700)
    pickle_bodies = recorder.bodies("/api/muse-chat/send", "POST")
    check(any('"pickle"' in body for body in pickle_bodies), "피클AI 전송은 source=pickle로 구분")

    page.click(".target--muse")

    # 비서실 전송
    page.fill("#messageInput", "내일 오전 일정 정리해줘")
    page.keyboard.press("Enter")
    page.wait_for_function("() => document.querySelectorAll('#officeFeed .msg').length >= 3", timeout=10000)
    web_bodies = recorder.bodies("/api/muse-chat/send", "POST")
    check(any('"source": "web"' in body or '"source":"web"' in body for body in web_bodies), "메타 뮤즈 전송은 source=web")

    # 탭 전환 + 채팅방
    check(page.is_hidden("#meetingTray"), "비서실 탭에서는 자동 회의 토글이 숨겨짐")
    page.click("#tab-room")
    page.wait_for_selector("#panel-room:not([hidden])", timeout=5000)
    page.wait_for_function("() => document.querySelectorAll('#roomFeed .msg').length >= 5", timeout=15000)
    check(recorder.count("/api/agent-chat/feed") >= 1, "채팅방 탭에서 /api/agent-chat/feed 호출")

    room_box = box(page, "#roomFeed")
    check(abs(room_box["width"] - 560) < 1.5, f"채팅 영역 최대 너비 560px (측정 {room_box['width']:.1f}px)")
    left_gap = room_box["left"] - room_box["pleft"]
    right_gap = room_box["pright"] - room_box["right"]
    check(abs(left_gap - right_gap) < 2, f"채팅 영역 중앙 배치 (좌 {left_gap:.1f}px / 우 {right_gap:.1f}px)")

    # ---- 3인 프로필 구분 (나 · 피클AI · 메타 뮤즈)
    people = page.inner_text("#roomPeople")
    check(
        all(name in people for name in ("나", "피클AI", "메타 뮤즈")),
        f"채팅방 헤더에 참여자 3인 표시 ({people.replace(chr(10), ' / ')})",
    )

    mine_bg = page.eval_on_selector(
        "#roomFeed .bubble--me", "el => getComputedStyle(el).backgroundColor"
    )
    check(mine_bg == "rgb(254, 229, 0)", f"내 말풍선 색 #FEE500 (측정 {mine_bg})")
    pickle_bg = page.eval_on_selector(
        "#roomFeed .bubble--pickle", "el => getComputedStyle(el).backgroundColor"
    )
    check(pickle_bg == "rgb(233, 248, 238)", f"피클AI 말풍선은 연한 민트 (측정 {pickle_bg})")
    muse_bg = page.eval_on_selector(
        "#roomFeed .bubble--muse", "el => getComputedStyle(el).backgroundColor"
    )
    check(muse_bg == "rgb(246, 243, 255)", f"메타 뮤즈 말풍선은 연한 연보라 (측정 {muse_bg})")
    them_total = page.locator("#roomFeed .bubble--them").count()
    them_colored = page.locator("#roomFeed .bubble--pickle").count() + page.locator(
        "#roomFeed .bubble--muse"
    ).count()
    check(
        them_total == them_colored and them_total > 0,
        f"상대 말풍선은 모두 피클AI/메타 뮤즈 색으로 구분됨 ({them_colored}/{them_total})",
    )

    names = page.eval_on_selector_all("#roomFeed .msg-name", "els => els.map(el => el.textContent)")
    check(
        "나" in names and "피클AI" in names and "메타 뮤즈" in names,
        f"이름표로 3인 구분 ({sorted(set(names))})",
    )
    avatars = page.eval_on_selector_all(
        "#roomFeed .msg-avatar", "els => els.map(el => el.textContent)"
    )
    check(
        "나" in avatars and "🥒" in avatars and "🎧" in avatars,
        f"아바타로 3인 구분 ({sorted(set(avatars))})",
    )
    sides = page.evaluate(
        """() => {
            const feed = document.querySelector('#roomFeed').getBoundingClientRect();
            const mine = document.querySelector('#roomFeed .msg--me .bubble--me').getBoundingClientRect();
            const them = document.querySelector('#roomFeed .msg--them .bubble--them').getBoundingClientRect();
            return {
                feedCenter: feed.left + feed.width / 2,
                mineCenter: mine.left + mine.width / 2,
                themCenter: them.left + them.width / 2
            };
        }"""
    )
    check(
        sides["mineCenter"] > sides["feedCenter"] > sides["themCenter"],
        f"내 말풍선은 오른쪽·에이전트는 왼쪽 (중심 {sides['mineCenter']:.0f} / {sides['feedCenter']:.0f} / {sides['themCenter']:.0f})",
    )

    # ---- 발신자(sender) 구분: 피클AI·뮤즈가 스스로 보낸 메시지
    def agent_root(sender: str) -> dict | None:
        return page.evaluate(
            """(sender) => {
                const row = document.querySelector("#roomFeed .msg[data-sender='" + sender + "']");
                if (!row) return null;
                const bubble = row.querySelector('.bubble');
                const feed = document.querySelector('#roomFeed').getBoundingClientRect();
                const rect = bubble.getBoundingClientRect();
                return {
                    text: bubble.textContent,
                    bg: getComputedStyle(bubble).backgroundColor,
                    name: (row.querySelector('.msg-name') || {}).textContent || '',
                    avatar: (row.querySelector('.msg-avatar') || {}).textContent || '',
                    hasMeBubble: !!row.querySelector('.bubble--me'),
                    centerX: rect.left + rect.width / 2,
                    feedCenter: feed.left + feed.width / 2
                };
            }""",
            sender,
        )

    pickle_root = agent_root("pickle")
    check(pickle_root is not None, "채팅방에 피클AI 발신(sender=pickle) 메시지가 그려짐")
    check(
        bool(pickle_root) and pickle_root["bg"] == "rgb(233, 248, 238)",
        f"피클AI 발신 메시지는 민트 말풍선 (측정 {pickle_root and pickle_root['bg']})",
    )
    check(
        bool(pickle_root) and not pickle_root["hasMeBubble"],
        "피클AI 발신 메시지에 노란 '나' 말풍선이 섞이지 않음",
    )
    check(
        bool(pickle_root) and pickle_root["name"] == "피클AI" and pickle_root["avatar"] == "🥒",
        f"피클AI 발신 메시지 이름·아바타 (이름 {pickle_root and pickle_root['name']})",
    )
    check(
        bool(pickle_root) and pickle_root["centerX"] < pickle_root["feedCenter"],
        "피클AI 발신 메시지는 왼쪽에 붙음",
    )
    check(
        bool(pickle_root) and "공모전 3건" in pickle_root["text"],
        "피클AI가 보낸 본문이 그대로 보임",
    )

    muse_root = agent_root("muse")
    check(muse_root is not None, "채팅방에 메타 뮤즈 발신(sender=muse) 메시지가 그려짐")
    check(
        bool(muse_root) and muse_root["bg"] == "rgb(246, 243, 255)",
        f"메타 뮤즈 발신 메시지는 연보라 말풍선 (측정 {muse_root and muse_root['bg']})",
    )
    check(
        bool(muse_root) and muse_root["name"] == "메타 뮤즈" and muse_root["avatar"] == "🎧",
        f"메타 뮤즈 발신 메시지 이름·아바타 (이름 {muse_root and muse_root['name']})",
    )
    check(
        bool(muse_root) and not muse_root["hasMeBubble"],
        "메타 뮤즈 발신 메시지에도 노란 말풍선이 섞이지 않음",
    )

    # sender가 없는 예전 항목은 그대로 '나'로 그려야 함
    legacy_mine = page.evaluate(
        """() => {
            const rows = Array.from(document.querySelectorAll("#roomFeed .msg[data-sender='me']"));
            return rows.map(row => (row.querySelector('.bubble--me') || {}).textContent || '');
        }"""
    )
    check(
        any("내일 아침 브리핑" in text for text in legacy_mine),
        f"sender 없는 예전 메시지는 '나'로 유지 ({len(legacy_mine)}건)",
    )

    # ---- 자동 회의 중계 턴은 노란 말풍선이 아니라 가운데 시스템 배지
    relays = page.eval_on_selector_all("#roomFeed .relay", "els => els.map(el => el.textContent)")
    check(len(relays) == 3, f"중계 턴 3건이 시스템 배지로 표시됨 (측정 {len(relays)}건)")
    check(
        any("회의 2/4 · 피클AI에게 전달 완료" in text for text in relays),
        "2/4 중계 배지 '피클AI에게 전달 완료'",
    )
    check(
        any("회의 3/4 · 메타 뮤즈에게 전달 완료" in text for text in relays),
        "3/4 중계 배지 '메타 뮤즈에게 전달 완료'",
    )
    check(
        any("회의 4/4 · 피클AI에게 전달 중" in text for text in relays),
        "4/4 중계 배지 '피클AI에게 전달 중'",
    )
    check(
        page.eval_on_selector("#roomFeed .relay", "el => getComputedStyle(el).justifyContent")
        == "center",
        "중계 배지는 가운데 정렬",
    )
    check(page.locator("#roomFeed .relay .bubble").count() == 0, "중계 배지에는 말풍선이 없음")

    mine_texts = page.eval_on_selector_all(
        "#roomFeed .bubble--me", "els => els.map(el => el.textContent)"
    )
    check(
        len(mine_texts) == 5,
        f"노란 말풍선은 내가 쓴 5건(1회 질문 4 + 회의 1턴)뿐 (측정 {len(mine_texts)}건: {mine_texts})",
    )
    check(
        not any("자동 회의" in text for text in mine_texts),
        "중계문이 내 노란 말풍선으로 그려지지 않음",
    )
    check(
        "부산 청년 지원금 전략 같이 회의하자" in mine_texts,
        "자동 회의 1턴은 머리말을 뗀 주제 원문으로 표시",
    )

    check(page.locator("#roomFeed .msg-avatar").count() >= 3, "아바타가 메시지마다 표시")
    check(page.locator("#roomFeed .day-sep").count() >= 2, "날짜 구분선 표시")
    day_text = page.inner_text("#roomFeed .day-sep")
    check("2026년 12월 9일" in day_text, f"날짜 표기 형식 확인 ({day_text})")
    room_text = page.inner_text("#roomFeed")
    for label in ("대기 중", "답변 완료", "확인됨"):
        check(label in room_text, f"상태 표시 '{label}' 노출")
    check("상대방 직전 의견" not in room_text, "중계문 본문(직전 의견 인용)이 화면에 노출되지 않음")
    check("[자동 회의" not in room_text, "중계문 머리말이 화면에 노출되지 않음")
    check("회의 1/4" in room_text and "회의 2/4" in room_text, "회의 턴 배지 '회의 1/4'·'회의 2/4' 표시")
    check(page.locator("#roomFeed .msg-chip").count() >= 2, "회의 배지가 메시지 카드에 렌더링됨")
    status_text = page.inner_text("#roomStatusText")
    check(
        "자동 회의 4/4" in status_text and "마지막 답변을 기다려요" in status_text,
        f"채팅방 상태줄에 회의 진행 표시 ({status_text})",
    )
    check(page.is_visible("#meetingTray"), "채팅방 탭에서 자동 회의 토글이 보임")
    check(page.get_attribute("#meetingSingle", "aria-checked") == "true", "기본 대화 방식은 1회 질문")
    check(page.is_hidden("#turnPills"), "1회 질문에서는 턴 수 선택이 숨겨짐")
    check(page.is_hidden("#meetingNote"), "1회 질문에서는 회의 안내 문구가 숨겨짐")
    at_bottom = page.eval_on_selector(
        "#roomScroll", "el => el.scrollTop + el.clientHeight >= el.scrollHeight - 4"
    )
    check(at_bottom, "채팅방을 열면 최신 메시지가 보이도록 스크롤됨")
    shot(page, "ai-office-web-agent-room.png")

    # 자동 회의 선택 → 4·6·8턴 알약
    page.click("#meetingMeeting")
    check(page.get_attribute("#meetingMeeting", "aria-checked") == "true", "자동 회의 선택됨")
    check(page.get_attribute("#meetingSingle", "aria-checked") == "false", "1회 질문은 선택 해제됨")
    check(page.is_visible("#turnPills"), "자동 회의 선택 시 턴 수 알약이 보임")
    pills = page.eval_on_selector_all(
        "#turnPills .turn-pill", "els => els.map(el => el.textContent.trim())"
    )
    check(pills == ["4턴", "6턴", "8턴"], f"턴 수 선택지는 4·6·8턴 ({pills})")
    check(page.get_attribute("#turnFour", "aria-checked") == "true", "기본 턴 수는 4턴")
    note_text = page.inner_text("#meetingNote")
    check(
        note_text == "뮤즈와 피클이 4턴 번갈아 회의 후 자동 종료 (약 10분 소요)",
        f"4턴 안내 문구 ({note_text})",
    )
    check(
        "자동 회의 4턴" in (page.get_attribute("#messageInput", "placeholder") or ""),
        "회의 모드에서 입력창 안내가 바뀜",
    )
    check(
        page.evaluate("() => JSON.parse(sessionStorage.getItem('aio.room.meetingTurns'))") == 4
        and page.evaluate("() => JSON.parse(sessionStorage.getItem('aio.room.mode'))") == "meeting",
        "회의 모드·턴 수가 sessionStorage에 저장됨",
    )

    page.click("#turnSix")
    check(page.get_attribute("#turnSix", "aria-checked") == "true", "6턴 선택됨")
    check(page.get_attribute("#turnFour", "aria-checked") == "false", "4턴은 선택 해제됨")
    note_text = page.inner_text("#meetingNote")
    check(
        "6턴" in note_text and "약 15분" in note_text,
        f"6턴 안내 문구 ({note_text})",
    )
    check(
        "자동 회의 6턴" in (page.get_attribute("#messageInput", "placeholder") or ""),
        "6턴 선택 시 입력창 안내 갱신",
    )
    check(
        page.evaluate("() => sessionStorage.getItem('aio.room.meetingTurns')") == "6",
        "6턴 선택이 sessionStorage에 저장됨",
    )

    page.click("#turnEight")
    check(page.get_attribute("#turnEight", "aria-checked") == "true", "8턴 선택됨")
    note_text = page.inner_text("#meetingNote")
    check(
        "8턴" in note_text and "약 20분" in note_text,
        f"8턴 안내 문구 ({note_text})",
    )
    check(
        "자동 회의 8턴" in (page.get_attribute("#messageInput", "placeholder") or ""),
        "8턴 선택 시 입력창 안내 갱신",
    )
    check(
        page.evaluate("() => sessionStorage.getItem('aio.room.meetingTurns')") == "8",
        "8턴 선택이 sessionStorage에 저장됨",
    )
    check(
        page.locator("#turnPills .turn-pill.is-selected").inner_text() == "8턴",
        "선택된 알약만 강조됨",
    )

    # 3인이 구분되는 화면 + 턴 수 알약을 한 장에
    page.eval_on_selector("#roomFeed [data-id='m1-1']", "el => el.scrollIntoView({block: 'start'})")
    quiet(page)
    shot(page, "ai-office-web-3way-chat.png")

    # 8턴으로 전송
    page.fill("#messageInput", "이번 주 공모전 전략 같이 회의하자")
    page.keyboard.press("Enter")
    page.wait_for_timeout(900)
    meeting_bodies = parse_bodies(recorder, "/api/muse-chat/send")
    check(
        any(
            body.get("meeting_turns") == 8 and body.get("source") == "agent-room"
            for body in meeting_bodies
        ),
        "자동 회의 전송은 선택한 meeting_turns=8 · source=agent-room",
    )
    check(
        "회의 1/8" in page.inner_text("#roomFeed"),
        "방금 보낸 회의 메시지에 회의 1/8 배지",
    )
    quiet(page)
    shot(page, "ai-office-web-meeting.png")

    # 4턴도 여전히 고를 수 있다
    page.click("#turnFour")
    check(page.get_attribute("#turnFour", "aria-checked") == "true", "4턴으로 다시 선택됨")
    page.click("#turnSix")
    page.click("#turnFour")

    # 1회 질문으로 복귀
    page.click("#meetingSingle")
    check(page.get_attribute("#meetingSingle", "aria-checked") == "true", "1회 질문으로 복귀")
    check(page.is_hidden("#turnPills"), "1회 질문 복귀 시 턴 수 알약이 숨겨짐")
    check(page.is_hidden("#meetingNote"), "1회 질문 복귀 시 안내 문구 숨김")
    check(
        page.evaluate("() => JSON.parse(sessionStorage.getItem('aio.room.mode'))") == "single"
        and page.evaluate("() => JSON.parse(sessionStorage.getItem('aio.room.meetingTurns'))") == 1,
        "1회 질문으로 돌아가면 저장값도 1/single",
    )
    check(
        "자동 회의" not in (page.get_attribute("#messageInput", "placeholder") or ""),
        "1회 질문 입력창 안내로 복귀",
    )

    # 채팅방 직접 전송
    page.fill("#messageInput", "채팅방에서 보내는 테스트")
    page.keyboard.press("Enter")
    page.wait_for_timeout(800)
    room_bodies = recorder.bodies("/api/muse-chat/send", "POST")
    check(any('"agent-room"' in body for body in room_bodies), "채팅방 전송은 source=agent-room")

    # 정리 버튼: 서버 삭제 없이 화면만 비움
    before_clear = page.locator("#roomFeed .msg").count()
    page.click("#clearBtn")
    page.wait_for_timeout(400)
    after_clear = page.locator("#roomFeed .msg").count()
    check(before_clear > 0 and after_clear == 0, f"정리 후 화면 목록이 비워짐 ({before_clear} → {after_clear})")
    check(page.is_visible("#roomCleared"), "정리 안내 문구 표시")
    shot(page, "ai-office-web-cleared.png")
    cleared_before = page.evaluate("() => sessionStorage.getItem('aio.room.clearedBefore')")
    check(bool(cleared_before), "clearedBefore가 sessionStorage에 기록됨")
    check(
        all(method not in ("DELETE", "PUT") for method in [item["method"] for item in recorder.entries]),
        "정리 동작이 서버 데이터를 건드리지 않음",
    )
    page.click("#undoClearBtn")
    page.wait_for_timeout(400)
    check(page.locator("#roomFeed .msg").count() == before_clear, "되돌리기로 목록 복원")

    # 폴링 주기 확인 (25초 / 28초)
    replies_before = recorder.count("/api/muse-chat/replies")
    feed_before = recorder.count("/api/agent-chat/feed")
    page.wait_for_timeout(30500)
    check(recorder.count("/api/muse-chat/replies") > replies_before, "25초 주기 /api/muse-chat/replies 재호출")
    check(recorder.count("/api/agent-chat/feed") > feed_before, "28초 주기 /api/agent-chat/feed 재호출")

    intervals = page.evaluate("() => ({ office: window.AIO_CONFIG.pollOfficeMs, room: window.AIO_CONFIG.pollRoomMs })")
    check(intervals == {"office": 25000, "room": 28000}, f"폴링 설정값 {intervals}")

    # 모바일 390x844
    mobile = browser.new_context(
        viewport={"width": 390, "height": 844},
        timezone_id="Asia/Seoul",
        locale="ko-KR",
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
    )
    mpage = mobile.new_page()
    m_errors: list[str] = []
    collect_errors(mpage, m_errors)
    mrec = Recorder()
    attach_mocks(mpage, mrec)
    mpage.goto(f"http://127.0.0.1:{PORT}/index.html", wait_until="networkidle")
    mpage.click("#stub-google-signin")
    mpage.wait_for_selector("#app:not([hidden])", timeout=15000)
    mpage.wait_for_selector("#officeFeed .msg", timeout=15000)
    mpage.wait_for_timeout(600)
    m_box = box(mpage, "#officeFeed")
    check(m_box["docWidth"] <= 390, f"모바일 390px 가로 스크롤 없음 (문서 폭 {m_box['docWidth']})")
    check(mpage.locator(".target--muse").is_visible() and mpage.locator(".target--pickle").is_visible(), "모바일에서 지시 대상 두 개가 함께 보임")
    shot(mpage, "ai-office-web-mobile-office.png")

    mpage.click("#tab-room")
    mpage.wait_for_selector("#panel-room:not([hidden])", timeout=5000)
    mpage.wait_for_function("() => document.querySelectorAll('#roomFeed .msg').length >= 5", timeout=15000)
    check(mpage.is_visible("#meetingTray"), "모바일 채팅방에서 자동 회의 토글이 보임")
    check(mpage.is_visible("#roomPeople"), "모바일에서도 참여자 3인이 보임")
    mpage.click("#meetingMeeting")
    mpage.wait_for_timeout(300)
    check(mpage.is_visible("#meetingNote"), "모바일에서도 회의 안내 문구 표시")
    check(mpage.is_visible("#turnPills"), "모바일에서도 턴 수 알약이 보임")
    check(mpage.get_attribute("#turnFour", "aria-checked") == "true", "모바일 기본 턴 수는 4턴")
    mpage.click("#turnEight")
    check(
        "약 20분" in mpage.inner_text("#meetingNote"),
        "모바일에서 8턴 선택 시 안내 갱신",
    )
    m_room = box(mpage, "#roomFeed")
    check(m_room["width"] <= 390, f"모바일 채팅 영역이 화면 폭 안에 들어옴 ({m_room['width']:.1f}px)")
    check(m_room["docWidth"] <= 390, f"모바일 채팅방 가로 스크롤 없음 (문서 폭 {m_room['docWidth']})")
    m_relay = mpage.eval_on_selector_all("%s" % "#roomFeed .relay", "els => els.length")
    check(m_relay == 3, f"모바일에서도 중계 배지 3건 ({m_relay})")
    check(
        mpage.eval_on_selector(
            "#roomFeed .relay-pill",
            "el => el.scrollWidth <= el.clientWidth + 1",
        ),
        "모바일에서 중계 배지가 잘리지 않음",
    )
    check(
        mpage.get_attribute("#turnEight", "aria-checked") == "true"
        and mpage.get_attribute("#turnFour", "aria-checked") == "false",
        "모바일에서 8턴이 선택되고 4턴은 해제됨",
    )
    quiet(mpage)
    shot(mpage, "ai-office-web-mobile.png")

    check(not errors, "데스크톱 콘솔 에러 0건 " + ("" if not errors else str(errors)))
    check(not m_errors, "모바일 콘솔 에러 0건 " + ("" if not m_errors else str(m_errors)))

    # 로그아웃: sessionStorage 정리 + 로그인 화면 복귀
    page.click("#logoutBtn")
    page.wait_for_selector("#loginGate:not([hidden])", timeout=5000)
    page.wait_for_timeout(400)
    left = page.evaluate("() => Object.keys(sessionStorage).filter(k => k.indexOf('aio.') === 0)")
    check(left == [], f"로그아웃 시 sessionStorage 정리 (남은 키 {left})")
    check(page.is_hidden("#app"), "로그아웃 후 대시보드가 감춰짐")
    page.wait_for_selector("#stub-google-signin", timeout=10000)
    check(page.is_visible("#stub-google-signin"), "로그아웃 후 로그인 버튼이 다시 보임")

    # 허용되지 않은 계정(401) 안내
    page.route(
        "**/api/auth/google",
        lambda route: route.fulfill(
            status=401,
            headers=CORS,
            body=json.dumps({"detail": "email is not allowed"}),
        ),
    )
    page.click("#stub-google-signin")
    page.wait_for_timeout(900)
    denied = page.inner_text("#gateMessage")
    check("허용되지 않은 계정" in denied, f"미허용 계정(401) 안내 문구 ({denied})")
    check(page.is_hidden("#app"), "미허용 계정은 대시보드로 들어가지 못함")

    browser.close()

    print("\n".join(results))
    if failures:
        print("\n".join(failures))
        print(f"\n{len(failures)} failure(s)")
        return 1
    print(f"\nall {len(results)} checks passed")
    return 0


# --------------------------------------------------------------------------- live mode
def run_live(pw) -> int:
    """실제 Google 스크립트 + 실제 릴레이 서버로 확인 (네트워크 필요)."""
    exit_code = 0
    browser = launch(pw)
    context = browser.new_context(viewport={"width": 1280, "height": 800}, timezone_id="Asia/Seoul", locale="ko-KR")
    page = context.new_page()
    messages: list[str] = []
    page.on("console", lambda m: messages.append(m.type + ": " + m.text) if m.type in ("error", "warning") else None)
    page.on("pageerror", lambda e: messages.append("pageerror: " + str(e)))

    # 1) 가짜 세션 → /api/auth/me 401 → 로그인 화면 복귀
    page.goto(f"http://127.0.0.1:{PORT}/index.html", wait_until="domcontentloaded")
    page.evaluate(
        "() => sessionStorage.setItem('aio.session', JSON.stringify({token: 'invalid-token', user: {name: '만료 테스트'}}))"
    )
    page.reload(wait_until="domcontentloaded")
    page.wait_for_selector("#loginGate:not([hidden])", timeout=45000)
    page.wait_for_timeout(1500)
    gate_text = page.inner_text("#loginGate")
    notice = page.inner_text("#gateNotice")
    print("[live] gate notice:", notice.replace("\n", " | "))
    if "만료" in notice or "다시 로그인" in notice:
        print("[live] PASS 세션 만료(401) 시 안내 문구가 남고 로그인 화면으로 복귀")
    else:
        print("[live] FAIL 만료 안내 문구를 확인하지 못함")
        exit_code = 1

    relay_ok = page.evaluate(
        """async () => {
            try {
                const res = await fetch('https://ai-office-relay-68ap.onrender.com/health', {mode: 'cors'});
                return {status: res.status, body: await res.text()};
            } catch (error) { return {status: 0, error: String(error)}; }
        }"""
    )
    print("[live] relay /health from page:", relay_ok)
    if relay_ok.get("status") != 200:
        print("[live] FAIL 페이지에서 릴레이 /health 호출 실패 (CORS 또는 네트워크)")
        exit_code = 1

    # 2) 실제 Google 스크립트 로딩 + 버튼 렌더
    page.wait_for_timeout(2500)
    google_state = page.evaluate(
        """() => ({
            script: !!document.querySelector('script[data-gsi]'),
            api: !!(window.google && window.google.accounts && window.google.accounts.id),
            button: !!document.querySelector('#googleButton iframe, #googleButton div[role="button"], #googleButton button'),
            gateText: document.getElementById('gateMessage').textContent
        })"""
    )
    print("[live] google state:", google_state)
    shot(page, "ai-office-web-live-login.png")

    browser.close()
    print("\n[live] console/page messages:")
    for line in messages:
        print("  -", line)
    return exit_code


def main() -> int:
    global PORT
    mode = sys.argv[1] if len(sys.argv) > 1 else "mock"
    port = free_port(PORT)
    if port != PORT:
        print(f"[warn] {PORT}가 사용 중이라 {port} 포트로 엽니다. 릴레이 CORS 허용 포트는 5500입니다.")
    httpd = start_server(port)
    PORT = port
    try:
        with sync_playwright() as pw:
            if mode == "live":
                return run_live(pw)
            return run_mock(pw)
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    sys.exit(main())
