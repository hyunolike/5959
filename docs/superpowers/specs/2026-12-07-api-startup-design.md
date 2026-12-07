# 무료 API 기동 시간 개선

상태: 사용자 요청에 따라 기존 018의 무료 구성과 JVM 실행을 유지해 구현한다.

## 문제와 근거

018 research R1에서 Render 기동은 AOT 캐시를 써도 249~257초였다. 빈 생성,
Hibernate 초기화와 모듈 검사가 CPU를 나눠 쓴다. 2026-12-07 Vercel CLI에서는
첫 화면 0.30초, liveness 0.41초였고, 피드의 업스트림 타임아웃이 2건 확인됐다.
Vercel의 콜드 요청 첫 응답 최댓값은 1.12초였다. Render의 상세 병목은 이번
측정과 별개이므로 웹 지표로 JVM의 절감 시간을 추정하지 않는다.

## 접근과 범위

- 운영 기동의 중복 Modulith 검사를 생략하는 안을 우선 비교한다. CI의
  `ModularityTests`와 개발 프로필의 검증은 유지한다. 런타임 모듈 메타데이터와
  JDBC 이벤트 전달 기능은 제거하지 않는다.
- 같은 이미지, 같은 CPU와 512MiB 한도, 동일하게 초기화한 로컬 PostgreSQL에서
  검사를 켠 경우와 끈 경우를 번갈아 비교한다. 운영 비밀값과 데이터는 쓰지 않는다.
- JVM 초기화 전체를 뒤로 미루는 전역 lazy 초기화는 쓰지 않는다. 첫 요청 지연과
  설정 오류를 사용자에게 넘길 수 있다. 유료 플랜과 네이티브 전환은 별도 범위다.
- 운영 배포와 재시작은 이번 로컬 개선의 범위가 아니다.

## 수용 기준

- START-AC1: prod에서 모듈 경계 중복 검증은 기본으로 실행하지 않는다.
  개발의 기본 검증과 CI의 `modules.verify()`는 유지하며 환경변수로 다시 켤 수 있다.
- START-AC2: liveness 200 및 첫 공개 피드의 정상 응답까지 각각 측정한다.
  헬스가 200이지만 JSON status가 UP이 아니거나 피드가 정상이 아니면 실패다.
- START-AC3: 비교를 최소 3쌍 반복해 각 실행과 중앙값을 기록한다. 실패와 시간
  초과는 성공 표본에서 조용히 제외하지 않고 측정 자체를 실패로 끝낸다.
- START-AC4: 측정 도구는 자체 생성한 컨테이너와 네트워크만 정리하고, 프로세스
  종료나 예외에도 정리한다. 측정 결과에는 비밀값이나 글 본문을 넣지 않는다.
- START-AC5: 개선 뒤 기존 모듈 경계, 헬스의 DB 비접근, 이벤트 처리 검증이 통과한다.
  최종 JAR로 측정하고, 로컬 수치를 실제 Render 기동 시간으로 표현하지 않는다.

## 변경 대상

`apps/api/src/main/resources/application-prod.yml`, `apps/api/AGENTS.md`, `apps/api/Dockerfile`,
`infra/render/scripts/benchmark-startup.py`, `infra/render/README.md`,
`infra/render/tests/test_benchmark_startup.py`, `.github/workflows/release.yml`,
`.github/workflows/ci.yml`, `infra/render/scripts/build-image.sh`,
`specs/018-free-infra/research.md`.
Release도 패키징할 소스의 ModularityTests를 실행한다. 추가 최적화는 측정으로
근거가 확인된 경우에만 포함한다.

PR CI에서 확인된 이미지 실행 문제도 배포 전에 고친다. 원격 ADD로 받은 OTel
JAR가 root 전용 0600으로 남아 비루트 app 사용자가 읽지 못했고, JVM 에이전트
로딩이 실패했다. Dockerfile에서 읽기 권한을 명시하고 CI가 app 사용자로 먼저
읽기를 확인한다. 기대 동작은 기존 OTel 포함 이미지의 정상 기동이며 운영의
OTel 활성화 설정은 바꾸지 않는다.

## 조사 중 확인한 패키징 조건

`ModularityTests`의 Documenter가 `build/resources/main`에 메타데이터를 생성한다.
깨끗한 `build`에서는 bootJar가 test보다 먼저 실행되므로 이전 빌드 산출물의
존재에 기대면 안 된다. CI와 Release에서 모듈 테스트를 먼저 완료하고 별도
Gradle 호출로 `bootJar --rerun`을 실행한다. Documenter의 파일 쓰기는 Gradle의
생성 출력 추적 밖이어서 같은 데몬에서는 보통 bootJar가 UP-TO-DATE로 생략될 수
있다. 전체 의존 작업 대신 JAR 작업만 강제로 다시 실행한다.
이미지 스크립트와 CI는 JAR의 메타데이터가 빠지면
실패시킨다. 로컬 측정과 실제 배포 모두 같은 패키징 조건을 지킨다.
