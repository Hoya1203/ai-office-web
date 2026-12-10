# AI 오피스 · 비서실

비서실(웹 대시보드) · 메타 뮤즈(Meta Muse) · 피클AI를 잇는 정적 웹 대시보드입니다.
`ai-office-relay` 서버가 메시지를 큐에 쌓고, 이 화면이 주기적으로 확인해 대화로 보여 줍니다.

- **비서실 지시** 탭 — 지시 대상을 고르고 보냅니다. 메타 뮤즈에게 보낸 지시는 25초마다 답변을 확인하고, 화면에 띄운 직후 서버에 확인(`ack`)을 보냅니다.
- **에이전트 채팅방** 탭 — 28초마다 읽기 전용 피드를 불러와 카카오톡처럼 보여 줍니다. 대기 중(`pending`)과 완료(`done`) 대화가 시간순으로 나옵니다.
- **🤝 자동 회의 (4턴)** — 채팅방 입력창 위 토글로 켜면 뮤즈와 피클이 번갈아 4턴 회의하고 서버가 자동 종료합니다.
  기본값은 `💬 1회 질문`이고, 켜 둔 선택은 이 탭의 `sessionStorage`(`aio.room.meetingTurns`)에만 기억합니다.

## 1. 구성

```
index.html            로그인 게이트 · 탭 · 대화 영역 · 입력창
assets/
  styles.css          디자인 토큰, 카카오톡 톤 말풍선, 반응형(390px~데스크톱)
  config.js           릴레이 주소 · Google 클라이언트 ID · 폴링 주기 (공개 값만)
  api.js              fetch 래퍼, 세션(sessionStorage), 401/429 오류 처리
  chat.js             말풍선 · 날짜 구분선 · 상태 표시 렌더러 (두 탭 공용)
  office.js           비서실 지시 탭: 대상 선택, 전송, 25초 폴링 + ack
  room.js             에이전트 채팅방: 28초 피드 동기화, 화면 정리(clearedBefore), 자동 회의 토글
  app.js              부트스트랩: Google 로그인, 탭, 입력창, 세션 만료 처리
tests/render_check.py 로컬 서버 + Headless Chromium 렌더링 점검
.nojekyll             GitHub Pages용
```

## 2. 인증

1. Google Identity Services(`https://accounts.google.com/gsi/client`) 버튼으로 로그인합니다.
2. 받은 `credential`(ID 토큰)을 `POST /api/auth/google`로 보내 릴레이 세션 토큰을 받습니다.
3. 토큰은 **이 탭의 `sessionStorage`에만** 저장하고, 이후 요청은 `Authorization: Bearer <token>` 하나로 보냅니다.
4. 로그아웃하거나 세션이 만료되면(401) 저장한 값을 지우고 로그인 화면으로 돌아갑니다.

프런트엔드에는 공용 API 키 같은 비밀값이 들어 있지 않습니다. 클라이언트 ID는 공개 값입니다.

## 3. 사용하는 API

| 메서드 | 경로 | 쓰임 |
| --- | --- | --- |
| POST | `/api/auth/google` | Google ID 토큰 → 세션 토큰 |
| GET | `/api/auth/me` | 새로 열 때 세션 유효성 확인 |
| POST | `/api/muse-chat/send` | 지시 전송 (`source`: `web` · `pickle` · `agent-room`, `meeting_turns`: `1`~`6`) |
| GET | `/api/muse-chat/replies` | 완료·미확인 답변 (25초) |
| POST | `/api/muse-chat/ack` | 화면에 띄운 답변 확인 처리 |
| GET | `/api/agent-chat/feed` | 대화 전체 읽기 전용 피드 (28초) |

`source` 값은 화면에서 구분한 대상입니다. 릴레이는 어느 에이전트가 답했는지 따로 기록하지 않으므로,
답변 말풍선의 이름은 지시할 때 고른 대상(`web`·`agent-room` → 메타 뮤즈, `pickle` → 피클AI)을 따릅니다.

## 4. 자동 회의 (뮤즈 ↔ 피클)

채팅방 탭 입력창 위의 토글로 대화 방식을 고릅니다.

- `💬 1회 질문`: `meeting_turns: 1` — 예전처럼 한 번 보내고 한 번 답합니다. 비서실 지시 탭은 항상 이 방식입니다.
- `🤝 자동 회의 (4턴)`: `meeting_turns: 4` — 뮤즈→피클→뮤즈→피클 순서로 네 번 주고받고 자동 종료합니다.
  피클이 5분 주기로 확인하므로 끝까지 대략 10분쯤 걸립니다.

서버가 첫 턴을 `source="agent-room"`으로 만들고 다음 턴을 직접 큐에 넣으므로, 두 AI 쪽 폴러 코드는 바뀌지 않습니다.
화면은 서버가 내려주는 `meeting_id`·`turn_index`·`max_turns`로 메시지 카드에 `회의 1/4` 배지를 붙이고,
채팅방 상태줄에 `🤝 자동 회의 2/4 · 다음 답변을 기다려요`처럼 진행 상황을 보여 줍니다.

## 5. 화면 정리

채팅방의 **정리** 버튼은 서버 데이터를 지우지 않습니다.
마지막으로 본 항목의 `{created_at, id}`를 `clearedBefore`로 `sessionStorage`에 남기고, 화면에서만 그 이전 항목을 감춥니다.
그 뒤에 도착한 메시지부터 다시 보이고, **되돌리기**로 원래 목록을 복원할 수 있습니다.

## 6. 로컬 실행

```bash
python3 -m http.server 5500
# http://127.0.0.1:5500
```

릴레이 서버의 CORS 기본 허용 목록이 `http://localhost:5500`, `http://127.0.0.1:5500`이라 이 포트를 씁니다.
Google OAuth 클라이언트의 **승인된 JavaScript 원본**에 접속 도메인이 들어 있어야 로그인 버튼이 동작합니다.

## 7. 배포

`main` 브랜치를 GitHub Pages로 올리면 그대로 동작합니다(`.nojekyll` 포함).
저장소 설정에서 Pages를 켜고, Google Cloud 콘솔의 승인된 JavaScript 원본에 배포 도메인을 추가하세요.

## 8. 점검

```bash
# 문법
node --check assets/*.js

# 렌더링 (Playwright 필요)
pip install playwright && playwright install chromium
python3 tests/render_check.py mock   # 릴레이·Google 응답을 가짜로 두고 화면 흐름 전체 확인
python3 tests/render_check.py live   # 실제 Google 스크립트·실제 릴레이로 로그인 화면/만료 처리 확인
```

`mock` 모드는 로그인 → 답변 표시 → 즉시 ack → 대상 전환 → 전송 → 탭 전환 → 560px 레이아웃 → 회의 토글(1회/4턴,
`meeting_turns=4` 전송) → 회의 턴 배지 → 정리/되돌리기 → 25초·28초 재폴링 → 390×844 모바일까지 확인하고,
콘솔 에러 0건을 함께 봅니다(68개 체크).
