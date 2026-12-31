import hashlib
import os
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from fastapi import HTTPException, Request, Response


def _load_dotenv_if_present() -> None:
    env_file = Path(__file__).resolve().parents[3] / ".env"
    if not env_file.is_file():
        return
    try:
        from dotenv import load_dotenv
        load_dotenv(env_file, override=False)
    except ImportError:
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            os.environ.setdefault(key.strip(), val.strip().strip('"').strip("'"))


_load_dotenv_if_present()

DB_URI = os.getenv(
    "POSTGRES_URL",
    "postgresql://agent_user:agent_pass@localhost:5432/enterprise_agent",
)

# TODO(security): 실운영 HTTPS 환경에서는 COOKIE_SECURE=true 설정 및 "__Host-" 쿠키 접두사를 사용하세요.
SESSION_COOKIE_NAME = os.getenv("SESSION_COOKIE_NAME", "agent_session")
CSRF_COOKIE_NAME = "agent_csrf"
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "false").lower() == "true"
SESSION_TTL_HOURS = 8

# TODO(security): 실운영 배포 시 사내 OAuth2/OIDC SSO 연동, MFA, 유출 비밀번호 검사를 추가하세요.
_HASHER = PasswordHasher()


@dataclass
class AuthenticatedUser:
    id: int
    username: str
    display_name: str
    department: str
    role: str
    allowed_departments: list[str]
    allowed_security_levels: list[str]
    can_approve: bool
    csrf_token: str = ""
    is_eval_bot: bool = False


def init_auth_tables() -> None:
    """사용자 계정 및 세션 테이블을 멱등하게 생성합니다."""
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                username TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                department TEXT NOT NULL,
                role TEXT NOT NULL,
                created_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS user_sessions (
                token_hash TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                csrf_token TEXT NOT NULL,
                expires_at TIMESTAMPTZ NOT NULL,
                created_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id
                ON user_sessions (user_id);
        """)


def hash_password(password: str) -> str:
    return _HASHER.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _HASHER.verify(password_hash, password)
    except (VerifyMismatchError, InvalidHashError):
        return False


def _hash_session_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def compute_permissions(department: str, role: str) -> tuple[list[str], list[str], bool]:
    """부서·직무 역할로부터 검색 ACL 및 승인 권한을 서버 측에서 산출합니다."""
    if role == "security_admin":
        return (
            ["admin", "policy", "hr"],
            ["public", "internal", "confidential"],
            True,
        )
    if role == "engineer":
        return (
            sorted({department, "policy", "hr"}),
            ["public", "internal", "confidential"],
            False,
        )
    return (
        sorted({department, "policy"}),
        ["public", "internal"],
        False,
    )


def create_user_session(user_id: int) -> tuple[str, str]:
    raw_token = secrets.token_urlsafe(32)
    csrf_token = secrets.token_urlsafe(32)
    token_hash = _hash_session_token(raw_token)
    expires_at = datetime.now(timezone.utc) + timedelta(hours=SESSION_TTL_HOURS)

    with psycopg.connect(DB_URI, autocommit=True) as conn:
        # 만료된 기존 세션 정리 후 신규 세션 저장
        conn.execute("DELETE FROM user_sessions WHERE expires_at <= NOW();")
        conn.execute(
            """
            INSERT INTO user_sessions (token_hash, user_id, csrf_token, expires_at)
            VALUES (%s, %s, %s, %s);
            """,
            (token_hash, user_id, csrf_token, expires_at),
        )
    return raw_token, csrf_token


def revoke_all_user_sessions(user_id: int) -> None:
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        conn.execute("DELETE FROM user_sessions WHERE user_id = %s;", (user_id,))


def set_auth_cookies(response: Response, raw_token: str, csrf_token: str) -> None:
    max_age = SESSION_TTL_HOURS * 3600
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        max_age=max_age,
        path="/",
    )
    response.set_cookie(
        key=CSRF_COOKIE_NAME,
        value=csrf_token,
        httponly=False,
        secure=COOKIE_SECURE,
        samesite="lax",
        max_age=max_age,
        path="/",
    )


def clear_auth_cookies(response: Response) -> None:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/", samesite="lax")
    response.delete_cookie(key=CSRF_COOKIE_NAME, path="/", samesite="lax")


def _is_valid_eval_bot_request(request: Request) -> bool:
    configured_key = os.getenv("EVAL_BOT_API_KEY", "")
    if not configured_key:
        return False
    provided = request.headers.get("X-Eval-Api-Key", "")
    return bool(provided) and secrets.compare_digest(provided, configured_key)


def get_current_user(request: Request) -> AuthenticatedUser:
    if _is_valid_eval_bot_request(request):
        eval_dept = request.headers.get("X-Eval-Department", "policy")
        if eval_dept not in {"admin", "policy", "hr"}:
            eval_dept = "policy"
        eval_role = request.headers.get("X-Eval-Role", "security_admin")
        if eval_role not in {"staff", "engineer", "security_admin"}:
            eval_role = "security_admin"
        allowed_depts, allowed_secs, _ = compute_permissions(eval_dept, eval_role)
        return AuthenticatedUser(
            id=0,
            username="airflow_eval_bot",
            display_name="Airflow Eval Bot",
            department=eval_dept,
            role=eval_role,
            allowed_departments=allowed_depts,
            allowed_security_levels=allowed_secs,
            can_approve=False,
            is_eval_bot=True,
        )

    raw_token = request.cookies.get(SESSION_COOKIE_NAME)
    if not raw_token:
        raise HTTPException(status_code=401, detail="로그인이 필요합니다.")

    token_hash = _hash_session_token(raw_token)
    with psycopg.connect(DB_URI) as conn:
        row = conn.execute(
            """
            SELECT u.id, u.username, u.display_name, u.department, u.role, s.csrf_token
            FROM user_sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = %s
              AND s.expires_at > NOW();
            """,
            (token_hash,),
        ).fetchone()

    if not row:
        raise HTTPException(status_code=401, detail="세션이 만료되었거나 유효하지 않습니다.")

    allowed_depts, allowed_secs, can_approve = compute_permissions(row[3], row[4])
    return AuthenticatedUser(
        id=row[0],
        username=row[1],
        display_name=row[2],
        department=row[3],
        role=row[4],
        allowed_departments=allowed_depts,
        allowed_security_levels=allowed_secs,
        can_approve=can_approve,
        csrf_token=row[5],
    )


def verify_csrf(request: Request) -> None:
    if _is_valid_eval_bot_request(request):
        return

    cookie_csrf = request.cookies.get(CSRF_COOKIE_NAME, "")
    header_csrf = request.headers.get("X-CSRF-Token", "")
    raw_token = request.cookies.get(SESSION_COOKIE_NAME, "")
    if not cookie_csrf or not header_csrf or not raw_token:
        raise HTTPException(status_code=403, detail="CSRF 토큰이 누락되었습니다.")

    if not secrets.compare_digest(cookie_csrf, header_csrf):
        raise HTTPException(status_code=403, detail="유효하지 않은 CSRF 토큰입니다.")

    token_hash = _hash_session_token(raw_token)
    with psycopg.connect(DB_URI) as conn:
        row = conn.execute(
            """
            SELECT csrf_token
            FROM user_sessions
            WHERE token_hash = %s
              AND expires_at > NOW();
            """,
            (token_hash,),
        ).fetchone()

    if not row or not secrets.compare_digest(row[0], header_csrf):
        raise HTTPException(status_code=403, detail="CSRF 토큰 검증에 실패했습니다.")


def serialize_user(user: AuthenticatedUser) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "display_name": user.display_name,
        "department": user.department,
        "role": user.role,
        "allowed_departments": user.allowed_departments,
        "allowed_security_levels": user.allowed_security_levels,
        "can_approve": user.can_approve,
        "csrf_token": user.csrf_token,
    }
