"use client";

import { useCallback, useEffect, useState } from "react";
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
      <main className="min-h-screen w-full bg-slate-50 text-slate-600 flex items-center justify-center text-base">
        세션 확인 중...
      </main>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  const meta = VIEW_META[activeView];

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-50 text-slate-900">
      <Sidebar
        user={user}
        onLogout={handleLogout}
        activeView={activeView}
        onSelectView={setActiveView}
        sessions={sessions}
        activeThreadId={threadId}
        onNewChat={handleNewChat}
        onSelectSession={handleSelectSession}
        onDeleteSession={handleDeleteSession}
      />

      <main className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        <header className="shrink-0 px-6 py-4 border-b border-slate-200 bg-white flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-slate-900 tracking-tight truncate">
              {meta.title}
            </h1>
            <p className="text-xs text-slate-600 mt-0.5 truncate">{meta.subtitle}</p>
          </div>
          <span
            className={`px-3 py-1 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 ${
              apiHealthy === false
                ? "bg-rose-50 border-rose-300 text-rose-800"
                : "bg-emerald-50 border-emerald-300 text-emerald-800"
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                apiHealthy === false ? "bg-rose-500" : "bg-emerald-500"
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
      </main>
    </div>
  );
}
