"use client";

import { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, ShieldAlert, Wrench } from "lucide-react";
import type { ToolTraceEntry } from "./types";

interface ToolCallTraceProps {
  traces: ToolTraceEntry[];
}

function formatCompactArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (entries.length === 0) return "{}";
  try {
    const raw = JSON.stringify(args);
    return raw.length > 96 ? `${raw.slice(0, 93)}...` : raw;
  } catch {
    return "{}";
  }
}

export function ToolCallTrace({ traces }: ToolCallTraceProps) {
  const [expanded, setExpanded] = useState(false);

  if (!traces || traces.length === 0) {
    return null;
  }

  const blockedCount = traces.filter((t) => t.ok === false).length;

  return (
    <div className="mb-2 rounded-xl border border-stone-200 bg-stone-50/90 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-stone-600 hover:bg-stone-100/80 rounded-xl transition-colors"
      >
        <span className="flex items-center gap-1.5 font-medium text-stone-700">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-stone-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-stone-400" />
          )}
          <Wrench className="h-3.5 w-3.5 text-orange-600" />
          <span>
            {traces.length} tool {traces.length === 1 ? "call" : "calls"}
          </span>
          {blockedCount > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
              <ShieldAlert className="h-3 w-3" />
              {blockedCount} blocked
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
              <CheckCircle2 className="h-3 w-3" />
              All OK
            </span>
          )}
        </span>
        <span className="text-[11px] text-stone-400">
          {expanded ? "Hide trace" : "Inspect trace"}
        </span>
      </button>

      {expanded && (
        <div className="divide-y divide-stone-200/80 border-t border-stone-200/80">
          {traces.map((trace) => {
            // Strictly derive Guardrail Blocked vs OK from result.ok === false
            const isBlocked = trace.ok === false;
            return (
              <div key={trace.id} className="px-3 py-2 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono font-semibold text-stone-800">
                      {trace.tool_name}
                    </span>
                    <span
                      className={
                        isBlocked
                          ? "inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-rose-700"
                          : "inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700"
                      }
                    >
                      {isBlocked ? (
                        <>
                          <ShieldAlert className="h-2.5 w-2.5" />
                          Guardrail Blocked
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="h-2.5 w-2.5" />
                          OK
                        </>
                      )}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-stone-400">
                    {trace.duration_ms}ms
                  </span>
                </div>

                <div className="font-mono text-[11px] text-stone-500 break-all">
                  {formatCompactArgs(trace.args)}
                </div>

                {isBlocked && (trace.error_code || trace.error_message) && (
                  <div className="rounded-lg bg-rose-50 px-2 py-1 text-[11px] text-rose-800 border border-rose-200/70">
                    {trace.error_code && (
                      <span className="font-mono font-semibold mr-1.5">
                        {trace.error_code}:
                      </span>
                    )}
                    <span>{trace.error_message}</span>
                  </div>
                )}

                {trace.note && (
                  <div className="text-[11px] text-amber-700 bg-amber-50 px-2 py-1 rounded-lg border border-amber-200/70">
                    {trace.note}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
