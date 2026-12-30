import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "services" / "agent-api"))

from langchain_core.messages import HumanMessage
from langgraph.checkpoint.postgres import PostgresSaver
from app.agent_graph import build_agent_graph

DB_URI = "postgresql://agent_user:agent_pass@localhost:5432/enterprise_agent"


def run_turn(app, thread_id: str, question: str, depts: list[str], sec_levels: list[str]):
    print(f"\n{'='*70}\n[세션: {thread_id}] 질문: {question}\n권한: depts={depts}, sec={sec_levels}")
    config = {"configurable": {"thread_id": thread_id}}
    result = app.invoke(
        {
            "messages": [HumanMessage(content=question)],
            "allowed_departments": depts,
            "allowed_security_levels": sec_levels,
            "retry_count": 0,
            "gen_retry_count": 0,
            "trace_steps": [],
        },
        config=config,
    )
    print("\n[Agent 추론 단계]")
    for step in result["trace_steps"]:
        print(f"  -> {step}")
    print(f"\n[최종 답변]\n{result['final_answer']}")


with PostgresSaver.from_conn_string(DB_URI) as checkpointer:
    checkpointer.setup()
    agent = build_agent_graph(checkpointer=checkpointer)

    # 1) 인가 담당자 1턴: 대외비 정보보안 매뉴얼 정상 질의
    run_turn(
        agent, "admin-session-01",
        "정보보안 침해사고 발생 시 보고 기한과 외부 통보 기준 알려줘",
        depts=["admin", "policy", "hr"],
        sec_levels=["public", "internal", "confidential"],
    )

    # 2) 인가 담당자 2턴(같은 thread_id): 멀티턴 후속 질문 -> PostgreSQL 대화 기억 검증
    run_turn(
        agent, "admin-session-01",
        "그럼 감염 의심 단말기는 어떻게 조치하고 로그는 몇 년 보관해야 해?",
        depts=["admin", "policy", "hr"],
        sec_levels=["public", "internal", "confidential"],
    )

    # 3) HR 일반 사원 권한 테스트: 대외비 행정/보안 질문 -> RBAC 차단 + CRAG 재검색 후 안전 거절
    run_turn(
        agent, "hr-session-01",
        "정보보안 침해사고 발생 시 보고 기한과 외부 통보 기준 알려줘",
        depts=["hr", "policy"],
        sec_levels=["public", "internal"],
    )
