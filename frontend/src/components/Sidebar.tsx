"use client";

import {
  Activity,
  FileCheck2,
  MessageSquare,
  Plus,
  Shield,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { ChatSessionItem } from "@/lib/api";

export type PortalView = "chat" | "docs" | "llmops" | "audit";

interface SidebarProps {
  activeView: PortalView;
  onSelectView: (view: PortalView) => void;
  sessions: ChatSessionItem[];
  activeThreadId: string;
  onNewChat: () => void;
  onSelectSession: (threadId: string) => void;
  onDeleteSession: (threadId: string) => void;
}

const NAV_ITEMS: { id: PortalView; label: string; icon: typeof MessageSquare }[] = [
  { id: "chat", label: "AI 어시스턴트", icon: MessageSquare },
  { id: "docs", label: "지식베이스 · 승인", icon: FileCheck2 },
  { id: "llmops", label: "LLMOps 대시보드", icon: Activity },
  { id: "audit", label: "보안 감사 로그", icon: ShieldCheck },
];

export default function Sidebar({
  activeView,
  onSelectView,
  sessions,
  activeThreadId,
  onNewChat,
  onSelectSession,
  onDeleteSession,
}: SidebarProps) {
  return (
    <aside className="w-68 shrink-0 bg-slate-900 border-r border-slate-800 flex flex-col h-full">
      {/* Brand header */}
      <div className="px-4 py-4 border-b border-slate-800/80 flex items-center gap-3">
        <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center shadow-lg shadow-sky-900/30">
          <Shield className="w-5 h-5 text-white" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <div className="text-sm font-bold text-white tracking-tight truncate">
            Enterprise AI Hub
          </div>
          <div className="text-[11px] text-emerald-400 flex items-center gap-1.5">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400" />
            On-Prem vLLM · Local
          </div>
        </div>
      </div>

      {/* Primary New Chat button */}
      <div className="p-3">
        <button
          type="button"
          onClick={onNewChat}
          className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-medium transition shadow-sm"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          새 대화 시작
        </button>
      </div>

      {/* Navigation menu */}
      <nav aria-label="포털 메뉴" className="px-3 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              aria-current={active ? "page" : undefined}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition ${
                active
                  ? "bg-slate-800 text-white border border-slate-700"
                  : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/50 border border-transparent"
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${active ? "text-sky-400" : "text-slate-500"}`}
                aria-hidden="true"
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Persistent Chat History */}
      <div className="mt-5 px-3 pb-3 flex-1 min-h-0 flex flex-col">
        <div className="px-2 mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          최근 대화 기록 ({sessions.length})
        </div>
        <div className="flex-1 overflow-y-auto space-y-1 pr-1">
          {sessions.length === 0 ? (
            <p className="px-2 py-3 text-xs text-slate-500">
              저장된 대화가 없습니다. 질문을 입력하면 자동 저장됩니다.
            </p>
          ) : (
            sessions.map((s) => {
              const isCurrent = activeView === "chat" && s.thread_id === activeThreadId;
              return (
                <div
                  key={s.thread_id}
                  className={`group flex items-center gap-1 rounded-lg transition ${
                    isCurrent
                      ? "bg-sky-950/60 border border-sky-800/80"
                      : "hover:bg-slate-800/60 border border-transparent"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectSession(s.thread_id)}
                    className="flex-1 min-w-0 text-left px-2.5 py-2 text-xs"
                  >
                    <div
                      className={`truncate font-medium ${
                        isCurrent ? "text-sky-200" : "text-slate-300"
                      }`}
                    >
                      {s.title}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      {new Date(s.updated_at).toLocaleDateString("ko-KR")}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteSession(s.thread_id)}
                    aria-label={`대화 삭제: ${s.title}`}
                    className="p-1.5 mr-1 rounded text-slate-500 hover:text-rose-400 hover:bg-slate-800 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
}
