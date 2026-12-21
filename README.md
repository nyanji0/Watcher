# Windows 로컬 watcher

Node.js 22 이상을 권장한다. 추가 패키지 없이 PowerShell에서 실행하고 창을 켜 둔다.

```powershell
Set-Location C:\projekt\Watcher
node watcher.js
```

종료는 작업이 끝난 뒤 Ctrl+C로 한다. 선택 사항으로 Windows 작업 스케줄러에서 로그온할 때 `node.exe`를 인수 `C:\projekt\Watcher\watcher.js`로 실행하도록 등록한다.

### 작업 등록

실행 시 `queue.json`이 없으면 빈 배열로 생성한다. 최신 파일을 열어 배열 끝에 다음 예시처럼 항목을 추가하고 UTF-8로 저장한다. 실제 프로젝트 절대 경로와 프로젝트 기준 지시서 경로를 쓴다.

```json
[
  {
    "project": "C:\\projekt\\2.5d_VTT",
    "packet": "packets/xxx.md",
    "agent": "codex",
    "status": "pending"
  }
]
```

CLI에 파일 수정과 커밋을 요청하므로 신뢰하는 프로젝트와 지시서만 등록한다. 키는 넣지 않는다. 실행 중인 항목의 id와 상태를 유지하고, 오래 열어 둔 사본으로 덮어쓰지 않는다.

| agent | 실행 방식 |
| --- | --- |
| codex (생략 시 기본) | PATH의 codex.exe 우선, 없으면 Codex 앱 설치 경로 사용. 프로젝트에서 `codex exec` 실행 |
| claude | PATH의 claude.exe 또는 npm 설치본의 실행 파일로 `claude -p` 실행 |
| gemini | 연결 전까지 waiting_agent |
| ollama | 127.0.0.1:11434에 지시서 본문만 전달하고 `results/<id>.md`에 응답 저장. 코드 수정 없음 |

Codex와 Claude는 해당 CLI의 로그인 및 권한 설정을 사용한다. Ollama는 설치 목록의 첫 모델을 쓰며 실행 전에 PowerShell에서 `$env:OLLAMA_MODEL`에 설치된 모델의 전체 이름을 지정할 수 있다.

### 상태 확인

대기 중 3초마다 확인하고 배열 순서대로 한 번에 하나씩 실행한다. 두 번째 watcher 실행은 차단한다.

- `pending` 등록 대기, `running` 실행 중
- `done` CLI 종료 코드 0 또는 Ollama 응답 저장 완료. 커밋 여부는 출력과 프로젝트 Git 기록에서 확인한다.
- `failed` 실행 오류 또는 0 이외의 종료 코드
- `waiting_agent` 실행 파일, 서비스, 모델 또는 어댑터가 준비되지 않음

`startedAt`, `finishedAt`은 UTC이며 `output`에는 마지막 4,000자 또는 사유를 남긴다. 자동 재시도는 없다. 중단 후 running이 남으면 기존 프로세스와 작업 결과를 확인한 뒤 필요한 항목만 pending으로 변경한다.

새 도구는 watcher.js의 adapters에 함수를 추가한다. 함수는 (job, packet)을 받아 { status, output }을 반환한다. 테스트는 `node --test watcher.test.js`로 실행한다.
