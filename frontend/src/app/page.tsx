"use client";

import { useCallback, useEffect, useState } from "react";
import { LogOut } from "lucide-react";
import AuditTab from "@/components/AuditTab";
import AuthScreen from "@/components/AuthScreen";
import ChatTab from "@/components/ChatTab";
import DocumentsTab from "@/components/DocumentsTab";
import LlmopsDashboardTab from "@/components/LlmopsDashboardTab";
import Sidebar, { PortalView } from "@/components/Sidebar";
import {
  AuthUser,
  ChatSessionItem,
  checkHealth,
  deleteSession,
  fetchMe,
  fetchSessionMessages,
  fetchSessions,
  logout,
  StoredMessageItem,
} from "@/lib/api";

const VIEW_META: Record<PortalView, { title: string; subtitle: string }> = {
  chat: {
    title: "AI 어시스턴트",
    subtitle: "실시간 토큰 스트리밍 · LangGraph CRAG · 출처 원문 검증",
  },
  docs: {
    title: "지식베이스 · 보안 승인 센터",
    subtitle: "PDF / DOCX / HWPX(한글) 업로드 · Kafka · Temporal 승인 워크플로우",
  },
  llmops: {
    title: "LLMOps 운영 대시보드",
    subtitle: "Apache Airflow 일간 품질 마트 · 골든 회귀 평가 · 피드백 분석",
  },
  audit: {
    title: "보안 감사 로그",
    subtitle: "Kafka 비동기 감사 파이프라인 · PII 마스킹 및 열람 이력 추적",
  },
};

const ROLE_LABEL: Record<AuthUser["role"], string> = {
  staff: "일반 사원",
  engineer: "인가 담당자",
  security_admin: "정보보안 관리자",
};

export default function Home() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeView, setActiveView] = useState<PortalView>("chat");
  const [sessions, setSessions] = useState<ChatSessionItem[]>([]);
  const [threadId, setThreadId] = useState("web-session");
  const [loadedMessages, setLoadedMessages] = useState<StoredMessageItem[]>([]);
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);

  useEffect(() => {
    setThreadId(`web-${Date.now().toString(36)}`);
  }, []);

  useEffect(() => {
    checkHealth().then(setApiHealthy);
    fetchMe().then((me) => {
      setUser(me);
      setAuthChecked(true);
    });
  }, []);

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await fetchSessions());
    } catch {
      setSessions([]);
    }
  }, []);

  useEffect(() => {
    if (user) {
      refreshSessions();
    }
  }, [user, refreshSessions]);

  const handleAuthenticated = (authedUser: AuthUser) => {
    setUser(authedUser);
    setThreadId(`web-${Date.now().toString(36)}`);
    setLoadedMessages([]);
    setActiveView("chat");
  };

  const handleLogout = async () => {
    try {
      await logout();
    } finally {
      setUser(null);
      setSessions([]);
      setLoadedMessages([]);
      window.location.href = "/";
    }
  };

  const handleNewChat = () => {
    setThreadId(`web-${Date.now().toString(36)}`);
    setLoadedMessages([]);
    setActiveView("chat");
  };

  const handleSelectSession = async (targetThreadId: string) => {
    try {
      const msgs = await fetchSessionMessages(targetThreadId);
      setThreadId(targetThreadId);
      setLoadedMessages(msgs);
      setActiveView("chat");
    } catch {
      // Ignore failed load
    }
  };

  const handleDeleteSession = async (targetThreadId: string) => {
    try {
      await deleteSession(targetThreadId);
      if (targetThreadId === threadId) {
        handleNewChat();
      }
      refreshSessions();
    } catch {
      // Ignore failed delete
    }
  };

  if (!authChecked) {
    return (
      <main className="min-h-screen w-full bg-slate-950 text-slate-400 flex items-center justify-center text-sm">
        세션 확인 중...
      </main>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  const meta = VIEW_META[activeView];

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-950 text-slate-100">
      <Sidebar
        activeView={activeView}
        onSelectView={setActiveView}
        sessions={sessions}
        activeThreadId={threadId}
        onNewChat={handleNewChat}
        onSelectSession={handleSelectSession}
        onDeleteSession={handleDeleteSession}
      />

      <main className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        <header className="shrink-0 px-6 py-3.5 border-b border-slate-800 bg-slate-950/90 backdrop-blur flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-base font-bold text-white tracking-tight truncate">
              {meta.title}
            </h1>
            <p className="text-[11px] text-slate-400 truncate">{meta.subtitle}</p>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full border text-[11px] inline-flex items-center gap-1.5 shrink-0 ${
              apiHealthy === false
                ? "bg-rose-950/70 border-rose-800 text-rose-300"
                : "bg-emerald-950/60 border-emerald-800/70 text-emerald-300"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                apiHealthy === false ? "bg-rose-400" : "bg-emerald-400"
              }`}
            />
            {apiHealthy === false ? "API 연결 확인" : "시스템 정상"}
          </span>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto">
          {activeView === "chat" && (
            <ChatTab
              user={user}
              threadId={threadId}
              initialMessages={loadedMessages}
              onTurnCompleted={refreshSessions}
            />
          )}
          {activeView === "docs" && <DocumentsTab user={user} />}
          {activeView === "llmops" && <LlmopsDashboardTab />}
          {activeView === "audit" && <AuditTab />}
        </div>

        {/* Bottom footer with logged-in user profile on bottom-right */}
        <footer className="shrink-0 px-6 py-2.5 border-t border-slate-800 bg-slate-900/80 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="text-[11px] text-slate-500 hidden sm:block">
            vLLM · OpenSearch Nori+RRF · LangGraph · Kafka · Temporal · Airflow
          </div>

          <div className="flex items-center gap-3 ml-auto">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center text-[11px] font-bold text-sky-300 shrink-0">
                {user.display_name.slice(0, 1)}
              </div>
              <div className="leading-tight">
                <div className="text-xs font-semibold text-white">
                  {user.display_name}
                  <span className="ml-1.5 text-[11px] font-normal text-slate-400">
                    ({user.username})
                  </span>
                </div>
                <div className="text-[10px] text-slate-400 flex items-center gap-1.5">
                  <span>{user.department}</span>
                  <span>·</span>
                  <span className="text-sky-300">{ROLE_LABEL[user.role]}</span>
                </div>
              </div>
            </div>

            <div className="hidden md:flex items-center gap-1">
              {user.allowed_security_levels.map((lv) => (
                <span
                  key={lv}
                  className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                    lv === "confidential"
                      ? "bg-rose-950/80 text-rose-300 border border-rose-800/70"
                      : lv === "internal"
                        ? "bg-amber-950/70 text-amber-300 border border-amber-800/60"
                        : "bg-slate-800 text-slate-300 border border-slate-700"
                  }`}
                >
                  {lv}
                </span>
              ))}
            </div>

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 border border-slate-700 transition"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              로그아웃
            </button>
          </div>
        </footer>
      </main>
    </div>
  );
}
