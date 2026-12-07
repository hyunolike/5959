# API 기동 개선 구현 계획

**Goal:** 무료 JVM API의 중복 기동 비용을 줄이고 첫 요청까지 실측한다.
**Spec:** `docs/superpowers/specs/2026-12-07-api-startup-design.md`
**Architecture:** prod 전용 설정으로 중복 검사를 생략한다. 별도 로컬 Docker
측정기로 동일 이미지의 검증 on/off를 교차 비교한다.
**Tech Stack:** Spring Boot 4.1, Modulith 2.1, JDK 25, Docker, Python 표준 라이브러리.

## 제약과 검토 초점

- 기존 사용자 파일은 보존한다. 운영 배포, 플랜 변경, 전역 lazy 초기화는 하지 않는다.
- 기본/개발 프로필의 경계 검사와 CI 테스트는 유지한다.
- liveness UP과 정상 피드 응답을 모두 확인하고 실패/시간 초과를 숨기지 않는다.
- 자체 생성 자원만 정리한다. 측정은 로컬 빈 DB와 가짜 설정으로 실행한다.
- 로컬 CPU 제한과 실제 Render 기동 시간은 구분한다.

## Task 1: 비교 측정 준비와 근거 확보

- [x] Python 표준 라이브러리로 `benchmark-startup.py`를 만든다. 이미지, 반복 수,
  CPU, 타임아웃과 결과 경로를 받는다. 순서를 바꿔 on/off를 3쌍 비교한다.
- [x] 동일 초기 상태의 DB마다 liveness UP, 첫 피드 정상 응답, Docker 메모리를
  기록한다. 실패 시 로그를 보존하고 작업 자원만 정리한다.
- [x] 기존 이미지로 먼저 측정해 가설을 확인한다. 효과 없으면 설정 변경을 보류한다.

측정 규칙: 기본 CPU 1개, 메모리 512MiB, 각 실행 제한 180초, 기본 3쌍이다.
앱의 `docker run` 직전 monotonic 시각을 0으로 삼는다. 준비된 빈 DB를 실행마다
새로 만든다. liveness는 0.5초 간격, 각 HTTP 요청은 최대 2초로 확인한다.
UP이 확인되면 즉시 첫 피드를 한 번만 호출하며 최대 15초를 기다린다. HTTP 200,
JSON `success == true`, `data.items`가 배열이어야 성공이다. 재시도로 실패를 감추지
않는다. 메모리는 첫 피드 뒤 `docker stats --no-stream`의 값이며 peak로 부르지 않는다.
켜기/끄기의 실행 순서는 쌍마다 뒤집는다. 기존 이미지의 1쌍은 탐색 측정이고,
최종 JAR/이미지의 3쌍이 채택 근거다. 두 중앙값(liveness, 첫 피드 성공까지)이
모두 10% 이상 줄어야 설정을 채택한다. 못 맞추면 원복하고 병목을 다시 조사한다.

## Task 2: 운영 설정 적용과 검증

- [x] 근거가 확인되면 prod의 runtime verification을 끄고 기본 프로필은 유지한다.
- [x] 모듈 검사, 헬스와 이벤트 관련 테스트 및 정적 검사를 실행한다.
- [x] 최종 JAR와 새 이미지에서 다시 3쌍 측정하고 결과를 research R1과 운영 문서에 적는다.
- [x] 독립된 Goldfish 검토 후 실제 지적을 처리하고 검증 상태를 기록한다.

검증 명령은 API의 `./gradlew test --tests com.ogu.ModularityTests
--tests com.ogu.shared.config.HealthEndpointTests --tests '*Notification*'
--tests '*DueTimer*' --tests '*RetryTimer*'`와 `./gradlew ktlintCheck detekt bootJar`다.
측정 도구는 로컬 HTTP 서버를 쓰는 unittest로 UP 판정, 비정상 JSON, 피드의
비정상 봉투, 준비 시간 초과와 컨테이너 조기 종료를 확인한다. 자원 정리는
실제 짧은 시간 초과 실행과 SIGTERM 중단 후 해당 실행의 컨테이너/네트워크가
없음을 확인한다. 실패도 결과 JSON에 남기고 종료 코드는 0이 아니어야 한다.

## Goldfish 사전 검토

- 2026-12-07 implementation-readiness 검토 완료. 측정 규칙, 채택 기준,
  실패 검증 명령이 빠졌다는 Major 3건을 위 규칙으로 보완했다.

## 실행 기록

- 기준 커밋: `23b520c65ddc9697807ca168671c720a27ad8377`.
- 기존 미추적 `.claude/worktrees/`, Terraform 백업 파일은 수정하지 않는다.
- Native 실행: 현재 세션에서 구현하고 별도 문맥으로 최종 검토한다.
- API `clean build`: 187개 클래스, 테스트 1,528개 중 실패/오류 0, 건너뜀 7.
  ktlint, detekt와 커버리지 검증까지 통과했다. 별도 bootJar에서 13개 모듈
  메타데이터와 prod 설정이 포함됐음을 확인했다.
- 측정기 unittest 8개, 기존 인프라 Python 테스트 40개, 배포 셸 테스트 11개,
  shellcheck와 CI/Release actionlint 통과. 실제 시간 초과와 SIGTERM 정리를
  확인했으며, SIGTERM 시 DB 익명 볼륨도 삭제됐음을 ID로 확인했다.
- Goldfish 사전 지적 3건과 코드 지적 2건을 보완했다. 검토 기록은
  `docs/superpowers/reviews/2026-12-07-api-startup-review.md`에 있다.
- 최종 AOT 이미지(strict mode) 3쌍, 총 6회 모두 통과했다. 기동부터 첫 피드까지
  중앙값 41.312초 → 11.180초(72.94% 감소), liveness 40.926초 → 10.790초.
  결과는 `specs/018-free-infra/benchmarks/2026-12-07-startup.json`에 남겼다.
  Docker 인증 도우미와 디스크 부족에 대한 로컬 우회 및 한계는 research에 기록했다.
