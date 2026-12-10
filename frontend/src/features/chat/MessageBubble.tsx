import { memo, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import "highlight.js/styles/github-dark.css";
import { Check, Copy, Paperclip, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { useChatStore, type ChatMessage } from "./chat-store";
import { AgentTaskRecord } from '@/components/AgentTaskRecord';
import { MessageEvidence } from './MessageEvidence';

/** 从 ReactNode 提取纯文本 (代码复制用) */
function nodeToText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeToText).join("");
  const el = node as { props?: { children?: ReactNode } };
  return nodeToText(el?.props?.children);
}

function CopyText({ text, label }: { text: string; label: string }) {
  const [feedback, setFeedback] = useState<'ok' | 'error'>();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; clearTimeout(timer.current); }; }, []);
  async function copy() {
    let result: 'ok' | 'error' = 'ok';
    try { await navigator.clipboard.writeText(text); } catch { result = 'error'; }
    if (!mounted.current) return;
    clearTimeout(timer.current);
    setFeedback(result);
    timer.current = setTimeout(() => setFeedback(undefined), 1800);
  }
  return <button type="button" aria-label={label} className="ns-message-action-btn" data-feedback={feedback} onClick={() => void copy()}>
    {feedback === 'ok' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
    <span aria-live="polite">{feedback === 'ok' ? '已复制' : feedback === 'error' ? '复制失败，请手动复制' : label}</span>
  </button>;
}
function CodeBlock({ children, ...props }: React.HTMLAttributes<HTMLPreElement>) {
  // children 是 <code className="hljs language-xxx">
  const codeEl = (Array.isArray(children) ? children[0] : children) as
    | { props?: { className?: string } }
    | undefined;
  const lang = String(codeEl?.props?.className || "").match(/language-([\w-]+)/)?.[1] || "";

  return (
    <div className="ns-chat-terminal group/code my-3.5 overflow-hidden">
      <div className="flex items-center justify-between border-b border-border-subtle bg-bg-raised px-3.5 py-2">
        <span className="font-mono text-[11px] tracking-[.08em] text-text-3 uppercase">
          {lang || "code"}
        </span>
        <CopyText text={nodeToText(children)} label="复制代码" />
      </div>
      <pre {...props} className="overflow-x-auto p-4 text-[12.5px] leading-relaxed">
        {children}
      </pre>
    </div>
  );
}

function ExternalLink({ href, children }: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  const [error, setError] = useState('');
  if (!href || !/^https?:\/\//i.test(href)) return <span>{children}</span>;
  const open = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (event.type === 'auxclick' && event.button !== 1) return;
    try {
      const url = new URL(href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
      if ('__TAURI_INTERNALS__' in window) {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('open_external_url', { url: url.href });
      } else window.open(url.href, '_blank', 'noopener,noreferrer');
    } catch { setError('无法打开此链接。'); }
  };
  return <><a href={href} target="_blank" rel="noopener noreferrer" onClick={open} onAuxClick={open} className="text-brand hover:underline">{children}</a>{error && <span role="status">{error}</span>}</>;
}

const markdownComponents = {
  pre: CodeBlock,
  code: ({ className, children, ...props }: React.HTMLAttributes<HTMLElement> & { inline?: boolean }) => (
    <code
      className={cn(
        !className?.includes("language-") &&
          "rounded bg-secondary px-1.5 py-0.5 font-mono text-[0.85em] text-brand-bright",
        className
      )}
      {...props}
    >
      {children}
    </code>
  ),
  a: ExternalLink,
  table: ({ children }: React.HTMLAttributes<HTMLTableElement>) => (
    <div className="my-3 overflow-x-auto rounded-lg border border-border-subtle">
      <table className="w-full text-sm">{children}</table>
    </div>
  ),
  th: ({ children }: React.ThHTMLAttributes<HTMLTableCellElement>) => (
    <th className="border-b border-border-subtle bg-secondary/50 px-3 py-1.5 text-left font-medium">
      {children}
    </th>
  ),
  td: ({ children }: React.TdHTMLAttributes<HTMLTableCellElement>) => (
    <td className="border-b border-border-subtle px-3 py-1.5">{children}</td>
  ),
};

// Keep partial Markdown readable without repeatedly rebuilding highlighted code trees.
export const RenderMarkdown = memo(function RenderMarkdown({ text, highlight }: { text: string; highlight: boolean }) {
  return <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={highlight ? [rehypeHighlight] : []} components={markdownComponents}>{text}</Markdown>;
});
function MessageMarkdown({ text, streaming }: { text: string; streaming: boolean }) {
  const latest = useRef(text);
  latest.current = text;
  const [sample, setSample] = useState(text);
  useEffect(() => {
    if (!streaming) return;
    const timer = setInterval(() => setSample(latest.current), 160);
    return () => clearInterval(timer);
  }, [streaming]);
  return <RenderMarkdown text={streaming ? sample : text} highlight={!streaming} />;
}

interface Props {
  workspaceId?: string;
  sessionId?: string;
  message: ChatMessage;
  onRegenerate?: () => void;
  highlightRequest?: number;
  scrollContainer?: RefObject<HTMLDivElement>;
}

export const MessageBubble = memo(function MessageBubble({ message, onRegenerate, highlightRequest, scrollContainer, workspaceId, sessionId }: Props) {
  const isUser = message.role === "user";
  const messageRef = useRef<HTMLDivElement>(null);
  const highlighted = highlightRequest !== undefined;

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
    "aria-label": highlighted ? "搜索命中的消息" : undefined,
  };
  const highlightClass = highlighted && "bg-brand-dim ring-1 ring-inset ring-brand/40 outline-none";

  if (isUser) {
    return (
      <div {...anchorProps} className={cn("ns-chat-message ns-chat-message-user", highlightClass)}>
        <div className="ns-user-card">
          <div className="ns-chat-message-label"><span>你的消息</span>{message.content && <CopyText text={message.content} label="复制消息" />}</div>
          <div className="ns-message-body whitespace-pre-wrap text-text-1">
            {message.content}
          </div>
          {!!message.attachments?.length && <ul aria-label="消息附件" className="mt-2.5 flex flex-wrap gap-2 text-xs text-text-2">
            {message.attachments.map(file => <li key={file.id} title={file.name} className="ns-msg-attachment-pill">
              <Paperclip aria-hidden="true" className="size-3.5 shrink-0 text-brand" /><span className="truncate">{file.name}</span>
            </li>)}
          </ul>}
        </div>
      </div>
    );
  }

  return (
    <div {...anchorProps} className={cn("group ns-chat-message ns-chat-message-assistant", message.streaming && "is-streaming", highlightClass)}>
      <div className="min-w-0">
        <div className="ns-chat-message-label">
          <span className="ns-assistant-signature">
            <i className="ns-assistant-dot" data-streaming={!!message.streaming} aria-hidden="true" />
            Noosphere
          </span>
          {!!message.content && !message.streaming && <CopyText text={message.content} label="复制消息" />}
          {!!message.contextCount && (
            <Badge variant="info" className="text-[11px]">
              {message.contextCount} 条参考依据
            </Badge>
          )}
          {message.status === "cancelled" && <Badge variant="secondary">已停止</Badge>}
          {message.error && (
            <Badge variant="err" className="text-[11px]">
              {message.error}
            </Badge>
          )}
        </div>

        {message.reasoningContent && (
          <details className="ns-chat-fold mb-3 text-xs text-text-2" data-live={message.streaming && !message.content}>
            <summary className="cursor-pointer font-medium">思考过程{message.reasoningLastAt && message.reasoningStartedAt && <small>输出跨度 {Math.max(0, (message.reasoningLastAt - message.reasoningStartedAt) / 1000).toFixed(1)} 秒</small>}</summary>
            <div className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words leading-relaxed">{message.reasoningContent}</div>
          </details>
        )}
        <div className="ns-message-body text-text-1">
          {message.content ? (
            <MessageMarkdown text={message.content} streaming={!!message.streaming} />
          ) : message.agentEngine === 2 && message.agentRunId ? null : (
            <div className="ns-assistant-pending">
              {message.streaming && <span className="ns-mini-orbit" aria-hidden="true"><i /><b /></span>}
              <span>{message.streaming ? (message.agentProgress || (message.agentMode ? '正在准备 Agent 任务…' : '')) || (message.reasoningContent ? "正在思考…" : message.status === "preparing" ? "正在检索项目上下文…" : "等待首字输出…") : message.status === "cancelled" ? "已停止生成" : message.error ? "本次生成未完成，可重新尝试。" : "模型未返回内容。"}</span>
            </div>
          )}
          {message.streaming && message.content && (
            <span className="ns-stream-caret" aria-hidden="true" />
          )}
        </div>

        {message.agentRunId && workspaceId && <AgentTaskRecord runId={message.agentRunId} workspaceId={workspaceId} expanded={message.agentEngine === 2} showAnswer={!message.content}
          onAnswer={message.agentEngine === 2 && !message.content && sessionId ? answer => {
            useChatStore.getState().updateMessage(sessionId, message.id, { content: answer, streaming: false, status: 'completed', error: undefined });
          } : undefined} />}
        <MessageEvidence message={message} workspaceId={workspaceId} sessionId={sessionId} />
        {!message.streaming && message.agentEngine !== 2 && onRegenerate && (
          <div className="ns-message-actions mt-3 flex gap-1">
            <button
              onClick={onRegenerate}
              className="ns-message-action-btn"
            >
              <RefreshCw size={12} aria-hidden="true" />
              重新生成
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
