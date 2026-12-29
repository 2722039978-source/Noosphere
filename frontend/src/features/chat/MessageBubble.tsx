import { tr } from '../../lib/language.ts';
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode, type RefObject } from "react";
import Markdown, { type Components, type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { Activity, Check, ChevronDown, Copy, Paperclip, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatusDot } from '@/components/ui/status-dot';
import { CitationChip } from '@/components/workbench/CitationChip';
import { maxCitationSnapshots, splitProjectReferences } from './chat-backup';
import type { ContextCitation } from '@/lib/api';
import { selectStreamMessage, useChatStore, type ChatMessage } from "./chat-store";
import { AgentTaskRecord } from '@/components/AgentTaskRecord';
import { MessageEvidence, useOpenMessageCitation } from './MessageEvidence';
import { addNotebookCitations, citationLabel, messageCitationIndex } from './message-citations';
import './message-body.css';

/** 从 ReactNode 提取纯文本 (代码复制用) */
function nodeToText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeToText).join("");
  const el = node as { props?: { children?: ReactNode } };
  return nodeToText(el?.props?.children);
}

function CodeBlock({ children, node: _node, ...props }: ComponentProps<'pre'> & ExtraProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetCopy = useRef<ReturnType<typeof setTimeout>>();
  const plain = useMemo(() => nodeToText(children), [children]);
  const copy = useCallback(async () => {
    clearTimeout(resetCopy.current);
    try {
      await navigator.clipboard.writeText(plain);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
    resetCopy.current = setTimeout(() => setCopyState('idle'), 1500);
  }, [plain]);
  useEffect(() => () => clearTimeout(resetCopy.current), []);

  // children 是 <code className="hljs language-xxx">
  const codeEl = (Array.isArray(children) ? children[0] : children) as
    | { props?: { className?: string } }
    | undefined;
  const lang = String(codeEl?.props?.className || "").match(/language-([\w-]+)/)?.[1] || "";
  const lines = plain.replace(/\n$/, '').split('\n').length;

  return (
    <div className="ns-well overflow-hidden rounded-panel border border-border-seam">
      <div className="ns-shell flex items-center justify-between gap-2 border-b border-border-hairline px-3 py-0.5">
        <span className="flex min-w-0 items-center gap-2 text-meta text-text-3"><span className="truncate font-mono font-medium text-text-2">{lang || tr("代码")}</span><span className="shrink-0">{lines} {tr("行")}</span></span>
        <Button type="button" size="sm" variant="ghost" onClick={() => void copy()}
          className={cn('text-label', copyState === 'failed' && 'text-signal')}>
          {copyState === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copyState === 'copied' ? tr("已复制") : copyState === 'failed' ? tr("复制失败") : tr("复制")}
        </Button>
      </div>
      <pre {...props} style={lines > 40 ? { contentVisibility: 'auto', containIntrinsicBlockSize: `auto ${lines}lh` } : undefined} className="overflow-x-auto p-4 font-mono text-ui text-text-1">
        {children}
      </pre>
    </div>
  );
}

const markdownComponents: Components = {
  pre: CodeBlock,
  code: ({ className, children, node: _node, ...props }) => (
    <code className={cn("font-mono", className)} {...props}>
      {children}
    </code>
  ),
  a: ({ href, children, title }) => (
    <a href={href} title={title} target="_blank" rel="noopener noreferrer" className="text-text-1 underline underline-offset-4">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto rounded-panel border border-border-subtle">
      <table className="w-full text-ui">{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th style={style} className="border-b border-border-subtle bg-secondary px-3 py-2 text-left font-medium">
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="border-b border-border-subtle px-3 py-2">{children}</td>
  ),
};

// Keep partial Markdown readable without repeatedly rebuilding highlighted code trees.
export const RenderMarkdown = memo(function RenderMarkdown({ text, highlight }: { text: string; highlight: boolean }) {
  return <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={highlight ? [rehypeHighlight] : []} components={markdownComponents}>{text}</Markdown>;
});
function MessageMarkdown({ text }: { text: string }) {
  const [sample, setSample] = useState(text);
  const lastPaint = useRef(performance.now());
  useEffect(() => {
    if (sample === text) return;
    // Throttle from the last commit, not the last token. Continuous output
    // must progress and a paused stream should have no repeating timer.
    const commit = () => {
      lastPaint.current = performance.now();
      setSample(text);
    };
    const remaining = (text.length < 1200 ? 80 : 160) - (performance.now() - lastPaint.current);
    if (remaining <= 0) { commit(); return; }
    const timer = setTimeout(commit, remaining);
    return () => clearTimeout(timer);
  }, [sample, text]);
  return <RenderMarkdown text={sample} highlight={false} />;
}

interface Props {
  workspaceId?: string;
  sessionId?: string;
  message: ChatMessage;
  onRegenerate?: () => void;
  highlightRequest?: number;
  scrollContainer?: RefObject<HTMLDivElement>;
}

const noSubscription = () => () => {};

export const MessageBubble = memo(function MessageBubble({ message: snapshot, onRegenerate, highlightRequest, scrollContainer, workspaceId, sessionId }: Props) {
  // Subscribe only for the active reply. Restored history needs no per-message listeners.
  const message = useSyncExternalStore(
    snapshot.streaming && sessionId ? useChatStore.subscribe : noSubscription,
    () => snapshot.streaming && sessionId ? selectStreamMessage(useChatStore.getState(), sessionId, snapshot.id) ?? snapshot : snapshot,
    () => snapshot,
  );
  const isUser = message.role === "user";
  const messageRef = useRef<HTMLDivElement>(null);
  const highlighted = highlightRequest !== undefined;
  const settled = !message.streaming && message.status !== 'preparing' && message.status !== 'streaming';
  const known = useMemo(() => messageCitationIndex(message.citations, workspaceId, message.evidenceSnapshotOnly),
    [message.citations, workspaceId, message.evidenceSnapshotOnly]);
  const openCitation = useOpenMessageCitation(message, workspaceId);
  const citationEffects = useMemo(() => addNotebookCitations(known, settled && (!message.collaborationMode || known.size > 0)),
    [known, settled, message.collaborationMode]);
  const components = useMemo<Components>(() => ({
    ...markdownComponents,
    // A model-generated Markdown image must never trigger an extra network request.
    ...((message.collaborationMode || message.shareScope) && {
      img: ({ alt }: ComponentProps<'img'>) => <span>{alt || tr("图片引用")}</span>,
      a: ({ children }: ComponentProps<'a'>) => <span>{children}</span>,
    }),
    button: ({ children, node }) => {
      const id = node?.properties.dataCitationId;
      const citation = typeof id === 'string' ? known.get(id) : undefined;
      return citation ? <CitationChip label={citationLabel(citation)} title={citation.file || citation.title}
        onOpen={trigger => openCitation(citation, trigger)} /> : <span>{children}</span>;
    },
  }), [known, openCitation, message.collaborationMode, message.shareScope]);

  // Runs after this lazy-loaded message is mounted; a new request also handles repeated clicks.
  useEffect(() => {
    const element = messageRef.current;
    const container = scrollContainer?.current;
    if (highlightRequest === undefined || !element || !container) return;
    const frame = requestAnimationFrame(() => {
      const bounds = element.getBoundingClientRect();
      const viewport = container.getBoundingClientRect();
      container.scrollTop += bounds.top - viewport.top - Math.max(0, (container.clientHeight - bounds.height) / 2);
      element.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [highlightRequest, scrollContainer]);

  const anchorProps = {
    ref: messageRef,
    tabIndex: highlighted ? -1 : undefined,
    "data-search-match": highlighted ? "true" : undefined,
    "aria-label": highlighted ? tr("搜索命中的消息") : undefined,
  };
  const highlightClass = highlighted && "rounded-panel bg-secondary ring-1 ring-inset ring-border-strong";

  if (isUser) {
    return (
      <div {...anchorProps} className={cn("min-w-0 py-2", highlightClass)}>
        <div className="ns-card ns-user-message ml-auto w-fit max-w-full rounded-card border border-border-seam px-4 py-3 sm:max-w-[88%]">
          <span className="sr-only">{tr("你的消息")}</span>
          <div className="whitespace-pre-wrap text-answer text-text-1 wrap-anywhere">
            {splitProjectReferences(message.content).map((part, index) => index % 2
              ? <code key={index} className="ns-well inline rounded-control border border-border-hairline px-1 font-mono text-label wrap-anywhere">{part.slice(2, -1)}</code>
              : part)}
          </div>
          {!!message.attachments?.length && <ul aria-label={tr("消息附件")} className="mt-2 flex flex-wrap gap-2 text-label text-text-2">
            {message.attachments.map(file => <li key={file.id} title={file.name} className="flex max-w-full items-center gap-1 rounded-control border border-border-soft bg-bg-panel px-2 py-1">
              <Paperclip aria-hidden="true" className="size-4 shrink-0 stroke-[1.5]" /><span className="truncate">{file.name}</span>
            </li>)}
          </ul>}
        </div>
      </div>
    );
  }

  const reasoningSeconds = message.reasoningLastAt !== undefined && message.reasoningStartedAt !== undefined &&
    Number.isFinite(message.reasoningLastAt - message.reasoningStartedAt)
    ? Math.max(0, (message.reasoningLastAt - message.reasoningStartedAt) / 1000).toFixed(1) : undefined;
  return (
    <div {...anchorProps} className={cn("min-w-0 py-4", highlightClass)}>
      <span className="sr-only">{tr("回答")}</span>
      {message.reasoningContent && <details className="group my-2 rounded-control border border-border-hairline text-label text-text-2">
        <summary className="ns-well flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-control px-3 [&::-webkit-details-marker]:hidden">
          <Activity className="size-4 shrink-0 text-text-3" aria-hidden="true" /><span className="flex-1 font-medium">{tr("思考过程")}</span>
          <StatusDot className="size-1.5" status={message.streaming && !message.content ? 'warn' : 'idle'} />
          <span>{message.streaming && !message.content ? tr("输出中") : tr("已记录")}</span>
          {reasoningSeconds !== undefined && <span className="font-mono">{reasoningSeconds} {tr("秒")}</span>}
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 group-open:rotate-180" />
        </summary>
        <p className="whitespace-pre-wrap px-3 py-2 leading-5 wrap-anywhere">{message.reasoningContent}</p>
      </details>}
      {(message.status === 'cancelled' || message.error) && (
        <div className="mb-2 flex flex-wrap gap-2">
          {message.status === "cancelled" && <Badge variant="secondary">{tr("已停止")}</Badge>}
          {message.error && (
            <Badge variant="err" className="text-meta">
              {message.error}
            </Badge>
          )}
        </div>
      )}

        {!message.content && !(message.agentEngine === 2 && message.agentRunId) && <p className="py-1 text-ui text-text-3">{message.streaming
          ? (message.agentProgress || (message.agentMode ? tr("正在准备 Agent 任务…") : '')) || (message.status === 'preparing' ? tr("正在检索项目上下文…") : tr("等待首字输出…"))
          : message.status === 'cancelled' ? tr("已停止生成") : message.status === 'disconnected' ? null : message.error ? tr("本次生成未完成，可重新尝试。") : tr("模型未返回内容。")}</p>}
        {(message.content || (settled && known.size > 0)) && <div className="ns-answer-prose text-answer text-text-1">
            {message.streaming ? <MessageMarkdown text={message.content} /> : <Markdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[rehypeHighlight, citationEffects]}
              components={components}
            >
              {message.content}
            </Markdown>}
          {message.streaming && message.content && (
            <span className="inline-block h-4 w-0.5 bg-text-2 align-middle" aria-hidden="true" />
          )}
        </div>}

        {message.agentRunId && workspaceId && !message.evidenceSnapshotOnly && (
          <AgentTaskRecord key={message.agentRunId} runId={message.agentRunId} workspaceId={workspaceId} showAnswer={!message.content} expanded={message.agentEngine === 2}
            onAnswer={!message.streaming && !message.content && message.status !== 'cancelled' && sessionId ? (answer, citations?: ContextCitation[]) => {
              const scoped = [...messageCitationIndex(citations, workspaceId).values()]
                .filter(c => c.excerpt.length <= 20000 && c.title.length <= 20000).slice(0, maxCitationSnapshots);
              const store = useChatStore.getState();
              const current = selectStreamMessage(store, sessionId, message.id);
              if (current?.agentRunId !== message.agentRunId || current?.content || current?.status === 'cancelled') return;
              store.updateMessage(sessionId, message.id, { content: answer, streaming: false, status: 'completed', error: undefined,
                ...(scoped.length && { citations: scoped, contextCount: scoped.length }) });
            } : undefined}
            conversation={{ sessionId, sourceProjectPath: message.sourceProjectPath, observing: Boolean(message.streaming) }} />
        )}
        <MessageEvidence message={message} workspaceId={workspaceId} sessionId={sessionId} />
        {!message.streaming && message.agentEngine !== 2 && message.status !== 'disconnected' && onRegenerate && (
          <div className="mt-2 flex gap-1">
            <Button type="button" variant="ghost" size="sm" onClick={onRegenerate}>
              <RefreshCw aria-hidden="true" />
              {tr("重新生成")}
            </Button>
          </div>
        )}
    </div>
  );
});
