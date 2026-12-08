# PWA 자동 갱신과 푸시 알림 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans for inline tasks and an isolated implementer for the API task. Use a fresh reviewer for the complete change.

**Goal:** 새 배포가 열린 화면에 반영되고 기존 알림이 허용한 로그인 기기에 Web Push로 전달된다.
**Architecture:** 빌드 식별자 확인과 기존 서비스 워커를 사용한다. 푸시는 현재 notification 모듈의 커밋 후 알림 생성 이벤트에 연결한다.
**Tech Stack:** Next.js 16, React 19, Vitest, Spring Boot 4.1, PostgreSQL, VAPID Web Push.
**Spec:** `docs/superpowers/specs/2026-12-08-pwa-auto-update-design.md`

## Global Constraints

- 기존 사용자 미추적 `.claude/worktrees/`와 Terraform 백업을 수정하지 않는다.
- 기준 커밋은 `9ae8281fd9dacd019754b45d973f2bddac7152e8`이다. 현재 checkout에서 변경한다.
- 사용자의 ‘같이 진행’은 자동 갱신과 Web Push 구현 및 독립 검토 진행의 승인이다.
- 운영 배포와 운영 비밀 값 설정은 이 작업의 범위에 포함하지 않는다.
- 권한 요청은 버튼을 누를 때만 한다. 본문과 닉네임을 푸시 payload에 싣지 않는다.
- 새 API는 기존 인증과 BFF를 재사용한다. member 내부 테이블을 notification에서 직접 조회하지 않는다.
- 의미 있는 실패 테스트를 먼저 실행한 후 코드를 작성한다.

## Review Focus

- 오래된 화면의 최초 버전 확인, 배포 직후 캐시와 입력/제출 중의 새로고침.
- 로그인 계정 교체와 서버 실패 때 남은 브라우저 구독이 이전 회원과 연결되는 경우.
- 임의 endpoint로 서버 내부망 HTTP를 보내는 입력과 잘못된 암호 키.
- 알림 저장 롤백, 특정 기기의 발송 실패와 만료 세션이 다른 전달에 미치는 영향.
- iOS 권한 요청의 사용자 동작 조건과 악의적인 notification click URL.

## Task 1: 서버 구독과 발송

**Files:** `apps/api`의 notification 모듈, member 공개 파사드와 구현,
다음 Flyway migration, build.gradle.kts, 설정 예제, 관련 테스트 및 운영 문서.
**Interfaces:** GET/PUT/DELETE `/api/v1/notifications/push`는 설계 PUSH-03과 같다.
푸시 payload는 `{title,body,tag,url}`. MemberApi를 통해 활성 세션만 발송 대상으로 삼는다.

- [x] 구독 검증, 멱등 등록, 세션별 삭제, 다른 회원 격리, 유효 세션 조회,
  커밋 뒤 발송, 404/410 정리와 실패 격리에 대한 실패 테스트를 실행한다.
- [x] 검증한 Java Web Push 라이브러리로 VAPID 암호화를 처리한다. 비공개 키는
  환경 변수로만 받고, 꺼진 상태는 설정 없이 기동된다. 키 쌍을 켜진 상태에서 검증한다.
- [x] notification에 구독 저장소와 인증 API, 커밋 후 발송 경로를 구현한다.
  구독은 회원별 최대 10개이며 요청과 외부 전송 시간 제한을 둔다.
- [x] 관련 테스트 및 ktlint/detekt를 실행하고 전체 API 테스트를 검증한다.

## Task 2: 자동 갱신

**Files:** `next.config.ts`, `shared/config/env.ts`, `app/api/app-version/route.ts`,
`core/pwa`의 갱신 모듈/컴포넌트/테스트, `core/providers/app-providers.tsx`.
**Interfaces:** `startAutoUpdate({version, reload, isBusy})`가 정리 함수를 반환한다.
`GET /api/app-version` 응답은 `{version:string}`이며 인증 없이 캐시를 금지한다.

- [x] 버전 비교, 60초 확인, 복귀/연결 이벤트, 입력 중 보류, 실패/시간 초과,
  숨김/오프라인, 정리와 중복 reload의 실패 테스트를 실행한다.
- [x] 빌드 식별자를 config에서 주입하고 클라이언트 번들 및 버전 라우트가 공유한다.
  갱신 컴포넌트는 QueryProvider 안에 두고 mutation 수와 폼 진행 상태를 판단한다.
- [x] 화면이 보이고 온라인일 때 60초마다 확인한다. 10초 timeout과 중복 방지,
  abort를 사용한다. 입력 내용이 있거나 mutation/폼 제출 중이면 reload를 보류한다.
- [x] 테스트, typecheck 및 프로덕션 빌드에서 버전 식별자 일치를 검증한다.

## Task 3: 기기 알림 설정과 워커

**Files:** 새 `features/push-notifications` API/모델/UI 및 테스트, `app/my/page.tsx`,
`public/sw.js`, `core/pwa/sw.test.ts`와 필요한 로그아웃 연결.
**Interfaces:** Task 1의 BFF `/api/notifications/push`와 payload 계약을 사용한다.

- [x] 지원 감지, 권한 거부, iOS 설치 안내, 서버 미설정, 켜기와 끄기,
  서버 등록 실패 되돌림, 기존 구독과 계정 변경 테스트를 먼저 실행한다.
- [x] 마이페이지에 알림 설정 카드를 추가한다. 권한 요청 전에 준비 상태를
  읽고, 버튼 핸들러에서 바로 requestPermission을 부른다. 브라우저 API는 주입
  가능한 경계로 분리하며 서버와 브라우저 구독을 함께 확인한다.
- [x] 워커 push 이벤트에서 고정된 공개 문구를 표시한다. notificationclick의
  주소를 검증해 같은 출처의 허용 경로만 열고 기존 창을 재사용한다.
- [x] 워커 회귀 테스트, 관련 UI 테스트, 전체 웹 테스트와 lint/FSD/typecheck를 실행한다.

## Task 4: 통합 검증 및 기록

- [x] 별도 문맥의 Goldfish 사전 검토와 구현 후 코드 검토 결과를 기록한다.
- [x] 양쪽 전체 테스트와 정적 검사 결과를 확인하고 작업 상태를 갱신한다.
- [x] 빌드된 버전 라우트와 워커를 로컬 브라우저로 확인한다. 실기기 권한 승인과
  실제 푸시 전송이 수행되지 않았다면 검증 범위를 명확히 구분한다.
- [x] VAPID 환경 변수, 키 생성/보관, 지원 기기와 운영 활성화 절차를 문서에 남긴다.

## Execution record

- 사전 조사 완료. 기존 알림은 SSE이며 Web Push 구현은 없다.
- 사전 설계 확인은 앞선 사용자 승인으로 충족했다. 반복 확인 없이 구현한다.
- `dispatching-parallel-agents` 절차로 서버와 웹의 파일 소유 범위를 분리했다.
  루트는 자동 갱신과 통합 검증을 맡고, 구현자끼리는 파일을 공유하지 않는다.
- 자동 갱신 17개 테스트 통과, 기기 알림/워커 53개 타깃 테스트 통과.
- 웹 전체 테스트 177개 파일/1,716개 테스트 통과(최종 추가 회귀 이전 실행).
- 웹 ESLint 오류 0, 기존 query-client.ts의 경고 1건. 초기 typecheck 통과.
- FSD는 native 파일 감시가 EMFILE로 실패했다. CHOKIDAR_USEPOLLING=true와
  --no-watch 조합으로 검사에 성공했다. 프로젝트 스크립트는 바꾸지 않았다.
- Turbopack 빌드는 권한 상승 후에도 CSS 처리 프로세스의 포트 바인딩이
  OS error 1로 막혔다. 동일 Next.js의 --webpack 빌드로 검증 중이다.
- Ruling: 계정 수명이 끝난 비동기 작업은 브라우저 구독도 해제하지 않는다.
  새 계정이 그 구독을 이미 사용했을 수 있기 때문이다. 남은 미등록 브라우저
  구독은 다음 명시적인 켜기 동작에서 재사용한다. 서버는 유효 세션만 발송한다.
- 웹 최종 전체 테스트 178개 파일/1,722개 테스트 통과. typecheck 통과,
  ESLint 오류 0(기존 경고 1), FSD polling 및 변경 파일 Prettier 검사 통과.
- `pnpm --filter web build --webpack` 통과. Next config를 worker마다 다시
  읽어도 하나의 식별자를 공유하도록 `scripts/build.mjs`에서 Next 실행 전에 생성한다.
  완성된 BUILD_ID, 버전 라우트 및 main/main-app 번들의 ID가 일치했다.
- 실제 프로덕션 서버의 Playwright 버전 API 테스트 1개 통과. 인증 없는
  응답, BUILD_ID 일치와 캐시 금지를 확인했다.
- 로컬 HTTPS+실제 Chrome에서 최초 버전 요청, 작성 중 보류와 입력 비운 뒤
  새로고침 1회, 실제 서비스 워커 활성화 및 설정 카드 표시를 확인했다.
  진입만으로 알림 권한을 요청하지 않았다. 격리된 테스트 프로필의 권한을
  허용하고 CDP 모의 push를 실제 워커에 전달해 고정 문구와 외부 URL 차단도 확인했다.
  이는 실제 푸시 서비스의 암호화 메시지 전달이나 실기기 OS 권한 검증은 아니다.
- 서버 Push/세션 회귀, ContractTests와 ModularityTests 22개 통과.
  숨긴 본인 글에 대한 도움 알림 누락을 RED→GREEN으로 수정했다.
  최종 ktlintCheck와 detekt 통과. 전체 서버 회귀 테스트는 실행 중이다.
- 운영 키 생성 예제는 비공개 scalar를 32바이트로 패딩한다. Node.js 샘플
  1,000회 중 7회가 31바이트를 반환해 설정 검증에 실패할 수 있음을 확인했다.
- API 최종 `./gradlew test` 통과(10분 32초): 192개 클래스, 총 1,544개 중
  실패 0/오류 0/건너뜀 7. `./gradlew ktlintCheck detekt`도 통과했다.
- 전체 테스트 종료 중 기존 MonsterFactory의 비동기 작업이 닫힌 EntityManagerFactory에
  접근하는 로그가 있었다. 테스트 실패는 아니며 이번 푸시 전달 테스트와는 구분한다.
- 구현과 로컬 검증 완료. 커밋, push 및 운영 배포는 하지 않았다. 다음 운영
  작업은 infra/render/README.md의 VAPID 설정 후 API/웹 배포와 실기기 수신 확인이다.
