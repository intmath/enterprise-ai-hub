import asyncio
import json
import os
import psycopg
from aiokafka import AIOKafkaConsumer

KAFKA_BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "localhost:9092")
KAFKA_TOPIC = "agent.audit.logs"
DB_URI = os.getenv(
    "POSTGRES_URL",
    "postgresql://agent_user:agent_pass@localhost:5432/enterprise_agent",
)


def init_audit_table() -> None:
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS audit_logs (
                id SERIAL PRIMARY KEY,
                event_time TIMESTAMPTZ DEFAULT NOW(),
                user_id TEXT NOT NULL,
                department TEXT NOT NULL,
                security_clearance TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                masked_query TEXT NOT NULL,
                rewritten_query TEXT,
                answer_preview TEXT,
                cited_doc_ids JSONB DEFAULT '[]'::jsonb,
                retrieved_count INTEGER DEFAULT 0,
                relevant_count INTEGER DEFAULT 0,
                top_rerank_score DOUBLE PRECISION DEFAULT 0.0,
                hallucination_passed BOOLEAN DEFAULT TRUE,
                retry_count INTEGER DEFAULT 0,
                pii_masked BOOLEAN DEFAULT FALSE,
                latency_ms INTEGER DEFAULT 0
            );
        """)


def save_audit_record(record: dict) -> None:
    with psycopg.connect(DB_URI, autocommit=True) as conn:
        conn.execute(
            """
            INSERT INTO audit_logs (
                user_id, department, security_clearance, thread_id,
                masked_query, rewritten_query, answer_preview, cited_doc_ids,
                retrieved_count, relevant_count, top_rerank_score,
                hallucination_passed, retry_count, pii_masked, latency_ms
            ) VALUES (
                %s, %s, %s, %s,
                %s, %s, %s, %s::jsonb,
                %s, %s, %s,
                %s, %s, %s, %s
            );
            """,
            (
                record["user_id"],
                record["department"],
                record["security_clearance"],
                record["thread_id"],
                record["masked_query"],
                record.get("rewritten_query", ""),
                record.get("answer_preview", ""),
                json.dumps(record.get("cited_doc_ids", []), ensure_ascii=False),
                record.get("retrieved_count", 0),
                record.get("relevant_count", 0),
                record.get("top_rerank_score", 0.0),
                record.get("hallucination_passed", True),
                record.get("retry_count", 0),
                record.get("pii_masked", False),
                record.get("latency_ms", 0),
            ),
        )


async def main() -> None:
    init_audit_table()
    consumer = AIOKafkaConsumer(
        KAFKA_TOPIC,
        bootstrap_servers=KAFKA_BOOTSTRAP,
        group_id="audit-log-postgres-writer",
        auto_offset_reset="earliest",
    )
    await consumer.start()
    print(f"[Audit Consumer] '{KAFKA_TOPIC}' 토픽 구독 시작 -> PostgreSQL 적재 대기 중...")
    try:
        async for msg in consumer:
            record = json.loads(msg.value.decode("utf-8"))
            save_audit_record(record)
            print(
                f"[Audit Saved] user={record['user_id']} dept={record['department']} "
                f"grounded={record.get('hallucination_passed')} latency={record.get('latency_ms')}ms"
            )
    finally:
        await consumer.stop()


if __name__ == "__main__":
    asyncio.run(main())
