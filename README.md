# Enterprise AI Hub — 온프레미스 로컬 LLM 기반 AI Agent 플랫폼

외부 상용 LLM API 없이 Linux GPU 서버(**RTX 5080 16GB**)에서 **로컬 LLM(vLLM)**, **한국어 하이브리드 검색(OpenSearch Nori + RRF + Cross-Encoder)**, **Agentic RAG(LangGraph CRAG + Self-Check)**, **이벤트/워크플로우 오케스트레이션(Kafka · Temporal · Airflow)**, **보안 인증·감사 체계**, **Next.js 포털 UI**까지 End-to-End로 구축한 공공기관·엔터프라이즈 표준 AI Agent 시스템입니다.

---

## 1. 시스템 아키텍처

```mermaid
flowchart LR
    UI["Next.js 포털 UI (:3000)\n채팅 · 업로드/승인 · LLMOps · 감사로그"]
    API["FastAPI Agent Server (:8100)\nArgon2id Auth · RBAC · PII Masking · SSE"]
    LG["LangGraph Agent\nCRAG · Self-Check · Multi-turn"]
    VLLM["vLLM Local LLM (:8001)\nQwen2.5-14B-Instruct-AWQ"]
    OS["OpenSearch 2.19 (:9200)\nNori + HNSW kNN + Native RRF"]
    KAFKA["Apache Kafka KRaft (:9092)\ndoc.ingestion.events / agent.audit.logs"]
    TEMP["Temporal Server (:7233 / UI :8233)\n파싱 · 대외비 승인(Signal) · 진행률(Query)"]
    AUDIT["Audit Consumer\n비동기 감사 로그 적재"]
    PG["PostgreSQL 16 (:5432)\nAuth · Checkpointer · Docs · Audit · Mart"]
    AF["Apache Airflow 3.4 (:8081)\n일간 P95 마트 · 실패 큐 · 회귀 평가"]

    UI -->|"HTTPS/REST + SSE Token Stream"| API
    API --> LG
    LG --> VLLM
    LG -->|"Pre-filter ACL + Rerank"| OS
    LG -->|"Checkpointer"| PG
    API -->|"업로드 이벤트"| KAFKA
    API -->|"비동기 감사 로그"| KAFKA
    KAFKA --> TEMP
    TEMP -->|"임베딩 · 색인 / Saga 롤백"| OS
    TEMP --> PG
    KAFKA --> AUDIT
    AUDIT --> PG
    AF -->|"일간 집계 · Backfill"| PG
    AF -.->|"골든 회귀 평가"| API
```

---

## 2. 핵심 기술 스택 & 아키텍처 의사결정

| 계층 | 선택 기술 | 선정 근거 (Trade-off) |
| :--- | :--- | :--- |
| **로컬 LLM 서빙** | **vLLM** (`Qwen2.5-14B-Instruct-AWQ`) | Ollama 대비 PagedAttention · Continuous Batching으로 동시 질의 처리량 우수. `--served-model-name local-llm` 별칭으로 모델 교체 시 백엔드 코드 무수정. |
| **검색 / 리랭킹** | **OpenSearch 2.19** + `BGE-M3` + `bge-reranker-v2-m3` | 공공기관 표준 오픈소스(Apache 2.0)로 **한국어 `analysis-nori`(`mixed`)**와 **네이티브 RRF Search Pipeline**을 무료 사용. `BaseRetriever` 추상화로 Qdrant/Milvus 확장 가능. |
| **단일 GPU 격리** | vLLM(GPU 85%) / Embed·Rerank(CPU) | 16GB VRAM 경합(OOM)을 원천 차단하기 위해 임베딩·리랭커는 `device="cpu"`로 분리(60GB RAM 활용). |
| **AI Agent 추론** | **LangGraph** + `PostgresSaver` | 일직선 Chain 대신 **CRAG 문서 적합성 검증(재검색 루프)** + **Self-Check 환각 검증(재생성 루프)** + 멀티턴 기억 영속화. |
| **이벤트 버스** | **Apache Kafka (KRaft)** | ZooKeeper 없는 경량 브로커. 문서 업로드(Producer)와 무거운 색인 워커(Consumer)를 분리하고, **보안 감사 로그를 채팅 응답 지연 없이 비동기 적재**. |
| **서비스 워크플로우** | **Temporal** | 문서별 실시간 트리거, 대외비 **보안 담당자 승인 대기(`Signal`)**, 실시간 진행률 조회(`Query`), 장애 시 **Saga 보상 롤백**, 멱등 Workflow ID 보장. |
| **배치 / LLMOps** | **Apache Airflow 3.4** | 날짜 파티션(`ds`) 기준 일간 **P95 지연시간·환각률 마트(`ON CONFLICT` Backfill 멱등성)**, 실패 질의 자동 추출, 골든 회귀 평가. |
| **백엔드 & 프론트** | **FastAPI** + **Next.js 16 (React 19)** | `fetch` + `ReadableStream` 기반 SSE 토큰 스트리밍, `react-markdown` + `remark-gfm`(XSS 방지, `rehype-raw` 미사용), 네이티브 `<dialog>` 승인 모달. |

> **왜 Kafka · Temporal · Airflow를 모두 분리했는가?**
> - **Kafka**: 다중 소스 이벤트 버퍼링 및 비동기 감사 로그 적재(디커플링)
> - **Temporal**: 개별 문서 1건의 상태 보존 실행, 사람 승인(`Signal`), 진행률(`Query`), 보상 트랜잭션(Saga)
> - **Airflow**: 날짜(`ds`) 단위 대량 로그 집계(P95/환각률 마트), 실패 질의 추출, 과거 일자 Backfill

---

## 3. 보안 설계 & 구현 내역

- **실제 회원가입 · 로그인 · 세션 관리**: `Argon2id` 비밀번호 해싱(`argon2-cffi`), 랜덤 세션 토큰 SHA-256 해시 DB 저장, `HttpOnly` 쿠키(8시간 만료), 로그아웃 시 전체 세션 폐기
- **CSRF 3중 검증**: Double-Submit 쿠키(`agent_csrf`) + `X-CSRF-Token` 헤더 + DB 저장 토큰 상수시간 비교(`secrets.compare_digest`)
- **서버측 RBAC & IDOR 방어**: 클라이언트 권한 파라미터를 무시하고 서버 세션에서 계산한 `allowed_departments`(`admin`/`policy`/`hr`)와 `allowed_security_levels`(`public`/`internal`/`confidential`)를 **OpenSearch Pre-filter**와 **승인 API(`403`)**에 강제 적용
- **한국어 공문서 `.hwpx` 안전 파서** (`packages/rag_core/chunker.py`):
  - OWPML ZIP/XML 문단·표(`tbl`/`tr`/`tc`)를 Markdown 표로 구조 보존 추출
  - **Zip Slip**(경로 순회 차단), **Zip Bomb**(20MB 제한), **XXE/DTD**(`defusedxml`) 3중 방어
- **업로드 보안 & HTTP 헤더**: 확장자 화이트리스트(`.pdf`, `.docx`, `.hwpx`, `.md`, `.txt`), 10MB 제한, 매직 바이트 시그니처 검증, UUID 접두어 저장 및 경로 경계 검증(`is_relative_to`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`
- **한국어 PII 마스킹 가드레일**: 주민등록번호·휴대폰번호·이메일 자동 마스킹 (조사 결합 대응)

---

## 4. 핵심 트러블슈팅 & 성능 개선 기록

1. **RTX 5080 (16GB VRAM) OOM 방지 및 2-Stage Retrieval 순위 역전**
   - `Qwen2.5-14B-AWQ` + `--max-model-len 8192` + `--gpu-memory-utilization 0.85` 튜닝 및 임베딩/리랭커 CPU 분리
   - OpenSearch RRF 동점(`0.0323`) 후보에 `bge-reranker-v2-m3`를 적용해 핵심 근거 청크를 1위(`0.9941`)로 재정렬
2. **Qwen2.5 로컬 모델의 중국어 혼입(Language Leakage) 2중 방어**
   - 질의 재작성 시 중국어 토큰(`是什么？`) 및 전각 기호(`（）：`) 혼입 현상을 Few-Shot 프롬프트 + 유니코드 정규식 가드레일로 제거 → 리랭킹 신뢰도 `0.999` 달성
3. **한국어 조사 결합 PII 정규식 누락 수정**
   - `010-9876-5432인데`처럼 숫자와 한글 조사가 붙으면 `\b` 단어 경계가 동작하지 않는 문제를 발견해 부정 전후방 탐색(`(?<!\d)...(?!\d)`)으로 보완
4. **`audit_logs` 데이터 기반 초단문 질의(Query Drift) 튜닝**
   - `"휴가일수"` 질의 실패를 PostgreSQL `audit_logs`에서 진단(과잉 질의 재작성 + LLM False Negative) → 1차 단일턴 원본 질의 Fast-Path + 3구간 Rerank 임계치(`<0.05` 탈락 / `0.05~0.40` LLM 검증 / `≥0.40` 즉시 통과) 적용으로 해결 및 응답 지연 단축
5. **Apache Kafka 3.9.0 KRaft 리스너 검증 버그(`KAFKA-18281`) 및 Next.js 16 CORS/Prerender 해결**
   - `CONTROLLER://0.0.0.0:9093` → `CONTROLLER://kafka:9093` 수정으로 기동 실패 해결
   - `Date.now()` 초기값을 `useEffect`로 이동하고, `getApiBase()` 동적 호스트 평가 및 CORS 허용 오리진 설정

---

## 5. 디렉토리 구조

```text
├── packages/rag_core/            # 공용 검색·파싱 코어 (BaseRetriever, OpenSearch, HWPX 안전 파서, BGE-M3, Reranker)
├── services/
│   ├── agent-api/                # FastAPI + LangGraph 실시간 스트리밍 API + Argon2id Auth/RBAC/PII 가드레일
│   ├── ingestion-worker/         # Kafka Consumer + Temporal Worker (파싱 · 승인 대기 Signal · Saga 롤백)
│   └── audit-consumer/           # Kafka -> PostgreSQL 비동기 보안 감사 로그 적재 워커
├── pipelines/airflow/dags/       # Airflow 일간 LLMOps 마트 (P95 집계, 실패 큐, 골든 회귀 평가)
├── frontend/                     # Next.js 16 + React 19 + Tailwind CSS v4 엔터프라이즈 포털 UI
├── infra/                        # Docker Compose (vLLM, OpenSearch+Nori, PostgreSQL, Kafka, Temporal, Airflow)
├── data/sample_docs/             # 공공기관 샘플 문서 (admin / policy / hr)
├── docs/                         # 업로드 테스트 샘플 문서
└── scripts/                      # Agent / Ingestion 통합 테스트 스크립트
```

---

## 6. 실행 방법 (Quickstart)

### 1) 환경변수 & 인프라 기동
```bash
cp .env.example .env
docker compose -f infra/docker-compose.yml up -d
```

### 2) Python 환경 및 패키지 설치
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
pip install -e . --no-deps
```

### 3) 백엔드 3개 서비스 기동 (별도 터미널)
```bash
# Ingestion Worker (Kafka -> Temporal)
PYTHONPATH=.:services/ingestion-worker python3 -m app.main

# Audit Consumer (Kafka -> PostgreSQL)
PYTHONPATH=.:services/audit-consumer python3 -m app.main

# Agent API (:8100)
PYTHONPATH=.:services/agent-api uvicorn app.main:app --host 0.0.0.0 --port 8100
```

### 4) 프론트엔드 포털 기동 (`:3000`)
```bash
cd frontend
npm install
npm run dev
```

### 접속 주소
- **사용자 포털 UI**: `http://localhost:3000`
- **Agent API Docs**: `http://localhost:8100/docs`
- **Temporal Web UI**: `http://localhost:8233`
- **Airflow Web UI**: `http://localhost:8081`
- **OpenSearch API**: `http://localhost:9200`

---

## 7. 화면 스크린샷 (추가 예정)
`docs/screenshots/` 폴더에 아래 5장을 저장한 뒤 연결하면 포트폴리오 가독성이 극대화됩니다.
- `01_auth.png` — 로그인 / 회원가입 화면
- `02_chat_streaming.png` — 실시간 토큰 스트리밍 + GFM 표 + 출처 원문 뷰어
- `03_docs_approval.png` — `.hwpx` 업로드 + 대외비 승인 모달 + 실시간 진행률 바
- `04_temporal_ui.png` — Temporal 워크플로우 실행 타임라인 (`Signal` / `Completed`)
- `05_llmops_audit.png` — Airflow LLMOps 대시보드 & 보안 감사 로그

> **Production Notes**: 로컬 실행 데모 환경이므로 실운영 배포 시 HTTPS(`COOKIE_SECURE=true`, `__Host-` 쿠키 접두사), 사내 SSO/OAuth2/MFA 연동, API Rate Limiting, 업로드 백신 스캔/CDR 적용을 권장합니다.
