import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
import os
import re
from aiokafka import AIOKafkaConsumer
from temporalio.client import Client
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.worker import Worker

from .activities import (
    embed_and_index_document,
    init_documents_table,
    parse_and_validate_file,
    rollback_document_index,
    update_doc_status,
)
from .models import IngestionRequest
from .workflows import DocumentIngestionWorkflow

KAFKA_BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "localhost:9092")
KAFKA_TOPIC = "doc.ingestion.events"
TEMPORAL_ADDR = os.getenv("TEMPORAL_ADDRESS", "localhost:7233")
TASK_QUEUE = "doc-ingestion-queue"


async def consume_kafka_events(temporal_client: Client) -> None:
    consumer = AIOKafkaConsumer(
        KAFKA_TOPIC,
        bootstrap_servers=KAFKA_BOOTSTRAP,
        group_id="ingestion-temporal-bridge",
        auto_offset_reset="earliest",
    )
    await consumer.start()
    print(f"[Kafka Consumer] '{KAFKA_TOPIC}' 토픽 구독 시작...")
    try:
        async for msg in consumer:
            payload = json.loads(msg.value.decode("utf-8"))
            req = IngestionRequest(
                doc_id=payload["doc_id"],
                file_path=payload["file_path"],
                department=payload["department"],
                security_level=payload["security_level"],
                uploaded_by=payload.get("uploaded_by", "system"),
            )
            # 멱등성 Workflow ID (동일 이벤트 중복 수신 시 중복 실행 차단!)
            safe_id = re.sub(r"[^a-zA-Z0-9_-]", "-", req.doc_id)
            wf_id = payload.get("workflow_id") or f"ingest-{safe_id}"
            try:
                await temporal_client.start_workflow(
                    DocumentIngestionWorkflow.run,
                    req,
                    id=wf_id,
                    task_queue=TASK_QUEUE,
                )
                print(f"[Kafka -> Temporal] 워크플로우 시작: {wf_id} ({req.security_level})")
            except WorkflowAlreadyStartedError:
                print(f"[Kafka -> Temporal] 이미 실행 중인 워크플로우 무시 (멱등): {wf_id}")
    finally:
        await consumer.stop()


async def main() -> None:
    init_documents_table()
    temporal_client = await Client.connect(TEMPORAL_ADDR)
    worker = Worker(
        temporal_client,
        task_queue=TASK_QUEUE,
        workflows=[DocumentIngestionWorkflow],
        activities=[
            update_doc_status,
            parse_and_validate_file,
            embed_and_index_document,
            rollback_document_index,
        ],
        activity_executor=ThreadPoolExecutor(max_workers=4),
    )
    print(f"[Temporal Worker] '{TASK_QUEUE}' 큐 대기 시작...")
    await asyncio.gather(
        worker.run(),
        consume_kafka_events(temporal_client),
    )


if __name__ == "__main__":
    asyncio.run(main())
