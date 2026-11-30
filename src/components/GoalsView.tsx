"use client";

import { ArrowLeft, Check, LoaderCircle, ListTodo, Send, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type GoalViewClient } from "@/lib/client/api";
import { goalTaskDependencies } from "@/lib/client/goals";
import type { TaskEvent, TaskRecord, TaskStatus } from "@/lib/shared/types";
import { useApp } from "./OpenCrewBotApp";

function terminal(status: TaskStatus) {
  return status === "succeeded" || status === "failed" || status === "cancelled" || status === "timed-out";
}

function statusTone(status: TaskStatus) {
  return status === "succeeded" ? "text-ok" : status === "failed" || status === "timed-out" ? "text-danger" : status === "running" ? "text-accent" : "text-mute";
}

function TaskCard({ task, view, onCancel, history, onLoadHistory }: {
  task: TaskRecord;
  view: GoalViewClient;
  onCancel: (id: string) => void;
  history?: TaskEvent[];
  onLoadHistory: (id: string) => void;
}) {
  const { state } = useApp();
  const agent = state.bots.find((bot) => bot.id === task.agentId);
  const dependsOn = goalTaskDependencies(task, view.tasks);
  return (
    <article className="rounded-2xl bg-raised p-4 ring-1 ring-line" data-task-id={task.id}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-ink">{task.title}</h3>
          <p className="mt-1 text-[12.5px] text-mute">Assigned to {agent?.name ?? task.agentId}</p>
        </div>
        <span className={`shrink-0 text-[12px] font-medium ${statusTone(task.status)}`} aria-label={`Status: ${task.status}`}>{task.status}</span>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-faint">
        <span>Depends on: {dependsOn.length ? dependsOn.join(", ") : "None"}</span>
        <span>Requires approval: {task.requiresApproval ? "Yes" : "No"}</span>
      </div>
      {!terminal(task.status) && (
        <button type="button" onClick={() => onCancel(task.id)} className="mt-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] text-danger ring-1 ring-line hover:bg-danger-soft">
          <X size={13} /> Cancel task
        </button>
      )}
      {(task.output || task.error) && (
        <details className="mt-3 border-t border-line pt-2">
          <summary className="cursor-pointer text-[12.5px] text-mute">Output and errors</summary>
          {task.output && <pre className="mt-2 whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-ink">{task.output}</pre>}
          {task.error && <p className="mt-2 whitespace-pre-wrap text-[13px] text-danger">{task.error}</p>}
        </details>
      )}
      <details className="mt-2 border-t border-line pt-2" onToggle={(event) => { if (event.currentTarget.open && !history) onLoadHistory(task.id); }}>
        <summary className="cursor-pointer text-[12.5px] text-mute">Task history</summary>
        {history ? history.length ? (
          <ol className="mt-2 space-y-2 text-[12px] text-faint">
            {history.map((event) => <li key={event.id}>{event.timestamp} · {event.from ?? "created"} → {event.to}: {event.reason}</li>)}
          </ol>
        ) : <p className="mt-2 text-[12px] text-faint">No status changes recorded yet.</p> : <p className="mt-2 text-[12px] text-faint">Loading history…</p>}
      </details>
    </article>
  );
}

export function GoalsView() {
  const { state, setView, toast } = useApp();
  const [goalText, setGoalText] = useState("");
  const [instruction, setInstruction] = useState("");
  const [goal, setGoal] = useState<GoalViewClient | null>(null);
  const [histories, setHistories] = useState<Record<string, TaskEvent[]>>({});
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const modeLabel = state.status?.mock ? "MOCK" : "LIVE";

  const refreshGoal = async (id: string) => {
    const response = await api.getGoal(id);
    setGoal(response.goal);
  };

  useEffect(() => {
    if (!goal || goal.plan.status !== "running") return;
    let active = true;
    const timer = window.setInterval(() => {
      void api.getGoal(goal.plan.id).then(({ goal: latest }) => { if (active) setGoal(latest); }).catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Couldn't refresh goal status.");
      });
    }, 1500);
    return () => { active = false; window.clearInterval(timer); };
  }, [goal?.plan.id, goal?.plan.status]);

  const submitGoal = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!goalText.trim() || working) return;
    setWorking(true);
    setError(null);
    try {
      const response = await api.createGoal(goalText.trim());
      setGoal(response.goal);
      setHistories({});
      setGoalText("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't create the goal.");
    } finally { setWorking(false); }
  };

  const approve = async () => {
    if (!goal || working) return;
    setWorking(true);
    setError(null);
    try { await refreshGoal((await api.approveGoal(goal.plan.id)).goal.plan.id); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Couldn't approve the plan."); }
    finally { setWorking(false); }
  };

  const cancelTask = async (taskId: string) => {
    try {
      await api.cancelTask(taskId);
      if (goal) await refreshGoal(goal.plan.id);
    } catch (reason) { toast(reason instanceof Error ? reason.message : "Couldn't cancel the task."); }
  };

  const loadHistory = async (taskId: string) => {
    try {
      const result = await api.getTask(taskId);
      setHistories((previous) => ({ ...previous, [taskId]: result.history }));
    } catch (reason) { toast(reason instanceof Error ? reason.message : "Couldn't load task history."); }
  };

  const sendInstruction = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!goal || !instruction.trim() || working) return;
    setWorking(true);
    setError(null);
    try {
      const { goal: updated } = await api.instructGoal(goal.plan.id, instruction.trim());
      setGoal(updated);
      setHistories({});
      setInstruction("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Couldn't update the goal."); }
    finally { setWorking(false); }
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col overflow-y-auto">
      <header className="sticky top-0 z-10 flex min-h-16 items-center gap-3 border-b border-line bg-app/95 px-4 backdrop-blur">
        <button type="button" onClick={() => setView("chat")} className="rounded-full p-2 text-mute hover:bg-hover hover:text-ink" aria-label="Back to chats"><ArrowLeft size={18} /></button>
        <ListTodo size={18} className="text-accent" />
        <h1 className="text-[16px] font-semibold">Goals</h1>
        <span className="ml-auto rounded-full bg-raised px-2.5 py-1 text-[11px] font-semibold tracking-wide text-mute ring-1 ring-line">{modeLabel}</span>
      </header>

      <div className="mx-auto w-full max-w-[900px] space-y-5 px-4 py-6">
        <form onSubmit={submitGoal} className="rounded-2xl bg-raised p-4 ring-1 ring-line">
          <label htmlFor="goal-input" className="mb-2 block text-[13px] font-medium text-mute">What should the team accomplish?</label>
          <textarea id="goal-input" rows={3} value={goalText} onChange={(event) => setGoalText(event.target.value)} placeholder="Research competitors and prepare a launch brief…"
            className="w-full resize-y rounded-xl bg-app px-3.5 py-3 text-[14px] text-ink ring-1 ring-line placeholder:text-faint focus:outline-none focus:ring-accent" />
          <div className="mt-3 flex justify-end">
            <button type="submit" disabled={!goalText.trim() || working} className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-2 text-[13px] font-medium text-accent-ink disabled:opacity-50">
              {working ? <LoaderCircle size={15} className="animate-spin" /> : <Send size={14} />} Create plan
            </button>
          </div>
        </form>

        {error && <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-[13px] text-danger">{error}</p>}

        {goal && (
          <div className="space-y-4">
            <section className="rounded-2xl bg-raised p-4 ring-1 ring-line">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><p className="text-[11px] font-semibold tracking-wide text-faint uppercase">{modeLabel} plan · {goal.plan.status}</p><h2 className="mt-1 text-[17px] font-semibold text-ink">{goal.plan.goal}</h2></div>
                {goal.plan.status === "pending-approval" && <button type="button" onClick={() => void approve()} disabled={working} className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-[13px] font-medium text-accent-ink disabled:opacity-50"><Check size={15} /> Approve plan</button>}
              </div>
            </section>

            <div className="space-y-3">
              {goal.tasks.filter((task) => task.id !== goal.plan.deliverableTaskId).map((task) => <TaskCard key={task.id} task={task} view={goal} onCancel={cancelTask} history={histories[task.id]} onLoadHistory={loadHistory} />)}
            </div>

            {goal.plan.status === "running" && (
              <form onSubmit={sendInstruction} className="rounded-2xl bg-raised p-4 ring-1 ring-line">
                <label htmlFor="goal-instruction" className="mb-2 block text-[13px] font-medium text-mute">Change the plan while it runs</label>
                <textarea id="goal-instruction" rows={2} value={instruction} onChange={(event) => setInstruction(event.target.value)} placeholder="Add a pricing comparison and skip the email draft…"
                  className="w-full resize-y rounded-xl bg-app px-3.5 py-3 text-[14px] text-ink ring-1 ring-line placeholder:text-faint focus:outline-none focus:ring-accent" />
                <div className="mt-3 flex justify-end"><button type="submit" disabled={!instruction.trim() || working} className="rounded-full px-4 py-2 text-[13px] text-ink ring-1 ring-line hover:bg-hover disabled:opacity-50">Send instruction</button></div>
              </form>
            )}

            {goal.deliverable && (
              <section className="rounded-2xl bg-raised p-4 ring-1 ring-line">
                <p className="text-[11px] font-semibold tracking-wide text-faint uppercase">{goal.plan.status === "partial" ? "Partial deliverable" : "Final deliverable"} · {modeLabel}</p>
                {goal.deliverable.status === "succeeded" ? <div className="mt-2 whitespace-pre-wrap text-[14px] leading-relaxed text-ink">{goal.deliverable.output}</div>
                  : goal.deliverable.error ? <p className="mt-2 text-[13px] text-danger">{goal.deliverable.error}</p>
                    : <p className="mt-2 text-[13px] text-mute">Consolidating task results…</p>}
              </section>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
