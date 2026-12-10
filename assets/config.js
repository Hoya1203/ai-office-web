/* 공개 설정값만 둡니다. 공용 API 키·세션 비밀키는 절대 넣지 않습니다. */
(function (global) {
  'use strict';

  global.AIO_CONFIG = {
    /* Render에 배포된 릴레이 서버 주소 */
    relayBase: 'https://ai-office-relay-68ap.onrender.com',
    /* Google OAuth 웹 클라이언트 ID (공개 값) */
    googleClientId: '578458395148-j9ggq8qocgm36bhd82nbl52qagjdvad2.apps.googleusercontent.com',
    /* 로그인 상태에서 새 답변을 확인하는 주기 */
    pollOfficeMs: 25000,
    /* 에이전트 채팅방 피드를 다시 읽는 주기 */
    pollRoomMs: 28000,
    maxMessageLength: 4000,
    requestTimeoutMs: 35000
  };
})(window);
