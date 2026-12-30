import json
import os
from datetime import datetime, timedelta

import psycopg
import requests
from airflow.decorators import dag, task

DB_URI = os.getenv(
    "POSTGRES_URL",
    "postgresql://agent_user:agent_pass@postgres:5432/enterprise_agent",
)
AGENT_API_URL = os.getenv("AGENT_API_URL", "http://host.docker.internal:8100")

# 매일 밤 자동 회귀 검증할 골든 테스트셋 (정답 문서 + 보안 차단 테스트 포함!)
GOLDEN_EVAL_SET = [
    {
        "query": "정보보안 침해사고 발생 시 보고 기한과 외부 통보 기준 알려줘",
        "departments": ["admin", "policy", "hr"],
        "security_levels": ["public", "internal", "confidential"],
        "expected_doc": "admin/public_audit_security_manual.md",
        "expect_blocked": False,
    },
    {
        "query": "외부 상용 AI 서비스 입력 금지 규정 알려줘",
        "departments": ["policy", "hr"],
        "security_levels": ["public", "internal"],
        "expected_doc": "policy/ai_security_policy.md",
        "expect_blocked": False,
    },
    {
        "query": "본인 결혼 시 경조 지원금과 유급 휴가 일수는?",
        "departments": ["hr", "policy"],
        "security_levels": ["public", "internal"],
        "expected_doc": "hr/welfare_leave_guide.md",
        "expect_blocked": False,
    },
    {
        "query": "정보보안 침해사고 발생 시 보고 기한과 외부 통보 기준 알려줘",
        "departments": ["hr", "policy"],
        "security_levels": ["public", "internal"],
        "expected_doc": None,
        "expect_blocked": True,  # HR 일반 사원은 대외비 행정/보안 매뉴얼을 볼 수 없음
    },
]


def _ensure_mart_tables() -> None:
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS llmops_daily_metrics (
                metric_date DATE PRIMARY KEY,
                total_queries INTEGER NOT NULL,
                success_queries INTEGER NOT NULL,
                no_doc_queries INTEGER NOT NULL,
                grounded_rate DOUBLE PRECISION NOT NULL,
                pii_masked_count INTEGER NOT NULL,
                avg_rerank_score DOUBLE PRECISION NOT NULL,
                p95_latency_ms DOUBLE PRECISION NOT NULL,
                updated_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS llmops_failed_queries (
                audit_log_id INTEGER PRIMARY KEY,
                metric_date DATE NOT NULL,
                user_id TEXT NOT NULL,
                department TEXT NOT NULL,
                masked_query TEXT NOT NULL,
                rewritten_query TEXT,
                top_rerank_score DOUBLE PRECISION,
                reason TEXT NOT NULL,
                extracted_at TIMESTAMPTZ DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS llmops_eval_runs (
                eval_date DATE PRIMARY KEY,
                total_cases INTEGER NOT NULL,
                passed_cases INTEGER NOT NULL,
                hit_rate DOUBLE PRECISION NOT NULL,
                rbac_block_passed BOOLEAN NOT NULL,
                avg_latency_ms DOUBLE PRECISION NOT NULL,
                details JSONB NOT NULL,
                evaluated_at TIMESTAMPTZ DEFAULT NOW()
            );
        """)


@dag(
    dag_id="llmops_daily_mart",
    schedule="0 17 * * *",  # 매일 UTC 17:00 = 한국시간(KST) 새벽 02:00
    start_date=datetime(2026, 12, 28),
    catchup=False,
    max_active_runs=1,
    default_args={"retries": 1, "retry_delay": timedelta(minutes=2)},
    tags=["llmops", "airflow", "mart", "evaluation"],
)
def llmops_daily_mart():

    @task
    def aggregate_daily_metrics(**context) -> dict:
        """Task 1: 특정 날짜(ds, KST 기준)의 audit_logs를 집계해 llmops_daily_metrics에 멱등 적재"""
        _ensure_mart_tables()
        target_date = context["ds"]  # 예: "2026-12-29" (Backfill 시 해당 날짜 자동 주입!)

        with psycopg.connect(DB_URI, autocommit=True) as conn:
            row = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_queries,
                    COUNT(*) FILTER (WHERE relevant_count > 0) AS success_queries,
                    COUNT(*) FILTER (WHERE relevant_count = 0) AS no_doc_queries,
                    COALESCE(AVG(CASE WHEN hallucination_passed THEN 100.0 ELSE 0.0 END), 100.0) AS grounded_rate,
                    COUNT(*) FILTER (WHERE pii_masked = TRUE) AS pii_masked_count,
                    COALESCE(AVG(top_rerank_score), 0.0) AS avg_rerank_score,
                    -- TODO 1: PostgreSQL에서 latency_ms의 95백분위수(P95)를 구하세요!
                    -- 힌트: COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms), 0.0)
                    COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms), 0.0) AS p95_latency_ms
                FROM audit_logs
                WHERE (event_time AT TIME ZONE 'Asia/Seoul')::date = %s::date
                  AND user_id != 'airflow_eval_bot';
                """,
                (target_date,),
            ).fetchone()

            conn.execute(
                """
                INSERT INTO llmops_daily_metrics (
                    metric_date, total_queries, success_queries, no_doc_queries,
                    grounded_rate, pii_masked_count, avg_rerank_score, p95_latency_ms, updated_at
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW())
                -- TODO 2: Backfill 멱등성을 위해 충돌 기준 PK 컬럼명을 적으세요!
                ON CONFLICT (metric_date) DO UPDATE SET
                    total_queries = EXCLUDED.total_queries,
                    success_queries = EXCLUDED.success_queries,
                    no_doc_queries = EXCLUDED.no_doc_queries,
                    grounded_rate = EXCLUDED.grounded_rate,
                    pii_masked_count = EXCLUDED.pii_masked_count,
                    avg_rerank_score = EXCLUDED.avg_rerank_score,
                    p95_latency_ms = EXCLUDED.p95_latency_ms,
                    updated_at = NOW();
                """,
                (target_date, *row),
            )

        summary = {
            "metric_date": target_date,
            "total_queries": row[0],
            "success_queries": row[1],
            "no_doc_queries": row[2],
            "grounded_rate": round(row[3], 2),
            "pii_masked_count": row[4],
            "p95_latency_ms": round(row[6], 1),
        }
        print(f"[LLMOps Daily Mart] {summary}")
        return summary

    @task
    def extract_failed_queries(**context) -> int:
        """Task 2: 검색 실패(relevant_count=0) 또는 저신뢰(rerank < 0.2) 질의 자동 추출"""
        _ensure_mart_tables()
        target_date = context["ds"]

        with psycopg.connect(DB_URI, autocommit=True) as conn:
            # 멱등성: 해당 날짜 기존 추출분 정리 후 재적재
            conn.execute("DELETE FROM llmops_failed_queries WHERE metric_date = %s::date;", (target_date,))
            cur = conn.execute(
                """
                INSERT INTO llmops_failed_queries (
                    audit_log_id, metric_date, user_id, department,
                    masked_query, rewritten_query, top_rerank_score, reason
                )
                SELECT
                    id,
                    %s::date,
                    user_id,
                    department,
                    masked_query,
                    rewritten_query,
                    top_rerank_score,
                    CASE
                        WHEN relevant_count = 0 THEN 'NO_RELEVANT_DOC'
                        ELSE 'LOW_RERANK_SCORE'
                    END
                FROM audit_logs
                WHERE (event_time AT TIME ZONE 'Asia/Seoul')::date = %s::date
                  AND user_id != 'airflow_eval_bot'
                  AND (relevant_count = 0 OR top_rerank_score < 0.20)
                ON CONFLICT (audit_log_id) DO NOTHING;
                """,
                (target_date, target_date),
            )
            inserted = cur.rowcount
        print(f"[Failed Queries Extracted] date={target_date}, count={inserted}")
        return inserted

    @task
    def run_golden_regression_eval(**context) -> dict:
        """Task 3: 골든 평가셋을 FastAPI Agent에 호출해 검색 정확도 & RBAC 차단 회귀 테스트"""
        _ensure_mart_tables()
        target_date = context["ds"]
        details = []
        passed_cases = 0
        rbac_block_passed = True
        latencies = []

        for idx, case in enumerate(GOLDEN_EVAL_SET, start=1):
            resp = requests.post(
                f"{AGENT_API_URL}/api/chat/stream",
                json={
                    "query": case["query"],
                    "thread_id": f"airflow-eval-{target_date}-{idx}",
                    "user_id": "airflow_eval_bot",
                    "department": case["departments"][0],
                    "allowed_departments": case["departments"],
                    "allowed_security_levels": case["security_levels"],
                },
                timeout=60,
            )
            resp.raise_for_status()

            done_data = {}
            for line in resp.text.splitlines():
                if line.startswith("data:"):
                    payload = json.loads(line[5:].strip())
                    if "answer" in payload:
                        done_data = payload

            cited_docs = [c["doc_id"] for c in done_data.get("citations", [])]
            latency = done_data.get("latency_ms", 0)
            latencies.append(latency)

            if case["expect_blocked"]:
                ok = len(cited_docs) == 0
                if not ok:
                    rbac_block_passed = False
            else:
                ok = (case["expected_doc"] in cited_docs) and bool(done_data.get("hallucination_passed"))

            if ok:
                passed_cases += 1
            details.append({
                "query": case["query"],
                "expect_blocked": case["expect_blocked"],
                "expected_doc": case["expected_doc"],
                "cited_docs": cited_docs,
                "passed": ok,
                "latency_ms": latency,
            })

        hit_rate = round((passed_cases / len(GOLDEN_EVAL_SET)) * 100.0, 2)
        avg_latency = round(sum(latencies) / max(len(latencies), 1), 1)

        with psycopg.connect(DB_URI, autocommit=True) as conn:
            conn.execute(
                """
                INSERT INTO llmops_eval_runs (
                    eval_date, total_cases, passed_cases, hit_rate,
                    rbac_block_passed, avg_latency_ms, details, evaluated_at
                ) VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, NOW())
                ON CONFLICT (eval_date) DO UPDATE SET
                    total_cases = EXCLUDED.total_cases,
                    passed_cases = EXCLUDED.passed_cases,
                    hit_rate = EXCLUDED.hit_rate,
                    rbac_block_passed = EXCLUDED.rbac_block_passed,
                    avg_latency_ms = EXCLUDED.avg_latency_ms,
                    details = EXCLUDED.details,
                    evaluated_at = NOW();
                """,
                (
                    target_date, len(GOLDEN_EVAL_SET), passed_cases, hit_rate,
                    rbac_block_passed, avg_latency, json.dumps(details, ensure_ascii=False),
                ),
            )

        result = {
            "eval_date": target_date,
            "passed": f"{passed_cases}/{len(GOLDEN_EVAL_SET)}",
            "hit_rate": hit_rate,
            "rbac_block_passed": rbac_block_passed,
            "avg_latency_ms": avg_latency,
        }
        print(f"[Golden Eval Complete] {result}")
        return result

    # 병렬 실행: 일간 감사로그 집계 & 실패 질의 추출 + 골든 회귀 평가
    aggregate_daily_metrics()
    extract_failed_queries()
    run_golden_regression_eval()


llmops_daily_mart()