"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Search, ShieldCheck } from "lucide-react";
import { AuditLogItem, fetchAuditLogs } from "@/lib/api";

export default function AuditTab() {
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [department, setDepartment] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setLogs(
        await fetchAuditLogs({
          limit: 50,
          department: department || undefined,
          search: search.trim() || undefined,
        })
      );
    } catch {
      // Keep previous view on transient failure
    } finally {
      setLoading(false);
    }
  }, [department, search]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-5">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="audit-dept-filter" className="block text-[11px] text-slate-400 mb-1">
              부서 필터
            </label>
            <select
              id="audit-dept-filter"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:border-sky-500"
            >
              <option value="">전체 부서</option>
              <option value="admin">admin (행정/민원)</option>
              <option value="policy">policy (법령/보안규정)</option>
              <option value="hr">hr (인사/복무)</option>
            </select>
          </div>
          <div>
            <label htmlFor="audit-search-input" className="block text-[11px] text-slate-400 mb-1">
              질의 또는 사용자 ID 검색
            </label>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                id="audit-search-input"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="검색어 입력..."
                className="bg-slate-950 border border-slate-700 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-sky-500 w-60"
              />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <p className="text-[11px] text-slate-400 hidden md:block">
            Kafka(<code className="text-sky-300">agent.audit.logs</code>) → Audit Consumer → PostgreSQL
          </p>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs text-slate-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            새로고침
          </button>
        </div>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="audit-table-caption"
          className="table-wrapper"
        >
          <table className="w-full text-xs text-left border-collapse">
            <caption
              id="audit-table-caption"
              className="text-left px-5 py-3.5 text-sm font-semibold text-white border-b border-slate-800 bg-slate-950/60"
            >
              보안 감사 로그 내역 ({logs.length}건)
            </caption>
            <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
              <tr>
                <th scope="col" className="px-3 py-3">ID</th>
                <th scope="col" className="px-3 py-3">시각</th>
                <th scope="col" className="px-3 py-3">사용자 / 부서</th>
                <th scope="col" className="px-3 py-3">마스킹된 질의</th>
                <th scope="col" className="px-3 py-3">참조 문서</th>
                <th scope="col" className="px-3 py-3">Rerank</th>
                <th scope="col" className="px-3 py-3">검증</th>
                <th scope="col" className="px-3 py-3">지연</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-slate-200">
              {logs.map((l) => (
                <tr key={l.id} className="hover:bg-slate-800/40">
                  <th scope="row" className="px-3 py-2.5 font-mono font-normal text-slate-400">
                    #{l.id}
                  </th>
                  <td className="px-3 py-2.5 whitespace-nowrap text-slate-400 font-mono text-[11px]">
                    {new Date(l.event_time).toLocaleString("ko-KR")}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span className="font-medium text-slate-100">{l.user_id}</span>
                    <span className="ml-1 text-slate-500">({l.department})</span>
                  </td>
                  <td className="px-3 py-2.5 max-w-xs truncate">
                    {l.pii_masked && (
                      <span className="mr-1.5 px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800/60 text-[10px]">
                        PII
                      </span>
                    )}
                    {l.masked_query}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-sky-300 max-w-xs truncate">
                    {l.cited_doc_ids.length > 0 ? l.cited_doc_ids.join(", ") : "-"}
                  </td>
                  <td className="px-3 py-2.5 font-mono">{l.top_rerank_score.toFixed(3)}</td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 ${
                        l.hallucination_passed ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      {l.hallucination_passed ? "GROUNDED" : "CHECK"}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-slate-400">{l.latency_ms}ms</td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                    조건에 해당하는 감사 로그가 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
