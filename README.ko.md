# agent-pr-loop

![version](https://img.shields.io/badge/version-v1.0.1-126555) ![runtime](https://img.shields.io/badge/Node.js-22%2B-354858) ![dependencies](https://img.shields.io/badge/runtime_dependencies-0-126555) ![license](https://img.shields.io/badge/license-MIT-354858)

**PR을 리뷰하고, 정해진 예산 안에서만 수정하고, 판정을 받은 커밋만 스쿼시 머지해.** [English](README.md)

Unofficial community tool; not affiliated with GitHub or Linear.

리뷰가 끝난 직후 누군가 커밋을 하나 더 올리면 초록불의 의미가 달라져. 이 도구는 head와 base SHA, 리뷰 정책 버전을 댓글 하나에 저장해. 머지 직전에 판정을 다시 읽고 GitHub에도 예상 head를 넘겨. 브랜치 보호가 없는 저장소에서도 마지막 순간에 head가 달라지면 머지가 거절돼. 수정 시도 횟수는 새 커밋에도 이어져.

```mermaid
flowchart TD
    A[Review head + base] --> B{P0 or failed CI?}
    B -->|Yes| C[Fix within budget]
    C -->|New head| A
    C -->|Repeat or cap| H[Human review]
    B -->|No| D[Gate merge]
    D -->|Clean + matching SHA| E[Squash and verify]
    D -->|Conflict or failed merge| F[Recover]
    F -->|Rebased| A
    F -->|Retry| D
    F -->|Unknown| G[Wait for event]
    F -->|Exhausted| H
```

## 브랜치 보호 없이도 head를 고정할 수 있는 이유

리뷰한 커밋 A가 통과한 뒤 누군가 B를 올리면 마지막 조회 결과도 낡을 수 있어. `--match-head-commit`에 A를 넘기면 GitHub가 요청을 처리할 때 head가 B인 머지를 거절해. 이 조건은 무료 저장소에서도 해당 요청에 적용돼. 다른 사용자의 직접 푸시나 별도 머지, 마지막 순간의 base·라벨·검사 변경까지 막으려면 저장소 규칙이 필요해.

## 저장소 구조 한눈에

| 파일 | 역할 |
| --- | --- |
| [cli.mjs](cli.mjs) | 인자와 종료 코드 |
| [loop.mjs](lib/loop.mjs) | 댓글 재사용과 시도 예약 |
| [policy.mjs](lib/policy.mjs) | 판정과 복구 결정 |
| [github.mjs](lib/github.mjs) | 원격 조회, 조건부 머지와 영수증 |
| [provider.mjs](lib/provider.mjs) | 명령과 HTTP 리뷰어 |
| [safety.mjs](lib/safety.mjs) · [repair.mjs](lib/repair.mjs) | 민감값 검사, 변경 예산과 게시 |

## 설계 불변식

- 지정한 봇의 마커 댓글 하나만 신뢰해. 중복이면 멈춰.
- head·base·버전이 일치해야 판정을 재사용해. 머지 전 PR·CI·댓글을 다시 읽어.
- 수정기는 PR에서 이미 변경한 허용 파일만 고쳐. 푸시 전에 횟수를 차감해.
- 수정 실패나 예산 소진 시 차단 라벨을 요청해. CI 대기와 중복 사유는 보류해.

## 빠른 시작

Node.js 22 이상에서 프로젝트 루트로 이동해 실행해. 로컬 데모와 테스트는 설치, 인증, 네트워크가 필요 없어.

```sh
npm run demo
npm test
node cli.mjs scan fixtures/change.diff
```

[샘플 변경](fixtures/change.diff)은 두 배를 계산하는 함수에서 곱셈을 덧셈으로 바꿔. 입력이 3이면 6을 기대하는데 5가 나와. 데모는 이 결함을 P0으로 잡고 댓글과 머지 보류 사유를 출력해. [기대 출력](fixtures/expected.txt)과 한 글자라도 다르면 실패해.

### 실제 검증 증거

```text
$ npm run demo

> agent-pr-loop@1.0.1 demo
> node cli.mjs demo

Review · math.js
Sticky preview
<!-- agent-pr-loop:review -->
<!-- head=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb base=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa version=v1.0.0 -->
<!-- verdict:p0=1 p1=0 p2=0 -->
- P0 math.js:1 double(3) returns 5 instead of 6
Gate · HOLD (p0)
```

```text
$ npm test | tail -9 | sed '/duration_ms/d'
1..61
# tests 61
# suites 0
# pass 61
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

```sh
$ find . -name '*.mjs' -print0 | xargs -0 -n1 node --check
$ echo $?
0
```

## 첫 PR 연결하기

인증된 `gh`와 신뢰할 수 있는 체크아웃을 준비해. [예제 설정](examples/review.json)에서 댓글을 쓸 봇 계정과 실제 필수 검사 이름을 지정해. 아래 저장소 이름과 PR 번호는 자기 걸로 바꿔.

```sh
node cli.mjs review octo-org/demo 7 examples/review.json
node cli.mjs verify octo-org/demo 7 examples/review.json
```

첫 명령은 실제 PR에 댓글을 남겨. 두 번째 명령은 읽기 전용이고 보류일 때 종료 코드 1을 돌려줘. [예제 리뷰어](examples/debugger.mjs)는 한 줄짜리 debugger 문만 찾으니까 댓글 연동 확인에 써. 자동화하려면 [설치 절차](docs/configuration.md)에 따라 [리뷰 워크플로](examples/workflows/review.yml)를 복사해.

실제 리뷰어로 교체한 뒤 전체 루프는 `node cli.mjs run OWNER/REPO PR CONFIG HEAD`로 실행해. HEAD에 이벤트가 본 40자리 SHA를 넣고 PR 하나에 작업 하나씩 직렬로 돌려. 이 명령은 조건을 만족하면 실제 머지까지 해. 수정 푸시 후에는 이번 실행을 끝내고 새 head의 리뷰와 CI를 기다려. `fix`는 수정, `merge`는 머지, `recover`는 복구와 게이트 재시도, `audit`은 머지 기록 대조에 써. [명령별 효과와 종료 코드](docs/configuration.md)

## 장애와 루프 방지

| 상황 | 감지 | 조치 | 종료 조건 |
| --- | --- | --- | --- |
| 과거 리뷰 | head·base·버전 불일치 | 같은 댓글에서 다시 리뷰 | 최신 판정 저장 |
| 머지 직전 푸시 | 재조회와 `--match-head-commit` | 옛 SHA 머지 거절 | 새 head 검증 |
| 치명 지적·검사 실패 | P0 수 또는 실패한 검사 이름 | 수정 전에 사유와 횟수 저장 | 푸시 후 재검증 |
| 같은 실패 반복 | 이전 시도와 같은 사유 | 동일 수정 생략 | 다른 사유와 남은 예산 |
| 예산 소진·수정 실패 | 횟수·라벨·검증 오류 | `auto-merge-blocked` 부착 | 관리자가 원인 확인 후 해제 |
| CI 누락·병합 가능 여부 미상 | 필수 검사 부재·대기·unknown | 보류 | 검사 성공과 병합 가능 상태 |
| 민감값·불완전한 diff | 추가 줄 검사·패치 수 대조·분량 초과 | 자동 머지 보류 | 전체 검토 또는 수동 처리 |
| 위험 파일 | 보호 경로 일치 | 사람의 `auto-merge-override` 요구 | 나머지 게이트도 통과 |
| 충돌·장기 방치 | 충돌 상태·복구 횟수·선택한 유휴 일수 | 수동 처리 또는 설정에 따라 리베이스·종료 | 새 head·한도 도달·종료 |

초안이나 `hold`, `wip`, `do-not-merge`, `no-auto-merge`, `auto-merge-blocked` 라벨이 있는 PR은 명시적인 리뷰만 허용해. P1과 P2는 참고용이야. 사람의 override는 위험 경로에 대한 머지 판단에만 적용돼. P0·CI·수정 금지 규칙은 계속 적용해.

## 공개 사례

- [인증 경고가 섞인 제공자 시간 초과](docs/providers.md#example-command-timeout-with-an-auth-warning)에서는 제공자 출력을 드러내지 않고 실패 코드로 점검할 곳을 좁혀.

## 설정과 플러그인

| 입력 | 의미 |
| --- | --- |
| `bot`, `checks`, `version` | 신뢰할 댓글 작성자, 필수 검사 이름 배열, 리뷰 버전. 정책이나 프롬프트를 바꾸면 버전을 올려. |
| `reviewer`, `fixer`, `tests` | 실행 파일과 인자 배열. 수정하려면 같은 저장소의 브랜치와 격리 테스트 실행기가 필요해. |
| `url`, `model`, `verify` | 직접 고른 HTTPS 채팅 완성 API, 모델, 선택적 2차 검증 |
| `GH_TOKEN`, `LOOP_KEY` | GitHub 인증과 선택적 제공자 인증에 쓰는 환경변수 |
| `maxFixes`, `maxCycles`, `staleDays`, `rebase`, `audit` | 기본 수정 2회, 복구 3회. 자동 종료·리베이스는 기본 꺼짐. 감사 기록은 디렉터리 지정 시 생성해. |

명령형 리뷰어는 표준 입력에서 JSON 하나를 읽고 표준 출력으로 JSON 하나를 반환해. 지적이 없으면 `{"findings":[]}`를, 지적이 있으면 각 항목에 level·path·line·message를 넣어. 수정기는 `edits`에 대상 파일 전체를 반환해. HTTP 방식은 시스템 지시와 JSON 본문을 채팅 메시지로 전송해. [플러그인 규격](docs/providers.md) · [설정과 권한](docs/configuration.md)

## 보안과 운영

- PR에서 이미 변경한 일반 파일만 수정해. 워크플로, 락파일, 배포 설정, 시크릿 경로는 제외해. 기본 한도는 파일 3개, 파일당 64,000바이트, 추가와 삭제를 합쳐 80줄이야.
- 추가된 줄과 스테이징한 변경을 검사해. diff 예산은 파일별로 나눠. P0·P1의 위치, 선언, 런타임 API 주장은 현재 head와 실행 환경으로 대조해. 스캐너와 모델 모두 오탐과 누락이 있어.
- 커밋 전 자바스크립트 문법과 JSON을 검사하고 지정한 테스트를 실행해. 외부 PR의 코드는 자격 증명 없는 격리 환경에서만 테스트해. 권한이 있는 잡은 신뢰하는 기준 브랜치에서 도구와 설정을 읽어야 해.
- 봇 댓글과 라벨 수정 권한, CI 생산자를 제한해. head를 고정해도 마지막 조회 후 base와 라벨은 바뀔 수 있어. 더 강한 통제가 필요하면 서버 규칙을 함께 써. [게이트와 감사 기록](docs/architecture.md)

## 검증 범위

Node 22에서 로컬 테스트와 데모를 실행했어. REST 응답, 푸시, HTTP 제공자는 테스트 대역으로 검증했어. v1.0.0 커밋에서 GitHub 호스팅 Actions의 Node 22·24 매트릭스 CI가 모두 통과했어. 실제 GitHub API 연동, PR 푸시·리베이스·머지·브랜치 삭제, 유료 모델 호출, Mermaid 렌더링은 미검증이야. 이 도구는 브랜치 삭제를 요청하지 않아. 머지 큐, 별도 호스팅 환경, 분산 잠금, 격리 환경 구축은 운영자가 맡아. 패치 누락·파일명 변경·지원 범위 밖의 경로는 사람이 검토해야 해.

[MIT](LICENSE) · [변경 기록](CHANGELOG.md)
