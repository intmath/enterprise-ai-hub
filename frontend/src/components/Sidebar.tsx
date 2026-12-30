"use client";

import {
  Activity,
  FileCheck2,
  LogOut,
  MessageSquare,
  Plus,
  Shield,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { AuthUser, ChatSessionItem } from "@/lib/api";

export type PortalView = "chat" | "docs" | "llmops" | "audit";

const ROLE_LABEL: Record<AuthUser["role"], string> = {
  staff: "일반 사원",
  engineer: "인가 담당자",
  security_admin: "정보보안 관리자",
};

interface SidebarProps {
  user: AuthUser;
  onLogout: () => void;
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
  user,
  onLogout,
  activeView,
  onSelectView,
  sessions,
  activeThreadId,
  onNewChat,
  onSelectSession,
  onDeleteSession,
}: SidebarProps) {
  return (
    <aside className="w-68 shrink-0 bg-white border-r border-slate-200 flex flex-col h-full">
      {/* Brand header (click to return Home) */}
      <button
        type="button"
        onClick={onNewChat}
        aria-label="홈으로 이동"
        className="w-full text-left px-4 py-4 border-b border-slate-200 flex items-center gap-3 hover:bg-slate-50 transition cursor-pointer"
      >
        <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-blue-600 to-indigo-600 flex items-center justify-center shadow-sm">
          <Shield className="w-5 h-5 text-white" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <div className="text-base font-bold text-slate-900 tracking-tight truncate">
            Enterprise AI Hub
          </div>
          <div className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500" />
            On-Prem vLLM · Local
          </div>
        </div>
      </button>

      {/* Primary New Chat button */}
      <div className="p-3">
        <button
          type="button"
          onClick={onNewChat}
          className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition shadow-sm"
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
              className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-semibold transition ${
                active
                  ? "bg-blue-50 text-blue-800 border border-blue-200"
                  : "text-slate-700 hover:text-slate-900 hover:bg-slate-100 border border-transparent"
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${active ? "text-blue-600" : "text-slate-500"}`}
                aria-hidden="true"
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Persistent Chat History */}
      <div className="mt-5 px-3 pb-3 flex-1 min-h-0 flex flex-col">
        <div className="px-2 mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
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
                      ? "bg-blue-50 border border-blue-200"
                      : "hover:bg-slate-100 border border-transparent"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectSession(s.thread_id)}
                    className="flex-1 min-w-0 text-left px-2.5 py-2"
                  >
                    <div
                      className={`truncate text-sm ${
                        isCurrent ? "font-semibold text-blue-900" : "font-medium text-slate-800"
                      }`}
                    >
                      {s.title}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      {new Date(s.updated_at).toLocaleDateString("ko-KR")}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteSession(s.thread_id)}
                    aria-label={`대화 삭제: ${s.title}`}
                    className="p-1.5 mr-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Logged-in user profile docked at sidebar bottom */}
      <div className="shrink-0 p-3 border-t border-slate-200 bg-slate-50/70 space-y-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-full bg-blue-50 border border-blue-200 flex items-center justify-center text-sm font-bold text-blue-700 shrink-0">
            {user.display_name.slice(0, 1)}
          </div>
          <div className="min-w-0 leading-tight">
            <div className="text-sm font-bold text-slate-900 truncate">
              {user.display_name}
              <span className="ml-1 text-xs font-normal text-slate-500">
                ({user.username})
              </span>
            </div>
            <div className="text-xs text-slate-600 truncate">
              <span>{user.department}</span>
              <span className="mx-1">·</span>
              <span className="text-blue-700 font-semibold">{ROLE_LABEL[user.role]}</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {user.allowed_security_levels.map((lv) => (
            <span
              key={lv}
              className={`text-xs px-2 py-0.5 rounded font-semibold ${
                lv === "confidential"
                  ? "bg-rose-50 text-rose-800 border border-rose-300"
                  : lv === "internal"
                    ? "bg-amber-50 text-amber-800 border border-amber-300"
                    : "bg-slate-100 text-slate-700 border border-slate-300"
              }`}
            >
              {lv}
            </span>
          ))}
        </div>

        <button
          type="button"
          onClick={onLogout}
          className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 border border-slate-300 transition"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          로그아웃
        </button>
      </div>
    </aside>
  );
}
