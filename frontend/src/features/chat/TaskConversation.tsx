import { tr } from '../../lib/language.ts';
import { useRunRecord } from '@/hooks/useRunRecord';
import { AgentDeliveryPanel } from '@/components/AgentDeliveryPanel';
import { AgentRunTimeline } from '@/components/AgentRunTimeline';
import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpRight, RotateCcw } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AgentActions } from '@/components/AgentActions';
import { AgentResultView } from '@/components/AgentTaskRecord';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/ui/feedback';
import { useInspector } from '@/components/workbench/Inspector';
import { RunStatus, RunTimeline } from '@/components/workbench/RunTimeline';
import { ViewHeader } from '@/components/workbench/ViewHeader';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { projectSourceKey } from '@/features/codelens/source-queries';
import { useBackend } from '@/hooks/useBackend';
import { api, errMessage, type WorkspaceRun } from '@/lib/api';
import { chatCapabilityBlocker, selectedChatModel } from '@/lib/model-capabilities';
import { isRunActive, RUN_STATUS_LABEL, taskKindLabel, workspaceRunDestination } from '@/lib/task-client';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { newMsgId, useChatPersistence, useChatStore } from './chat-store';
import { useGenerationStore } from './chat-runtime';
import { MessageBubble } from './MessageBubble';
import { maxCitationSnapshots } from './chat-backup';
import { messageCitationIndex } from './message-citations';
import { recipientScope } from './collaboration/history';
import { localDestination } from './collaboration/plan';

function taskResult(run: WorkspaceRun) {
  const result = run.result && typeof run.result === 'object' ? run.result as Record<string, unknown> : {};
  const text = result.answer ?? result.content;
  return typeof text === 'string' ? text : '';
}

export function TaskConversation({ runId }: { runId: string }) {
  const navigate = useNavigate();
  const { openInspection } = useInspector();
  const tasks = useQueryClient();
  const { models, modelsReady } = useBackend();
  const workspace = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId));
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const workspaceId = workspace?.id ?? '';
  const ready = useChatPersistence(state => state.ready);
  const generation = useGenerationStore(state => state.active);
  const validId = /^[a-zA-Z0-9_-]{1,128}$/.test(runId);
  const observation = useRunRecord(workspaceId, runId, workspaceReady && validId);
  const snapshot = observation.data;
  const [controlError, setError] = useState('');
  const error = !validId ? tr("任务标识无效。") : controlError ||
    (observation.error ? tr("任务观察已断开，后台任务未被取消。 {0}", errMessage(observation.error)) : '');
  const refresh = () => { setError(''); if (validId) void observation.refetch(); };
  const [stopping, setStopping] = useState(false);
  const [switching, setSwitching] = useState(false);
  const run = snapshot?.run;
  const events = snapshot?.events ?? [];
  const session = useChatStore(state => state.sessions.find(item => item.id === run?.session_id && (item.workspaceId ?? 'local') === workspaceId));
  const active = Boolean(run && isRunActive(run));
  const liveConversation = active && generation?.sessionId === session?.id && generation?.workspaceId === workspaceId;
  const originAssistant = session?.messages.findIndex(message => message.agentRunId === runId) ?? -1;
  const question = originAssistant > 0 ? session?.messages[originAssistant - 1] : undefined;

  useEffect(() => {
    if (!run || isRunActive(run)) return;
    void tasks.invalidateQueries({ queryKey: ['workspace-tasks', workspaceId] });
    if (run.kind === 'index' && run.status === 'completed' && useWorkspaceStore.getState().activeId === workspaceId) {
      void useWorkspaceStore.getState().refresh().then(() => {
        void tasks.invalidateQueries({ queryKey: projectSourceKey(workspaceId) });
      }).catch(() => {});
    }
  }, [run?.id, run?.kind, run?.status, tasks, workspaceId]);

  const showRun = run?.workspace_id === workspaceId ? run : undefined;
  const goal = showRun?.goal || (question?.role === 'user' ? question.content : '') || showRun?.title || '';
  const recordMessage = session?.messages[originAssistant];
  const answer = recordMessage?.writing?.entries.length ? recordMessage.content : showRun ? taskResult(showRun) : '';
  const record = showRun?.collaboration;
  const citations = [...messageCitationIndex(record?.citations, workspaceId).values()]
    .filter(c => c.excerpt.length <= 20000 && c.title.length <= 20000).slice(0, maxCitationSnapshots);
  const currentModel = selectedChatModel(models, session?.modelId ?? '', workspace?.default_model_id);
  const originalModel = showRun?.model_id ? models.find(model => model.id === showRun.model_id) : undefined;
  const targetModel = session || !showRun?.model_id ? currentModel : originalModel;
  const pathChanged = Boolean(showRun?.project && showRun.project.path !== workspace?.project_path);
  const indexChanged = Boolean(showRun?.project && showRun.project.id !== workspace?.project_id);
  const originalUnavailable = Boolean(showRun?.model_id && (!originalModel || originalModel.enabled === false));
  const destination = showRun ? workspaceRunDestination(showRun) : null;

  function inspectRun(trigger: HTMLButtonElement) {
    if (!showRun || useWorkspaceStore.getState().activeId !== workspaceId) return;
    const planning = events.filter(event => event.phase === 'planning' && event.message);
    openInspection({
      title: showRun.title || tr("任务详情"),
      description: taskKindLabel(showRun),
      content: <>
        {goal && <section className="space-y-2"><h3 className="font-semibold">{tr("目标")}</h3><p className="whitespace-pre-wrap wrap-anywhere">{goal}</p></section>}
        {planning.length > 0 && <section className="space-y-2"><h3 className="font-semibold">{tr("计划阶段记录")}</h3><ul className="space-y-1">
          {planning.map(event => <li key={event.seq}>{event.message}</li>)}
        </ul></section>}
        <section className="space-y-2"><h3 className="font-semibold">{tr("项目与模型")}</h3><dl className="grid gap-2 text-label">
          <div><dt className="text-text-3">{tr("运行时项目")}</dt><dd className="font-mono wrap-anywhere">{showRun.project ? showRun.project.path || tr("无项目文件夹") : tr("旧记录未保存项目快照")}</dd></div>
          <div><dt className="text-text-3">{tr("索引版本")}</dt><dd className="font-mono wrap-anywhere">{showRun.project?.id || tr("无可用快照")}</dd></div>
          <div><dt className="text-text-3">{tr("模型")}</dt><dd>{originalModel?.name || showRun.model_id || tr("无")}{originalUnavailable ? (" " + tr("· 当前不可用")) : ''}</dd></div>
        </dl></section>
      </>,
    }, trigger);
  }

  async function cancelRun() {
    if (!showRun || !active || stopping || useWorkspaceStore.getState().activeId !== workspaceId) return;
    setStopping(true);
    try {
      await api.cancelWorkspaceRun(showRun.id);
      refresh();
    } catch (problem) {
      setError(errMessage(problem));
    } finally {
      setStopping(false);
    }
  }

  async function followUp() {
    if (!showRun || pathChanged || switching || generation || useWorkspaceStore.getState().activeId !== workspaceId) return;
    const chat = useChatStore.getState();
    if (session) {
      if (showRun.status === 'completed' && answer && recordMessage && !recordMessage.content && !recordMessage.streaming && recordMessage.status !== 'cancelled') {
        chat.updateMessage(session.id, recordMessage.id, { content: answer, status: 'completed', error: undefined,
          ...(citations.length ? { citations, contextCount: citations.length } : {}) });
      }
      chat.setActive(session.id);
      const messageId = session.messages[originAssistant]?.id;
      navigate(NOTEBOOK_ROUTES.chat, { state: messageId ? { historySelection: { sessionId: session.id, messageId } } : null });
      return;
    }
    if (!targetModel || chatCapabilityBlocker(targetModel, false)) return;
    const id = chat.newSession();
    if (!id) return;
    setSwitching(true);
    setError('');
    if (!await useChatStore.getState().setModel(targetModel.id)) {
      if (useChatStore.getState().activeId === id) setError(useChatStore.getState().modelSelectionError ?? tr("无法恢复任务模型"));
      setSwitching(false);
      return;
    }
    setSwitching(false);
    if (useWorkspaceStore.getState().activeId !== workspaceId || useChatStore.getState().activeId !== id) return;
    const scope = record ? recipientScope(targetModel) : undefined;
    const metadata = record && scope ? { collaborationMode: record.mode,
      shareScope: { ...scope, localOnly: record.local_only },
      sourceProjectPath: showRun.project?.path, evidenceSnapshotOnly: record.history } : {};
    chat.appendMessage(id, { id: newMsgId(), role: 'user', content: goal.slice(0, 3000), createdAt: Date.now(), ...metadata });
    if (showRun.kind === 'agent') {
      const previousTask = tr('历史任务状态：{0}。', RUN_STATUS_LABEL[showRun.status]) + (showRun.error ? '\n' + tr('运行记录：{0}', showRun.error.slice(0, 1000)) : '');
      const conclusion = answer ? '\n\n' + tr('模型结论：') + '\n' + answer.slice(0, 5000) : '';
      chat.appendMessage(id, { id: newMsgId(), role: 'assistant', content: previousTask + conclusion, agentRunId: showRun.id, createdAt: Date.now(),
        ...metadata, ...(record ? { agentEngine: 2, citations } : {}) });
    } else if (answer) {
      chat.appendMessage(id, { id: newMsgId(), role: 'assistant', content: answer.slice(0, 5000), createdAt: Date.now() });
    }
    navigate(NOTEBOOK_ROUTES.chat);
  }

  return <>
    <ViewHeader title={showRun?.title || tr("任务记录")} description={workspace?.name} actions={<>
      <Button asChild variant="ghost" size="sm"><Link to={NOTEBOOK_ROUTES.chat}><ArrowLeft aria-hidden="true" />{tr("返回对话")}</Link></Button>
      {showRun && <>
        <Button type="button" variant="outline" size="sm" onClick={event => inspectRun(event.currentTarget)}>{tr("查看任务详情")}</Button>
        <span role="status"><RunStatus status={showRun.status} /></span>
      </>}
    </>} />
    <div className="min-h-0 flex-1 overflow-y-auto" aria-label={tr("任务对话")}>
      <div className="mx-auto max-w-4xl p-4 sm:p-6">
        {error && <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-ui text-signal">{error}
          {validId && <Button size="sm" variant="ghost" disabled={observation.isFetching} onClick={() => refresh()}>
            {observation.error ? tr("重连任务") : tr("重试读取")}</Button>}</div>}
        {!showRun && !error && <LoadingState label={tr("正在读取任务…")} />}
        {showRun && <RunTimeline run={showRun} events={events} goal={goal}
          approvals={showRun.engine_version === 2 ? <><AgentDeliveryPanel run={showRun} events={events} controls showAnswer={false} />{!record && events.length > 0 && <details className="ns-well min-w-0 rounded-control border border-border-seam p-3"><summary className="cursor-pointer">{tr("过程与产物")}</summary><AgentRunTimeline events={events} /></details>}</> : showRun.kind === 'agent' && <AgentActions key={runId} workspaceId={workspaceId} runId={runId} taskActive={active} projectPath={showRun.project?.path} />}
          progressAction={showRun.engine_version !== 2 && active && <div><Button variant="outline" size="sm" disabled={stopping} onClick={() => void cancelRun()}>{tr("取消任务")}</Button></div>}
          result={<>
            {answer && (record ? <MessageBubble workspaceId={workspaceId} message={{
              id: showRun.id, content: answer, role: 'assistant', status: 'completed', collaborationMode: record.mode,
              citations: record.citations, createdAt: Date.parse(showRun.created_at), sourceProjectPath: showRun.project?.path,
              evidenceSnapshotOnly: record.history,
            }} /> : <p className="text-answer whitespace-pre-wrap wrap-anywhere">{answer}</p>)}
            {showRun.error && <p role="alert" className="text-ui text-signal">{showRun.error}</p>}
            {!answer && !showRun.error && <p className="text-ui text-text-2">{active ? tr("任务完成后在这里显示结果。") : RUN_STATUS_LABEL[showRun.status]}</p>}
            {destination && <Button asChild variant="link" size="sm" className="w-fit px-0"><Link to={destination}>{tr("打开产物")} <ArrowUpRight aria-hidden="true" /></Link></Button>}
            {showRun.engine_version !== 2 && showRun.kind === 'agent' && (events.length > 0 || showRun.result != null) && <details className="ns-shell rounded-control border border-border-seam p-3">
              <summary className="cursor-pointer text-ui">{tr("调用记录与证据")}</summary>
              <AgentResultView result={showRun.result} events={events} showAnswer={false} showSteps={false}
                workspaceId={showRun.project && !pathChanged && !indexChanged ? workspaceId : undefined} />
            </details>}
            {showRun.result != null && showRun.kind !== 'agent' && <details className="ns-shell rounded-control border border-border-seam p-3">
              <summary className="cursor-pointer text-ui">{tr("查看结果记录")}</summary>
              <pre className="ns-well mt-3 max-h-60 overflow-auto rounded-control p-3 font-mono text-label whitespace-pre-wrap wrap-anywhere">{JSON.stringify(showRun.result, null, 2)}</pre>
            </details>}
            {!active && <div className="mt-2 space-y-2">
              <p className="text-label text-text-2">{pathChanged ? tr("项目目录已变化。此处保留原始记录，继续前请恢复原项目目录。") : session ? tr("继续使用原对话。文件内容以对话中的附件快照及当前项目版本为准。") : tr("继续时带入任务目标与回答摘要。附件及审批需重新确认。")}</p>
              {indexChanged && !pathChanged && <p className="text-label text-warn">{tr("项目索引版本已变化。")}</p>}
              {!showRun.project && <p className="text-label text-warn">{tr("旧记录缺少项目版本信息，继续时使用当前项目。")}</p>}
              {modelsReady && (originalUnavailable || session && showRun.model_id && targetModel?.id !== showRun.model_id) && <p className="text-label text-warn">{tr("原任务模型")}{originalUnavailable ? tr("当前不可用") : tr("与当前会话配置不同")}。{targetModel && !chatCapabilityBlocker(targetModel, false) ? tr("将使用 {0}。", targetModel.name || targetModel.model_name) : tr("可在打开的对话中选择模型。")}</p>}
              <div className="flex flex-wrap gap-2">
                <Button disabled={!ready || pathChanged || !!generation || switching || !session && (!!chatCapabilityBlocker(targetModel, false) ||
                  !!record && (record.history || record.local_only && !localDestination(targetModel)))} onClick={() => void followUp()}>{switching ? tr("正在连接…") : tr("继续追问")}</Button>
                {showRun.kind === 'agent' && <Button variant="outline" disabled={!ready || pathChanged || !!generation} onClick={() => {
                  const id = useChatStore.getState().newSession();
                  if (id) navigate(NOTEBOOK_ROUTES.tasks + '?task=new', { state: { taskGoal: goal, taskSessionId: id,
                    collaborationTeam: record ? { mode: record.mode, localOnly: record.local_only,
                      roles: record.roles.map(r => ({ modelId: r.model_id, duty: r.duty, preference: r.preference, optional: r.optional })) } : undefined } });
                }}><RotateCcw aria-hidden="true" />{tr("调整后重新发起")}</Button>}
              </div>
            </div>}
            {liveConversation && <Button asChild variant="ghost" size="sm" className="w-fit"><Link to={NOTEBOOK_ROUTES.chat} onClick={() => { if (session) useChatStore.getState().setActive(session.id); }}>{tr("返回运行中的对话")}</Link></Button>}
          </>}
        />}
      </div>
    </div>
  </>;
}
