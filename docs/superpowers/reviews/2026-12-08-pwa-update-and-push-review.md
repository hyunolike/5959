# PWA 자동 갱신과 Web Push 검토 기록

## 사전 검토

별도 문맥의 implementation-readiness Goldfish가 페르소나, 표준, 설계, 계획과
지정한 기존 소스 9개를 모두 읽고 Major 4건을 보고했다. 이를 통과로 기록하지 않는다.

1. 라이브러리, DB와 이벤트 경계가 미정이었다. 설계의 ‘사전 검토에 따른 계약 확정’에
   라이브러리/HTTP timeout, 구독 유일 키, MemberApi 계약과 커밋 후 경로를 확정했다.
2. endpoint 허용 호스트와 redirect 정책이 모호했다. 호스트와 점 경계, redirect 금지,
   P-256 point와 auth 길이 검증 및 해당 거절 테스트를 확정했다.
3. 서버/브라우저 구독 일치 여부를 boolean으로는 확인할 수 없었다. 인증된 현재
   세션의 endpoint를 GET에 추가하고 UI에서 일치를 검사하도록 바꿨다.
4. mutation 수만으로 폼 제출 전체 시간을 보호하지 못했다. submit 캡처부터 form이
   DOM에서 사라질 때까지 보류하는 보수적인 정책과 빈 입력 제출 테스트를 추가한다.

## 웹 코드 독립 검토

별도 문맥의 검토자가 웹의 수정/신규 소스, 테스트, 설계와 계획을 모두 읽었다.
P1 1건과 P2 1건을 보고했다. 이를 지적 없는 결과로 바꿔 기록하지 않는다.

- P1: config를 읽을 때마다 randomUUID를 만들면 Next compiler worker별로
  빌드 ID, 서버 버전과 브라우저 버전이 달랐다. 실제 빌드에서 서로 다른 세
  ID를 확인했다. config worker 재평가 회귀 테스트의 RED를 확인한 뒤 Next를
  실행하기 전에 ID를 한번 생성하는 build.mjs와 package build 명령으로 고쳤다.
- P2: 구독 조회가 늦게 완료된 이전 계정이 새 계정의 구독을 해제할 수 있었다.
  helper에 AbortSignal을 전달하고 각 await 뒤 브라우저를 변경하기 전에 검사한다.
  지연 getSubscription 및 지연 unsubscribe 회귀 테스트의 RED→GREEN을 확인했다.

## 서버 코드 독립 검토

별도 문맥의 검토자가 서버의 수정/신규 소스와 테스트, 마이그레이션, API 계약,
환경 설정, 운영 문서 및 웹 BFF 계약을 모두 읽었다. P2 한 건 외에 추가적인
material 지적은 없었으며 검토자가 판단을 보류한 항목도 없었다.

- P2: 공개 글 조회로 거르면 작성자 본인에게는 보이는 숨긴 글의 SUPPORT_NOTICE와
  REVIEW_KEPT까지 빠진다. 실제 리스너를 호출하는 회귀 테스트에서 전송 0회를
  확인한 뒤 `PostApi.findForViewer(postId, receiverId)`로 고쳤다. 해당 테스트가
  통과했고 삭제/권한 검사는 기존 post 파사드 규칙을 따른다.

숨김 글 회귀, 푸시 API/전송 통합/세션/암호화와 ContractTests, ModularityTests를
포함한 22개 테스트가 모두 통과했다. 최종 ktlintCheck와 detekt도 통과했다.
서버 전체 `./gradlew test`도 통과했다. 192개 클래스, 테스트 1,544개 중 실패와
오류는 0, 건너뜀은 7이다. 종료 중 기존 MonsterFactory 비동기 작업이 닫힌
EntityManagerFactory에 접근한 로그가 있었으며 assertion 실패와는 구분해 기록한다.

## 웹 및 브라우저 검증

- 웹 전체 178개 파일/1,722개 테스트 통과. 최신 생성 API 타입으로 연결한 뒤
  푸시/갱신 타깃 75개와 typecheck도 통과했다.
- ESLint 오류 0(기존 query-client.ts 경고 1), FSD polling 및 변경 파일
  Prettier 검사 통과.
- Next 프로덕션 Webpack 빌드와 실제 버전 API Playwright 검사 1개 통과.
  Turbopack은 권한 상승 후에도 로컬 포트 바인딩 OS error 1로 실행하지 못했다.
- 실제 Chrome+로컬 HTTPS에서 빌드 ID 일치, 작성 중 보류, 입력 삭제 뒤 reload
  1회와 서비스 워커 활성화를 확인했다. 설정 화면 진입 시 권한을 묻지 않았다.
- 격리된 Chrome 프로필에서 테스트 권한을 허용한 뒤 CDP 모의 push를 실제
  워커에 전달했다. 고정 문구와 외부 URL 차단을 확인했다. 실제 푸시 제공자
  경로의 암호화 전송과 휴대폰 OS의 수신은 검증하지 않았다.

로컬 테스트 서버와 HTTPS 프록시는 검증 후 종료했다. 운영 환경은 바꾸지 않았다.
