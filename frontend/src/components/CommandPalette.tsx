import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Search } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useChatPersistence, useChatStore } from "@/features/chat/chat-store";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useThemeStore } from "@/stores/theme-store";
import { useUiStore } from "@/stores/ui-store";

type Entry = {
  key: string;
  label: string;
  group: string;
  run: () => void;
  match?: string;
};
const modules = [
  ["对话", "/chat"],
  ["模型", "/model-hub"],
  ["测评", "/model-lab"],
  ["代码", "/codelens"],
  ["记忆", "/nebula"],
  ["系统", "/devops"],
  ["设置", "/settings"],
];
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const newChat = useCallback(() => {
    if (
      !useChatPersistence.getState().ready ||
      !useWorkspaceStore.getState().hydrated
    )
      return;
    useChatStore.getState().newSession();
    navigate("/chat");
  }, [navigate]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        e.altKey ||
        e.shiftKey ||
        !(e.ctrlKey || e.metaKey)
      )
        return;
      if (document.querySelector("[role=dialog][data-state=open]") && !open)
        return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
      if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        setOpen(false);
        newChat();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [newChat, open]);
  return (
    <>
      <button
        type="button"
        className="ns-rail-button"
        aria-label="快捷命令"
        title="快捷命令 · Ctrl / ⌘ + K"
        onClick={() => setOpen(true)}
      >
        <Search aria-hidden="true" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open && <Commands close={() => setOpen(false)} newChat={newChat} />}
      </Dialog>
    </>
  );
}
function Commands({
  close,
  newChat,
}: {
  close: () => void;
  newChat: () => void;
}) {
  const navigate = useNavigate(),
    sessions = useChatStore((s) => s.sessions);
  const workspace = useWorkspaceStore((s) => s.activeId),
    ready = useWorkspaceStore((s) => s.hydrated),
    chatReady = useChatPersistence((s) => s.ready);
  const [query, setQuery] = useState(""),
    [index, setIndex] = useState(0);
  const term = query.trim().toLocaleLowerCase();
  const entries: Entry[] = [
    ...modules.map(([label, path]) => ({
      key: path,
      label,
      group: "模块",
      run: () => navigate(path),
    })),
    ...(ready && chatReady
      ? [{ key: "new", label: "新建对话", group: "操作", run: newChat }]
      : []),
    {
      key: "theme",
      label: "切换明暗主题",
      group: "外观",
      run: () => useThemeStore.getState().toggle(),
    },
    ...(ready
      ? [
          {
            key: "project",
            label: "切换项目",
            group: "工作区",
            run: () => useUiStore.getState().setProjectPickerOpen(true),
          },
        ]
      : []),
    ...sessions
      .filter((s) => (s.workspaceId ?? "local") === workspace)
      .map((s) => ({
        key: s.id,
        label: s.title,
        group: "历史会话",
        match: term
          ? s.messages.find((m) => m.content.toLowerCase().includes(term))
              ?.content
          : undefined,
        run: () => {
          useChatStore.getState().setActive(s.id);
          navigate("/chat", {
            state: { historySelection: { sessionId: s.id } },
          });
        },
      })),
  ]
    .filter(
      (item) =>
        !term ||
        [item.label, item.group, "match" in item ? item.match : ""]
          .join(" ")
          .toLowerCase()
          .includes(term),
    )
    .slice(0, 40);
  const run = (item: Entry) => {
    close();
    item.run();
  };
  const active = Math.min(index, entries.length - 1);
  useEffect(() => {
    document
      .getElementById("cmd-" + active)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <DialogContent className="ns-command-dialog">
      <DialogTitle>快捷命令</DialogTitle>
      <DialogDescription>
        切换模块、查找当前项目的历史会话或执行操作。
      </DialogDescription>
      <input
        aria-label="搜索命令和会话"
        role="combobox"
        aria-autocomplete="list"
        aria-controls="ns-commands"
        aria-expanded="true"
        aria-activedescendant={active >= 0 ? "cmd-" + active : undefined}
        placeholder="输入模块、会话或操作…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setIndex(
              entries.length
                ? (active + entries.length + (e.key === "ArrowDown" ? 1 : -1)) %
                    entries.length
                : 0,
            );
          }
          if (e.key === "Enter" && entries[active]) {
            e.preventDefault();
            run(entries[active]);
          }
        }}
      />
      <div role="listbox" id="ns-commands" aria-label="命令结果">
        {entries.map((item, i) => (
          <button
            role="option"
            id={"cmd-" + i}
            aria-selected={active === i}
            key={item.key}
            type="button"
            onClick={() => run(item)}
          >
            <span>{item.label}</span>
            <small>{item.group}</small>
          </button>
        ))}
      </div>
      {!entries.length && <p role="status">没有匹配的命令或会话</p>}
    </DialogContent>
  );
}
