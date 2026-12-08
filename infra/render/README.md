# Render와 Neon 운영 (018)

API는 Render 무료 웹 서비스 한 대(싱가포르, 메모리 512MB, CPU 0.1개)에서, DB는 Neon 무료(싱가포르)에서 돈다. 웹은 Vercel 프로젝트 `ogu-web`이다(2026-11-11부터. 그 전에는 Cloud Run). 웹이 부르는 API 주소는 Vercel 운영 환경 변수 `API_ORIGIN`이다. 설계와 측정값은 [018 research](../../specs/018-free-infra/research.md)에 있다.

## 1. 계정 준비

| 서비스 | 할 일 | 값을 넣을 곳 |
|---|---|---|
| Neon | 프로젝트 `ogu`를 AWS Singapore(ap-southeast-1)에 만든다. Postgres 17, DB `ogu`, 역할 `ogu`. 처음 한 번 `CREATE EXTENSION IF NOT EXISTS vector;`를 돌린다 | Render env `DB_URL`, `DB_USERNAME`, `DB_PASSWORD` |
| Render | 작업 공간 하나에 [`render.yaml`](../../render.yaml) Blueprint로 서비스 `ogu-api`를 만든다. 리전은 만든 뒤 바꿀 수 없다 | GitHub Secrets `RENDER_API_KEY`, `RENDER_SERVICE_ID` |
| cron-job.org | 작업 하나(아래 3절) | - |
| Resend(메일을 켤 때만) | 보내는 도메인을 인증한다 | Render env `MAIL_FROM`, `MAIL_SMTP_PASSWORD` |

### Neon 연결 주소

Neon 콘솔의 Connect에서 **Pooled connection을 끄고** 나오는 직접 연결 주소(호스트에 `-pooler`가 없는 것)를 쓴다. 연결 풀은 API의 Hikari가 맡는다(research R2).

```
DB_URL=jdbc:postgresql://<호스트>/ogu?sslmode=require
DB_USERNAME=ogu
DB_PASSWORD=<Neon이 준 비밀번호>
```

### Render 환경 변수

`render.yaml`에서 `sync: false`인 값은 Blueprint를 처음 만들 때 대시보드가 묻는다. 나중에 바꾸려면 서비스의 Environment에서 고치고 저장한다. 저장하면 다시 배포된다.

- `OGU_WEB_ORIGIN`, `OGU_SSE_ALLOWED_ORIGINS`: 웹 주소(`https://new.5959.site`).
- `OAUTH_ALLOWED_REDIRECT_URIS`: 웹의 카카오, 구글 콜백 주소. 웹 주소가 그대로라 바뀌지 않는다.
- `JWT_SECRET`, `OGU_BFF_KEY`, `GOOGLE_*`, `KAKAO_*`, `AI_*`: 옛 VM의 값을 그대로 옮긴다. `OGU_BFF_KEY`는 웹의 `BFF_API_KEY`와 같아야 한다. `JWT_SECRET`을 바꾸면 모든 회원이 다시 로그인한다.
- 리허설 동안은 `AI_COMPANION_ENABLED`, `AI_COMPANION_POSTING_ENABLED`, `MAIL_ENABLED`를 `false`로 둔다. 리허설 DB에 AI 친구의 글이 생기거나 AI 요금, 메일이 나가지 않게 하려는 것이다.

### GitHub Secrets

| 이름 | 값 |
|---|---|
| `RENDER_API_KEY` | Render의 Account Settings → API Keys에서 만든 키 |
| `RENDER_SERVICE_ID` | 서비스 주소의 `srv-...` |

## 2. 배포

Actions의 **Release** 워크플로를 손으로 실행한다([release.yml](../../.github/workflows/release.yml)).

1. release-please가 버전을 정한다.
2. [`scripts/build-image.sh`](scripts/build-image.sh)가 기동 캐시(AOT)를 담은 `linux/amd64` 이미지를 만든다. 캐시는 DB가 있어야 만들어져서 빈 Postgres를 잠깐 띄워 학습한다. 학습 값은 모두 가짜다.
3. 이미지를 GHCR(`ghcr.io/hyunolike/5959-api`, 공개)에 버전과 `latest`로 올린다.
4. Render API로 그 이미지의 digest를 지정해 배포를 걸고, 배포가 `live`가 될 때까지 최대 15분 기다린다.

손으로 이미지를 만들 때는 이렇게 한다. 맥(arm64)에서 `linux/amd64`를 만들면 에뮬레이션이라 10분 넘게 걸린다.

```bash
cd apps/api
./gradlew test --tests com.ogu.ModularityTests
./gradlew bootJar --rerun
cd ../..
infra/render/scripts/build-image.sh ghcr.io/hyunolike/5959-api:<태그> linux/amd64
```

모듈 검사와 패키징은 별도 Gradle 호출로 실행한다. `ModularityTests`의 Documenter가
기동에 쓰는 모듈 메타데이터도 생성한다. 이미지 스크립트는 JAR에 그 파일이 없으면
중단한다. 기본 Docker 주소 풀이 가득 찬 로컬 환경에서는 비어 있는 대역을
`AOT_DOCKER_SUBNET=10.253.59.0/24`처럼 지정할 수 있다. 기존 네트워크는 지우지 않는다.

### 기동 시간 비교

운영 프로필은 모듈 경계의 중복 검사를 생략한다. CI와 Release는 같은 검사를 계속
수행한다. 문제가 의심되면 `SPRING_MODULITH_RUNTIME_VERIFICATION_ENABLED=true`로
기동 검사를 되살릴 수 있다. Flyway 마이그레이션과 Hibernate 스키마 검증은 유지한다.

```bash
python3 infra/render/scripts/benchmark-startup.py \
  --image ghcr.io/hyunolike/5959-api:<태그> \
  --runs 3 --cpus 1 --require-aot --output /tmp/ogu-startup/result.json
```

측정은 로컬에 매번 빈 Postgres를 만들고, 같은 이미지의 검증 켜기/끄기를 번갈아
실행한다. API는 512MiB로 제한한다. liveness가 UP인 시점과 첫 공개 피드의 정상
응답까지 걸린 시간을 각각 남긴다. 피드 실패를 재시도로 감추지 않는다. 결과 JSON과
각 실행의 API 로그를 출력 경로에 둔다. 오류나 SIGTERM에도 자체 자원을 정리한다.
Docker 주소 풀이 가득 차면 `--subnet <비어 있는 대역>`을 지정한다.
`--require-aot`는 캐시를 사용할 수 없으면 JVM 기동을 실패시킨다. 캐시가 없는
runtime 이미지를 비교할 때는 이 옵션을 뺀다.
실행 CPU 아키텍처와 CPU 제한이 Render와 다르면 절대 기동 시간은 비교하지 않는다.

2026-12-07 로컬 arm64 AOT 이미지(CPU 1개, 512MiB)에서 3쌍 비교한 중앙값이다.
기동부터 첫 공개 피드 정상 응답까지 41.312초 → 11.180초, 첫 피드 직후 메모리는
449.9MiB → 408.6MiB였다. 모든 실행에서 AOT 캐시 사용을 강제했다.
[원자료](../../specs/018-free-infra/benchmarks/2026-12-07-startup.json)와
[측정 조건](../../specs/018-free-infra/research.md)에 한계를 적었다.
운영은 아직 이 변경을 배포하지 않았으므로 아래 Render 실측값은 이전 수치다.

배포 동안 Render는 새 인스턴스가 뜰 때까지 옛 인스턴스로 요청을 받는다. 그래서 기동에 4분쯤 걸려도 회원에게 끊기지 않는다. 다만 두 인스턴스가 잠깐 함께 돌아, 그 사이 같은 회원이 양쪽에서 레이드를 공격하면 기여 일부가 빠질 수 있다(research R6).

## 3. 잠들지 않게 하기(cron-job.org)

Render 무료는 15분 동안 요청이 없으면 서비스를 재운다. 잠든 뒤 첫 요청은 깨어나기까지 약 5분을 기다린다(2026-11-12 측정 287초). 이것을 막으려고 밖에서 10분마다 부른다.

- 주소: `GET https://<render 주소>/actuator/health/liveness`
- 간격: 10분
- 알림: 실패와 복구 메일을 켠다(US2-AC5)

liveness는 DB를 보지 않는다(research R8). 그래서 이 요청은 서비스만 깨워 두고 Neon은 그대로 잠들 수 있다.

## 4. 백업(GitHub Actions)

[ops-daily.yml](../../.github/workflows/ops-daily.yml)이 매일 03:30(한국 시간)에 돈다.

- Neon을 `pg_dump -Fc`로 덤프하고 `gpg`(AES256)로 잠가 Actions 아티팩트 `neon-backup`으로 14일 둔다. 공개 저장소의 아티팩트는 로그인한 누구나 받을 수 있어 반드시 암호화한다.
- Neon 컴퓨트와 저장 사용량이 무료 한도의 70%를 넘으면 실패한다. 실패하면 GitHub이 메일을 보낸다.
- 손으로 실행할 때 `restore_drill`을 켜면 이번 백업을 풀어 빈 Postgres에 되살리고 테이블마다 행 수를 출력한다.

| 이름 | 종류 | 값 |
|---|---|---|
| `NEON_DIRECT_URL` | 비밀값 | Neon 직접 연결 주소(`postgresql://...`) |
| `NEON_API_KEY` | 비밀값 | 프로젝트 `ogu`에만 쓰는 Neon API 키 |
| `BACKUP_PASSPHRASE` | 비밀값 | 32자 이상. **잃으면 백업을 풀 수 없다.** 비밀번호 관리자에 따로 둔다 |
| `NEON_PROJECT_ID` | 변수 | `lucky-bonus-72541262` |

백업에서 되살리기:

```bash
gh run download <실행 id> -R hyunolike/5959 -n neon-backup
gpg --decrypt --output ogu.dump ogu-<날짜>.dump.gpg     # 암호를 묻는다
pg_restore --clean --if-exists --no-owner --no-privileges -d "<대상 DB 주소>" ogu.dump
```

## 5. 무료 플랜에서 알아 둘 것

| 항목 | 값 | 근거 |
|---|---|---|
| 기동 | 약 4분(229~259초). 기동 캐시를 써도 줄지 않는다 | research R1 |
| 메모리 | 50명이 30분 동안 공격할 때 411~442MB(한도 512MB) | research R1 |
| 레이드 공격 응답 | 50명이 1초마다 쉬지 않고 공격하면 p95 2.6초. 수는 맞다 | research R1 |
| 종료 대기 | `maxShutdownDelaySeconds`를 받지 않는다. 기본 30초 안에 레이드 기록을 쓰고 끝낸다 | `render blueprints validate` |
| 나가는 메일 포트 | 25, 465, 587이 막혀 Resend의 2587을 쓴다 | research R7 |
| OTel 에이전트 | 켜지 않는다. CPU 0.1개에서는 기동이 크게 늘어난다 | research R1 |

## 6. PWA 기기 알림(Web Push)

Web Push는 기본으로 꺼져 있다. 키가 없는 개발 및 테스트 환경에서도 API와 SSE는
기존처럼 기동한다. 운영에서 켤 때 아래 값을 Render API 서비스에 설정하고 재배포한다.

| 환경 변수 | 값 |
|---|---|
| `OGU_PUSH_ENABLED` | 활성화할 때 `true`, 기본 `false` |
| `OGU_PUSH_VAPID_PUBLIC_KEY` | P-256 비압축 공개 키의 base64url 값(65바이트) |
| `OGU_PUSH_VAPID_PRIVATE_KEY` | 비공개 scalar의 base64url 값(32바이트). 비밀 값으로 보관 |
| `OGU_PUSH_VAPID_SUBJECT` | 운영 연락처 `mailto:` 또는 HTTPS 주소. 예: `https://new.5959.site` |

활성화하면 시작 시 키의 길이, 곡선점과 키 쌍, 연락처 형식을 검증한다. 키나 구독
endpoint를 로그에 남기지 않는다. 브라우저로 전달하는 것은 공개 키뿐이다.
키 쌍은 한 번 만들고 배포 사이에 유지한다. 바꾸면 사용자가 알림 설정을 다시
켜서 새 공개 키로 등록해야 한다.

Node.js로 생성해 터미널 출력 없이 로컬 파일로 보관하는 예시다. 명령은 운영자가
직접 실행한다. 만들어진 파일은 저장소 밖에 두고 비밀번호 관리자에 옮긴 뒤 지운다.

```bash
node --input-type=module <<'JS'
import { createECDH } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const pair = createECDH('prime256v1');
pair.generateKeys();
const scalar = pair.getPrivateKey();
const privateKey = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
const values = {
  OGU_PUSH_VAPID_PUBLIC_KEY: pair.getPublicKey().toString('base64url'),
  OGU_PUSH_VAPID_PRIVATE_KEY: privateKey.toString('base64url'),
  OGU_PUSH_VAPID_SUBJECT: 'https://new.5959.site',
};
writeFileSync(join(homedir(), '.ogu-vapid.json'), JSON.stringify(values, null, 2), {
  mode: 0o600, flag: 'wx',
});
JS
```

회원은 온보딩 뒤 마이페이지의 기기 알림에서 직접 권한을 허용한다. iPhone과
iPad에서는 홈 화면에 설치한 PWA에서 켠다. 브라우저와 OS 정책에 따라 전달이
늦거나 생략될 수 있어 알림 목록이 원본이다. 로그아웃하거나 세션이 만료되면
전송 전 세션 확인으로 제외하며 해당 구독을 지운다. 회원별 구독은 최대 10개다.

API는 알려진 브라우저 푸시 서비스만 허용한다. 리다이렉트를 따르지 않고 연결은
3초, 요청은 5초 안에 끝낸다. 전송 TTL은 1시간이고 404/410 구독은 삭제한다.
개별 전송 실패는 다음 기기와 SSE를 막지 않으며 자동 재전송하지 않는다.
잠금 화면 문구는 ‘오구오구 / 새 알림이 도착했어요’로 고정한다.
