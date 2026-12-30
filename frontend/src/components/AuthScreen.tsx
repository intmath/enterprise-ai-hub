"use client";

import { useState } from "react";
import { LogIn, Shield, UserPlus } from "lucide-react";
import { AuthUser, login, signup } from "@/lib/api";

interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

export default function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [department, setDepartment] = useState<"admin" | "policy" | "hr">("admin");
  const [role, setRole] = useState<"staff" | "engineer" | "security_admin">("engineer");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const switchMode = (next: "login" | "signup") => {
    setMode(next);
    setError("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const user =
        mode === "login"
          ? await login({ username: username.trim(), password })
          : await signup({
              username: username.trim(),
              display_name: displayName.trim(),
              password,
              department,
              role,
            });
      onAuthenticated(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "요청 처리에 실패했습니다.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen w-full bg-slate-50 text-slate-900 flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-8 shadow-lg">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 flex items-center justify-center shadow-sm">
            <Shield className="w-5 h-5 text-white" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Enterprise AI Hub
            </h1>
            <p className="text-sm text-slate-600">
              온프레미스 AI Agent 포털
            </p>
          </div>
        </div>

        {/* Mode toggle */}
        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200 mb-6">
          <button
            type="button"
            onClick={() => switchMode("login")}
            aria-pressed={mode === "login"}
            className={`py-2 rounded-lg text-sm font-semibold transition inline-flex items-center justify-center gap-1.5 ${
              mode === "login"
                ? "bg-blue-600 text-white shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <LogIn className="w-4 h-4" aria-hidden="true" />
            로그인
          </button>
          <button
            type="button"
            onClick={() => switchMode("signup")}
            aria-pressed={mode === "signup"}
            className={`py-2 rounded-lg text-sm font-semibold transition inline-flex items-center justify-center gap-1.5 ${
              mode === "signup"
                ? "bg-blue-600 text-white shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <UserPlus className="w-4 h-4" aria-hidden="true" />
            회원가입
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-300 text-rose-800 text-sm"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="auth-username"
              className="block text-sm font-semibold text-slate-700 mb-1.5"
            >
              아이디
            </label>
            <input
              id="auth-username"
              type="text"
              required
              minLength={3}
              maxLength={32}
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="영문·숫자·._- (3~32자)"
              className="w-full rounded-lg bg-white border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
            />
          </div>

          {mode === "signup" && (
            <div>
              <label
                htmlFor="auth-display-name"
                className="block text-sm font-semibold text-slate-700 mb-1.5"
              >
                사용자 이름
              </label>
              <input
                id="auth-display-name"
                type="text"
                required
                maxLength={40}
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="포털에 표시될 이름"
                className="w-full rounded-lg bg-white border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="auth-password"
              className="block text-sm font-semibold text-slate-700 mb-1.5"
            >
              비밀번호
            </label>
            {mode === "signup" && (
              <p id="auth-password-hint" className="text-xs text-slate-600 mb-1.5">
                8자 이상 입력해 주세요. (모든 문자 및 특수문자 사용 가능)
              </p>
            )}
            <input
              id="auth-password"
              type="password"
              required
              minLength={mode === "signup" ? 8 : 1}
              maxLength={128}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              aria-describedby={mode === "signup" ? "auth-password-hint" : undefined}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg bg-white border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
            />
          </div>

          {mode === "signup" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="auth-department"
                  className="block text-sm font-semibold text-slate-700 mb-1.5"
                >
                  소속 부서
                </label>
                <select
                  id="auth-department"
                  value={department}
                  onChange={(e) =>
                    setDepartment(e.target.value as "admin" | "policy" | "hr")
                  }
                  className="w-full rounded-lg bg-white border border-slate-300 px-2.5 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
                >
                  <option value="admin">admin (행정/민원)</option>
                  <option value="policy">policy (법령/보안규정)</option>
                  <option value="hr">hr (인사/복무)</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="auth-role"
                  className="block text-sm font-semibold text-slate-700 mb-1.5"
                >
                  직무 권한
                </label>
                <select
                  id="auth-role"
                  value={role}
                  onChange={(e) =>
                    setRole(e.target.value as "staff" | "engineer" | "security_admin")
                  }
                  className="w-full rounded-lg bg-white border border-slate-300 px-2.5 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
                >
                  <option value="staff">일반 사원 (대외비 차단)</option>
                  <option value="engineer">인가 담당자 (대외비 열람)</option>
                  <option value="security_admin">정보보안 관리자 (승인)</option>
                </select>
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full mt-2 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-sm font-semibold text-white transition"
          >
            {submitting
              ? "처리 중..."
              : mode === "login"
                ? "로그인"
                : "계정 생성 및 시작"}
          </button>
        </form>

        <p className="mt-5 text-xs text-slate-500 text-center">
          Argon2id 비밀번호 해싱 · HttpOnly 세션 · 서버측 RBAC 및 CSRF 보호 적용
        </p>
      </div>
    </main>
  );
}
