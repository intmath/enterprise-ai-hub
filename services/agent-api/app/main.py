import json
import os
import re
import time
import unicodedata
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import psycopg
from aiokafka import AIOKafkaProducer
from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from langchain_core.messages import HumanMessage
from langgraph.checkpoint.postgres import PostgresSaver
from psycopg.errors import UniqueViolation
from psycopg_pool import ConnectionPool
from pydantic import BaseModel, Field
from starlette.concurrency import iterate_in_threadpool
from temporalio.client import Client as TemporalClient

from packages.rag_core.embedder import embed_query
from packages.rag_core.reranker import get_reranker
from .agent_graph import build_agent_graph
from .auth import (
    AuthenticatedUser,
    clear_auth_cookies,
    compute_permissions,
    create_user_session,
    get_current_user,
    hash_password,
    init_auth_tables,
    revoke_all_user_sessions,
    serialize_user,
    set_auth_cookies,
    verify_csrf,
    verify_password,
)
from .guardrails import mask_pii

DB_URI = os.getenv(
    "POSTGRES_URL",
    "postgresql://agent_user:agent_pass@localhost:5432/enterprise_agent",
)
KAFKA_BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "localhost:9092")
TEMPORAL_ADDR = os.getenv("TEMPORAL_ADDRESS", "localhost:7233")
UPLOAD_ROOT = Path(os.getenv("UPLOAD_ROOT", "data/uploads"))

ALLOWED_EXTENSIONS = {".pdf", ".docx", ".hwpx", ".md", ".txt"}
ALLOWED_DEPARTMENTS = {"admin", "policy", "hr"}
ALLOWED_ROLES = {"staff", "engineer", "security_admin"}
ALLOWED_SECURITY_LEVELS = {"public", "internal", "confidential"}
MAX_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB

# TODO(security): 실운영 배포 시 API Rate Limiting, 사내 IAM/SSO 기반 역할(role) 할당,
#                 업로드 문서 백신 스캔(ClamAV) 및 매크로 제거(CDR) 연동을 적용해야 합니다.


@dataclass
class ApprovalDecision:
    approved: bool
    reviewer: str
    reason: str = ""


class SignupRequest(BaseModel):
    username: str = Field(..., min_length=3, max_length=32, pattern=r"^[a-zA-Z0-9_.-]+$")
    display_name: str = Field(..., min_length=1, max_length=40)
    password: str = Field(..., min_length=8, max_length=128)
    department: Literal["admin", "policy", "hr"] = "admin"
    # TODO(security): 실운영에서는 회원가입 시 기본 'staff'로 고정하고, 상위 권한은 관리자 승인으로 부여해야 합니다.
    role: Literal["staff", "engineer", "security_admin"] = "staff"


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=32)
    password: str = Field(..., min_length=1, max_length=128)


class ChatRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=4000)
    thread_id: str = Field(default_factory=lambda: f"sess-{uuid.uuid4().hex[:8]}", max_length=128)
    enable_thinking: bool = False


class ApproveRequest(BaseModel):
    approved: bool
    reason: str = Field(default="", max_length=500)


class FeedbackRequest(BaseModel):
    message_id: int | None = None
    thread_id: str = Field(..., min_length=1, max_length=128)
    rating: Literal[-1, 1]
    comment: str = Field(default="", max_length=500)


app_state: dict = {}


def init_portal_tables() -> None:
    """대화 세션, 메시지, 사용자 피드백 영속 테이블을 멱등하게 생성합니다."""
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS chat_sessions (
                thread_id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                department TEXT NOT NULL,
                title TEXT NOT NULL,
                created_at TIMESTAMPTZ DEFAULT NOW(),
                updated_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS chat_messages (
                id SERIAL PRIMARY KEY,
                thread_id TEXT NOT NULL REFERENCES chat_sessions(thread_id) ON DELETE CASCADE,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                pii_masked BOOLEAN DEFAULT FALSE,
                citations JSONB DEFAULT '[]'::jsonb,
                trace_steps JSONB DEFAULT '[]'::jsonb,
                hallucination_passed BOOLEAN DEFAULT TRUE,
                latency_ms INTEGER DEFAULT 0,
                created_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS answer_feedback (
                id SERIAL PRIMARY KEY,
                message_id INTEGER REFERENCES chat_messages(id) ON DELETE SET NULL,
                thread_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                rating SMALLINT NOT NULL CHECK (rating IN (-1, 1)),
                comment TEXT DEFAULT '',
                created_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_chat_messages_thread
                ON chat_messages (thread_id, id);
            CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_updated
                ON chat_sessions (user_id, updated_at DESC);
        """)


def _sanitize_filename(raw_name: str) -> str:
    base = unicodedata.normalize("NFC", Path(raw_name.replace("\\", "/")).name)
    cleaned = re.sub(r"[^가-힣a-zA-Z0-9._\-\s()]", "_", base)
    cleaned = re.sub(r"_{2,}", "_", cleaned).strip()
    return cleaned or "document.txt"


def _validate_file_content(ext: str, content: bytes) -> None:
    if len(content) == 0:
        raise HTTPException(status_code=400, detail="빈 파일은 업로드할 수 없습니다.")
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="파일 크기는 최대 10MB까지 허용됩니다.")
    if ext == ".pdf" and not content.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="유효한 PDF 파일 시그니처가 아닙니다.")
    if ext in {".docx", ".hwpx"} and not content.startswith(b"PK\x03\x04"):
        raise HTTPException(status_code=400, detail=f"유효한 {ext} 문서(ZIP 컨테이너)가 아닙니다.")
    if ext in {".md", ".txt"}:
        try:
            content.decode("utf-8")
        except UnicodeDecodeError:
            raise HTTPException(status_code=400, detail="텍스트 문서는 UTF-8 인코딩이어야 합니다.")


def _persist_chat_turn(
    thread_id: str,
    user_id: str,
    department: str,
    masked_query: str,
    pii_masked: bool,
    answer: str,
    citations: list[dict],
    trace_steps: list[str],
    hallucination_passed: bool,
    latency_ms: int,
) -> int | None:
    title = masked_query.replace("\n", " ").strip()[:48] or "새 대화"
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        existing = conn.execute(
            "SELECT user_id FROM chat_sessions WHERE thread_id = %s;",
            (thread_id,),
        ).fetchone()
        if existing and existing[0] != user_id:
            raise HTTPException(status_code=403, detail="다른 사용자의 대화 세션에는 접근할 수 없습니다.")

        conn.execute(
            """
            INSERT INTO chat_sessions (thread_id, user_id, department, title, created_at, updated_at)
            VALUES (%s, %s, %s, %s, NOW(), NOW())
            ON CONFLICT (thread_id) DO UPDATE SET updated_at = NOW();
            """,
            (thread_id, user_id, department, title),
        )
        conn.execute(
            """
            INSERT INTO chat_messages (thread_id, role, content, pii_masked)
            VALUES (%s, 'user', %s, %s);
            """,
            (thread_id, masked_query, pii_masked),
        )
        row = conn.execute(
            """
            INSERT INTO chat_messages (
                thread_id, role, content, pii_masked, citations,
                trace_steps, hallucination_passed, latency_ms
            ) VALUES (%s, 'assistant', %s, %s, %s::jsonb, %s::jsonb, %s, %s)
            RETURNING id;
            """,
            (
                thread_id,
                answer,
                pii_masked,
                json.dumps(citations, ensure_ascii=False),
                json.dumps(trace_steps, ensure_ascii=False),
                hallucination_passed,
                latency_ms,
            ),
        ).fetchone()
    return row[0] if row else None


@asynccontextmanager
async def lifespan(app: FastAPI):
    print("[Startup] 임베딩(BGE-M3) & 리랭커(bge-reranker-v2-m3) CPU 워밍업 중...")
    embed_query("warmup")
    get_reranker()

    init_auth_tables()
    init_portal_tables()
    pool = ConnectionPool(conninfo=DB_URI, max_size=10, kwargs={"autocommit": True})
    checkpointer = PostgresSaver(pool)
    checkpointer.setup()
    app_state["pool"] = pool
    app_state["agent"] = build_agent_graph(checkpointer=checkpointer)

    producer = AIOKafkaProducer(bootstrap_servers=KAFKA_BOOTSTRAP)
    await producer.start()
    app_state["kafka_producer"] = producer

    app_state["temporal"] = await TemporalClient.connect(TEMPORAL_ADDR)
    UPLOAD_ROOT.mkdir(parents=True, exist_ok=True)
    print("[Startup] Enterprise AI Agent API (:8100) 준비 완료!")
    yield

    await producer.stop()
    pool.close()


app = FastAPI(title="Enterprise On-Prem AI Agent API", version="2.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://192.168.0.66:3000",
    ],
    allow_credentials=True,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Accept", "X-CSRF-Token"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/health")
def health():
    return {"status": "ok"}


# ---------------------------------------------------------------------------
# Authentication & Session Endpoints
# ---------------------------------------------------------------------------

@app.post("/api/auth/signup")
def signup(req: SignupRequest, response: Response):
    username = req.username.strip().lower()
    display_name = req.display_name.strip()
    if not display_name:
        raise HTTPException(status_code=400, detail="사용자 이름을 입력해 주세요.")
    if req.department not in ALLOWED_DEPARTMENTS or req.role not in ALLOWED_ROLES:
        raise HTTPException(status_code=400, detail="유효하지 않은 부서 또는 권한입니다.")

    pw_hash = hash_password(req.password)
    try:
        with psycopg.connect(DB_URI, autocommit=True) as conn:
            row = conn.execute(
                """
                INSERT INTO users (username, display_name, password_hash, department, role)
                VALUES (%s, %s, %s, %s, %s)
                RETURNING id, username, display_name, department, role;
                """,
                (username, display_name, pw_hash, req.department, req.role),
            ).fetchone()
    except UniqueViolation:
        raise HTTPException(status_code=409, detail="이미 사용 중인 아이디입니다.")

    raw_token, csrf_token = create_user_session(row[0])
    set_auth_cookies(response, raw_token, csrf_token)
    allowed_depts, allowed_secs, can_approve = compute_permissions(row[3], row[4])
    return serialize_user(
        AuthenticatedUser(
            id=row[0],
            username=row[1],
            display_name=row[2],
            department=row[3],
            role=row[4],
            allowed_departments=allowed_depts,
            allowed_security_levels=allowed_secs,
            can_approve=can_approve,
            csrf_token=csrf_token,
        )
    )


@app.post("/api/auth/login")
def login(req: LoginRequest, response: Response):
    username = req.username.strip().lower()
    with psycopg.connect(DB_URI) as conn:
        row = conn.execute(
            """
            SELECT id, username, display_name, password_hash, department, role
            FROM users
            WHERE username = %s;
            """,
            (username,),
        ).fetchone()

    if not row or not verify_password(row[3], req.password):
        raise HTTPException(status_code=401, detail="아이디 또는 비밀번호가 올바르지 않습니다.")

    raw_token, csrf_token = create_user_session(row[0])
    set_auth_cookies(response, raw_token, csrf_token)
    allowed_depts, allowed_secs, can_approve = compute_permissions(row[4], row[5])
    return serialize_user(
        AuthenticatedUser(
            id=row[0],
            username=row[1],
            display_name=row[2],
            department=row[4],
            role=row[5],
            allowed_departments=allowed_depts,
            allowed_security_levels=allowed_secs,
            can_approve=can_approve,
            csrf_token=csrf_token,
        )
    )


@app.post("/api/auth/logout", dependencies=[Depends(verify_csrf)])
def logout(
    response: Response,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    if not current_user.is_eval_bot:
        revoke_all_user_sessions(current_user.id)
    clear_auth_cookies(response)
    return {"status": "logged_out"}


@app.get("/api/auth/me")
def me(current_user: AuthenticatedUser = Depends(get_current_user)):
    return serialize_user(current_user)


# ---------------------------------------------------------------------------
# AI Agent Chat & Persistent Sessions
# ---------------------------------------------------------------------------

@app.post("/api/chat/stream", dependencies=[Depends(verify_csrf)])
async def chat_stream(
    req: ChatRequest,
    request: Request,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    # 다른 사용자의 기존 thread_id로 이어쓰기 시도 차단 (IDOR 방지)
    if not current_user.is_eval_bot:
        with psycopg.connect(DB_URI) as conn:
            owner_row = conn.execute(
                "SELECT user_id FROM chat_sessions WHERE thread_id = %s;",
                (req.thread_id,),
            ).fetchone()
        if owner_row and owner_row[0] != current_user.username:
            raise HTTPException(status_code=403, detail="다른 사용자의 대화 세션에는 접근할 수 없습니다.")

    masked_query, pii_masked = mask_pii(req.query)

    async def event_generator():
        started = time.perf_counter()
        if pii_masked:
            yield f"event: step\ndata: {json.dumps({'node': 'guardrail', 'message': '개인정보(PII) 자동 마스킹 적용됨'}, ensure_ascii=False)}\n\n"

        agent = app_state["agent"]
        config = {"configurable": {"thread_id": req.thread_id}}
        init_state = {
            "messages": [HumanMessage(content=masked_query)],
            # 권한은 절대 클라이언트 값을 신뢰하지 않고 서버 세션에서 계산한 값만 사용
            "allowed_departments": current_user.allowed_departments,
            "allowed_security_levels": current_user.allowed_security_levels,
            "enable_thinking": req.enable_thinking,
            "retry_count": 0,
            "gen_retry_count": 0,
            "trace_steps": [],
        }

        final_state: dict = {}
        gen_count = 0
        current_gen_streamed = False
        thinking_notified = False

        try:
            async for mode, payload in iterate_in_threadpool(
                agent.stream(init_state, config=config, stream_mode=["updates", "messages"])
            ):
                if await request.is_disconnected():
                    return

                if mode == "messages":
                    msg_chunk, meta = payload
                    if meta.get("langgraph_node") == "generate_answer":
                        if req.enable_thinking and not current_gen_streamed and not thinking_notified:
                            extra = getattr(msg_chunk, "additional_kwargs", {}) or {}
                            if extra.get("reasoning_content") or extra.get("reasoning"):
                                thinking_notified = True
                                yield f"event: step\ndata: {json.dumps({'node': 'thinking', 'message': '복합 근거 정밀 분석 중...'}, ensure_ascii=False)}\n\n"
                        token_text = getattr(msg_chunk, "content", "")
                        if token_text:
                            if not current_gen_streamed:
                                current_gen_streamed = True
                                if gen_count > 0:
                                    yield "event: reset\ndata: {}\n\n"
                                gen_count += 1
                            yield f"event: token\ndata: {json.dumps({'content': token_text}, ensure_ascii=False)}\n\n"
                elif mode == "updates":
                    for node_name, node_output in payload.items():
                        final_state.update(node_output)
                        if node_name == "generate_answer":
                            current_gen_streamed = False
                        steps = node_output.get("trace_steps", [])
                        latest_msg = steps[-1] if steps else f"{node_name} 완료"
                        yield f"event: step\ndata: {json.dumps({'node': node_name, 'message': latest_msg}, ensure_ascii=False)}\n\n"
        except Exception:
            yield f"event: done\ndata: {json.dumps({'thread_id': req.thread_id, 'message_id': None, 'masked_query': masked_query, 'pii_masked': pii_masked, 'answer': '답변 생성 중 일시적인 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.', 'citations': [], 'trace_steps': final_state.get('trace_steps', []), 'hallucination_passed': False, 'latency_ms': int((time.perf_counter() - started) * 1000)}, ensure_ascii=False)}\n\n"
            return

        latency_ms = int((time.perf_counter() - started) * 1000)
        relevant_docs = final_state.get("relevant_docs", [])
        retrieved_docs = final_state.get("retrieved_docs", [])
        top_score = max((d.get("rerank_score") or 0.0 for d in retrieved_docs), default=0.0)
        final_answer = final_state.get("final_answer", "")
        trace_steps = final_state.get("trace_steps", [])
        hallucination_passed = bool(final_state.get("hallucination_passed", True))
        citations = [
            {
                "doc_id": d["doc_id"],
                "title": d["title"],
                "section": d["section"],
                "department": d["department"],
                "security_level": d["security_level"],
                "rerank_score": round(d.get("rerank_score") or 0.0, 4),
                "content": d["content"],
            }
            for d in relevant_docs
        ]

        message_id = None
        if not current_user.is_eval_bot:
            message_id = _persist_chat_turn(
                thread_id=req.thread_id,
                user_id=current_user.username,
                department=current_user.department,
                masked_query=masked_query,
                pii_masked=pii_masked,
                answer=final_answer,
                citations=citations,
                trace_steps=trace_steps,
                hallucination_passed=hallucination_passed,
                latency_ms=latency_ms,
            )

        audit_payload = {
            "user_id": current_user.username,
            "department": current_user.department,
            "security_clearance": ",".join(current_user.allowed_security_levels),
            "thread_id": req.thread_id,
            "masked_query": masked_query,
            "rewritten_query": final_state.get("rewritten_query", ""),
            "answer_preview": final_answer[:300],
            "cited_doc_ids": list({d["doc_id"] for d in relevant_docs}),
            "retrieved_count": len(retrieved_docs),
            "relevant_count": len(relevant_docs),
            "top_rerank_score": float(top_score),
            "hallucination_passed": hallucination_passed,
            "retry_count": int(final_state.get("retry_count", 0)),
            "pii_masked": pii_masked,
            "latency_ms": latency_ms,
        }
        await app_state["kafka_producer"].send(
            "agent.audit.logs", json.dumps(audit_payload, ensure_ascii=False).encode("utf-8")
        )

        done_payload = {
            "thread_id": req.thread_id,
            "message_id": message_id,
            "masked_query": masked_query,
            "pii_masked": pii_masked,
            "answer": final_answer,
            "citations": citations,
            "trace_steps": trace_steps,
            "hallucination_passed": hallucination_passed,
            "latency_ms": latency_ms,
        }
        yield f"event: done\ndata: {json.dumps(done_payload, ensure_ascii=False)}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@app.get("/api/sessions")
def list_sessions(
    limit: int = Query(default=30, ge=1, le=100),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    with psycopg.connect(DB_URI) as conn:
        rows = conn.execute(
            """
            SELECT thread_id, user_id, department, title, created_at, updated_at
            FROM chat_sessions
            WHERE user_id = %s
            ORDER BY updated_at DESC
            LIMIT %s;
            """,
            (current_user.username, limit),
        ).fetchall()
    return [
        {
            "thread_id": r[0],
            "user_id": r[1],
            "department": r[2],
            "title": r[3],
            "created_at": r[4].isoformat(),
            "updated_at": r[5].isoformat(),
        }
        for r in rows
    ]


@app.get("/api/sessions/{thread_id}/messages")
def get_session_messages(
    thread_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    with psycopg.connect(DB_URI) as conn:
        owner = conn.execute(
            "SELECT user_id FROM chat_sessions WHERE thread_id = %s;",
            (thread_id,),
        ).fetchone()
        if not owner or owner[0] != current_user.username:
            raise HTTPException(status_code=404, detail="대화 세션을 찾을 수 없습니다.")

        rows = conn.execute(
            """
            SELECT m.id, m.role, m.content, m.pii_masked, m.citations,
                   m.trace_steps, m.hallucination_passed, m.latency_ms,
                   m.created_at,
                   (
                       SELECT f.rating
                       FROM answer_feedback f
                       WHERE f.message_id = m.id
                       ORDER BY f.id DESC
                       LIMIT 1
                   ) AS rating
            FROM chat_messages m
            WHERE m.thread_id = %s
            ORDER BY m.id ASC;
            """,
            (thread_id,),
        ).fetchall()
    return [
        {
            "id": r[0],
            "role": r[1],
            "content": r[2],
            "pii_masked": r[3],
            "citations": r[4] or [],
            "trace_steps": r[5] or [],
            "hallucination_passed": r[6],
            "latency_ms": r[7],
            "created_at": r[8].isoformat(),
            "rating": r[9],
        }
        for r in rows
    ]


@app.delete("/api/sessions/{thread_id}", dependencies=[Depends(verify_csrf)])
def delete_session(
    thread_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        cur = conn.execute(
            "DELETE FROM chat_sessions WHERE thread_id = %s AND user_id = %s;",
            (thread_id, current_user.username),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="대화 세션을 찾을 수 없습니다.")
    return {"deleted": True, "thread_id": thread_id}


@app.post("/api/feedback", dependencies=[Depends(verify_csrf)])
def create_feedback(
    req: FeedbackRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        owner = conn.execute(
            "SELECT user_id FROM chat_sessions WHERE thread_id = %s;",
            (req.thread_id,),
        ).fetchone()
        if not owner or owner[0] != current_user.username:
            raise HTTPException(status_code=403, detail="해당 대화에 대한 피드백 권한이 없습니다.")

        row = conn.execute(
            """
            INSERT INTO answer_feedback (message_id, thread_id, user_id, rating, comment)
            VALUES (%s, %s, %s, %s, %s)
            RETURNING id;
            """,
            (req.message_id, req.thread_id, current_user.username, req.rating, req.comment),
        ).fetchone()
    return {"id": row[0], "rating": req.rating, "status": "saved"}


# ---------------------------------------------------------------------------
# Documents & Temporal Approval Workflows
# ---------------------------------------------------------------------------

@app.post("/api/documents/upload", dependencies=[Depends(verify_csrf)])
async def upload_document(
    file: UploadFile = File(...),
    department: str = Form(...),
    security_level: str = Form("internal"),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    if department not in ALLOWED_DEPARTMENTS:
        raise HTTPException(status_code=400, detail="유효하지 않은 부서입니다.")
    if security_level not in ALLOWED_SECURITY_LEVELS:
        raise HTTPException(status_code=400, detail="유효하지 않은 보안 등급입니다.")

    safe_name = _sanitize_filename(file.filename or "untitled.txt")
    ext = Path(safe_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="지원 형식: .pdf, .docx, .hwpx, .md, .txt",
        )

    content = await file.read(MAX_UPLOAD_BYTES + 1)
    _validate_file_content(ext, content)

    upload_root_resolved = UPLOAD_ROOT.resolve()
    save_dir = (upload_root_resolved / department).resolve()
    if not save_dir.is_relative_to(upload_root_resolved):
        raise HTTPException(status_code=400, detail="허용되지 않은 저장 경로입니다.")
    save_dir.mkdir(parents=True, exist_ok=True)

    stored_filename = f"{uuid.uuid4().hex}_{safe_name}"
    save_path = (save_dir / stored_filename).resolve()
    if not save_path.is_relative_to(save_dir):
        raise HTTPException(status_code=400, detail="허용되지 않은 파일 경로입니다.")
    save_path.write_bytes(content)

    doc_id = f"{department}/{safe_name}"
    wf_id = f"ingest-{department}-{uuid.uuid4().hex[:8]}"
    event = {
        "workflow_id": wf_id,
        "doc_id": doc_id,
        "file_path": str(save_path),
        "department": department,
        "security_level": security_level,
        "uploaded_by": current_user.username,
    }
    await app_state["kafka_producer"].send_and_wait(
        "doc.ingestion.events", json.dumps(event, ensure_ascii=False).encode("utf-8")
    )
    return {"workflow_id": wf_id, "doc_id": doc_id, "status": "QUEUED"}


@app.get("/api/documents")
def list_documents(current_user: AuthenticatedUser = Depends(get_current_user)):
    with psycopg.connect(DB_URI) as conn:
        rows = conn.execute(
            """
            SELECT doc_id, workflow_id, department, security_level, status,
                   chunk_count, uploaded_by, reviewer, review_reason, updated_at
            FROM documents
            WHERE department = ANY(%s)
            ORDER BY updated_at DESC
            LIMIT 100;
            """,
            (current_user.allowed_departments,),
        ).fetchall()
    return [
        {
            "doc_id": r[0], "workflow_id": r[1], "department": r[2],
            "security_level": r[3], "status": r[4], "chunk_count": r[5],
            "uploaded_by": r[6], "reviewer": r[7], "review_reason": r[8],
            "updated_at": r[9].isoformat() if r[9] else None,
        }
        for r in rows
    ]


@app.get("/api/documents/{workflow_id}/progress")
async def get_document_progress(
    workflow_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    handle = app_state["temporal"].get_workflow_handle(workflow_id)
    try:
        return await handle.query("get_progress")
    except Exception:
        # Temporal Query 버퍼가 바쁠 때(대용량 CPU 임베딩 등) PostgreSQL 저장 상태로 안전하게 폴백
        with app_state["pg_pool"].connection() as conn:
            row = conn.execute(
                "SELECT status, chunk_count, reviewer FROM documents WHERE workflow_id = %s",
                (workflow_id,),
            ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="워크플로우 진행 상태를 조회할 수 없습니다.")
        status, chunk_count, reviewer = row
        status_meta = {
            "INDEXED": (100, f"색인 완료 ({chunk_count}개 청크)"),
            "REJECTED": (100, f"보안 승인 반려 ({reviewer or '관리자'})"),
            "INDEXING": (75, "임베딩 및 검색 색인 진행 중..."),
            "WAITING_APPROVAL": (40, "대외비 문서: 보안 담당자 승인 대기 중..."),
            "PARSING": (20, "문서 파싱 및 청킹 중..."),
            "FAILED": (0, "색인 실패 (롤백 완료)"),
        }
        pct, msg = status_meta.get(status, (0, f"현재 상태: {status}"))
        return {
            "status": status,
            "progress_pct": pct,
            "message": msg,
            "chunk_count": chunk_count or 0,
        }


@app.post("/api/documents/{workflow_id}/approve", dependencies=[Depends(verify_csrf)])
async def approve_document(
    workflow_id: str,
    req: ApproveRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    if not current_user.can_approve:
        raise HTTPException(status_code=403, detail="정보보안 관리자 권한이 필요합니다.")

    handle = app_state["temporal"].get_workflow_handle(workflow_id)
    try:
        await handle.signal(
            "approve_document",
            ApprovalDecision(approved=req.approved, reviewer=current_user.username, reason=req.reason),
        )
        return {"workflow_id": workflow_id, "approved": req.approved, "reviewer": current_user.username}
    except Exception:
        raise HTTPException(status_code=400, detail="승인 신호 전송에 실패했습니다.")


# ---------------------------------------------------------------------------
# LLMOps Dashboard & Audit Logs
# ---------------------------------------------------------------------------

@app.get("/api/llmops/dashboard")
def get_llmops_dashboard(current_user: AuthenticatedUser = Depends(get_current_user)):
    """Airflow 배치 마트 3종 + 실시간 감사 로그 + 사용자 피드백 통계를 통합 반환"""
    with psycopg.connect(DB_URI) as conn:
        def _table_exists(name: str) -> bool:
            r = conn.execute("SELECT to_regclass(%s);", (f"public.{name}",)).fetchone()
            return bool(r and r[0] is not None)

        live_row = (0, 100.0, 0, 0.0)
        if _table_exists("audit_logs"):
            live_row = conn.execute("""
                SELECT
                    COUNT(*),
                    COALESCE(AVG(CASE WHEN hallucination_passed THEN 100.0 ELSE 0.0 END), 100.0),
                    COUNT(*) FILTER (WHERE pii_masked = TRUE),
                    COALESCE(AVG(latency_ms), 0.0)
                FROM audit_logs
                WHERE user_id != 'airflow_eval_bot';
            """).fetchone()

        fb_row = conn.execute("""
            SELECT
                COUNT(*),
                COUNT(*) FILTER (WHERE rating = 1)
            FROM answer_feedback;
        """).fetchone()
        fb_total, fb_pos = fb_row[0], fb_row[1]
        satisfaction_rate = round((fb_pos / fb_total) * 100.0, 1) if fb_total > 0 else None

        daily_metrics = []
        if _table_exists("llmops_daily_metrics"):
            rows = conn.execute("""
                SELECT metric_date, total_queries, success_queries, no_doc_queries,
                       grounded_rate, pii_masked_count, avg_rerank_score, p95_latency_ms
                FROM llmops_daily_metrics
                ORDER BY metric_date DESC
                LIMIT 14;
            """).fetchall()
            daily_metrics = [
                {
                    "metric_date": str(r[0]),
                    "total_queries": r[1],
                    "success_queries": r[2],
                    "no_doc_queries": r[3],
                    "grounded_rate": round(float(r[4]), 1),
                    "pii_masked_count": r[5],
                    "avg_rerank_score": round(float(r[6]), 3),
                    "p95_latency_ms": round(float(r[7]), 0),
                }
                for r in reversed(rows)
            ]

        eval_runs = []
        if _table_exists("llmops_eval_runs"):
            rows = conn.execute("""
                SELECT eval_date, total_cases, passed_cases, hit_rate,
                       rbac_block_passed, avg_latency_ms, details, evaluated_at
                FROM llmops_eval_runs
                ORDER BY eval_date DESC
                LIMIT 10;
            """).fetchall()
            eval_runs = [
                {
                    "eval_date": str(r[0]),
                    "total_cases": r[1],
                    "passed_cases": r[2],
                    "hit_rate": round(float(r[3]), 1),
                    "rbac_block_passed": bool(r[4]),
                    "avg_latency_ms": round(float(r[5]), 0),
                    "details": r[6] or [],
                    "evaluated_at": r[7].isoformat() if r[7] else None,
                }
                for r in rows
            ]

        failed_queries = []
        if _table_exists("llmops_failed_queries"):
            rows = conn.execute("""
                SELECT audit_log_id, metric_date, user_id, department,
                       masked_query, rewritten_query, top_rerank_score, reason
                FROM llmops_failed_queries
                ORDER BY metric_date DESC, audit_log_id DESC
                LIMIT 30;
            """).fetchall()
            failed_queries = [
                {
                    "audit_log_id": r[0],
                    "metric_date": str(r[1]),
                    "user_id": r[2],
                    "department": r[3],
                    "masked_query": r[4],
                    "rewritten_query": r[5] or "",
                    "top_rerank_score": round(float(r[6] or 0.0), 3),
                    "reason": r[7],
                }
                for r in rows
            ]

    return {
        "live_summary": {
            "total_user_queries": live_row[0],
            "grounded_rate": round(float(live_row[1]), 1),
            "pii_masked_count": live_row[2],
            "avg_latency_ms": round(float(live_row[3]), 0),
            "feedback_total": fb_total,
            "feedback_positive": fb_pos,
            "satisfaction_rate": satisfaction_rate,
        },
        "daily_metrics": daily_metrics,
        "eval_runs": eval_runs,
        "failed_queries": failed_queries,
    }


@app.get("/api/audit-logs")
def list_audit_logs(
    limit: int = Query(default=50, ge=1, le=200),
    department: str | None = Query(default=None, max_length=32),
    search: str | None = Query(default=None, max_length=200),
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    clauses = []
    params: list = []
    if department and department in ALLOWED_DEPARTMENTS:
        clauses.append("department = %s")
        params.append(department)
    if search and search.strip():
        clauses.append("(masked_query ILIKE %s OR user_id ILIKE %s)")
        like_term = f"%{search.strip()}%"
        params.extend([like_term, like_term])

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(limit)

    with psycopg.connect(DB_URI) as conn:
        rows = conn.execute(
            f"""
            SELECT id, event_time, user_id, department, security_clearance,
                   masked_query, cited_doc_ids, relevant_count, top_rerank_score,
                   hallucination_passed, pii_masked, latency_ms
            FROM audit_logs
            {where_sql}
            ORDER BY id DESC
            LIMIT %s;
            """,
            params,
        ).fetchall()
    return [
        {
            "id": r[0], "event_time": r[1].isoformat(), "user_id": r[2],
            "department": r[3], "security_clearance": r[4], "masked_query": r[5],
            "cited_doc_ids": r[6], "relevant_count": r[7], "top_rerank_score": r[8],
            "hallucination_passed": r[9], "pii_masked": r[10], "latency_ms": r[11],
        }
        for r in rows
    ]
