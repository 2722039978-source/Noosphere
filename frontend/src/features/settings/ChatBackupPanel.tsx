import { errMessage } from '@/lib/api';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Surface } from '@/components/ui/surface';
import { exportChatBackup, importChatBackup, useChatPersistence } from '@/features/chat/chat-store';
import { useGenerationStore } from '@/features/chat/chat-runtime';

export function ChatBackupPanel() {
  const input = useRef<HTMLInputElement>(null);
  const ready = useChatPersistence((state) => state.ready);
  const generating = useGenerationStore((state) => !!state.active);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [isError, setIsError] = useState(false);
  const disabled = !ready || generating || busy;
  return <Surface id="chat-backup" className="scroll-mt-[calc(var(--ns-titlebar-h)+12px)] px-6 py-5">
    <h2 className="text-[15px] font-semibold text-text-1">会话备份</h2>
    <p className="mt-2 text-[13px] text-text-2">JSON 保存会话和引用节选。新导入的会话进入独立工作区，请重新绑定项目和模型。保留附件原件、任务和项目记忆请另备份本机应用数据。</p>
    <div className="mt-4 flex flex-wrap gap-3">
      <Button variant="outline" disabled={disabled} onClick={() => {
        setIsError(false);
        try {
          const blob = new Blob([exportChatBackup()], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a'); link.href = url;
          link.download = `noosphere-conversations-${new Date().toISOString().slice(0,10)}.json`;
          link.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
          setMessage('备份已导出。文件包含对话内容，请妥善保存。');
        } catch (error) { setIsError(true); setMessage(errMessage(error)); }
      }}>导出会话</Button>
      <Button variant="outline" disabled={disabled} onClick={() => input.current?.click()}>导入会话</Button>
      <input ref={input} className="sr-only" type="file" accept="application/json,.json" aria-label="选择会话备份" onChange={async (event) => {
        const file = event.target.files?.[0]; event.target.value = ''; if (!file) return;
        setBusy(true); setIsError(false);
        try {
          const result = await importChatBackup(await file.text());
          setMessage(result.recoveredWorkspaces ? `会话已保存到 ${result.recoveredWorkspaces} 个导入工作区。请重新绑定项目目录和默认模型。` : '备份中的会话已经存在。');
        } catch (error) { setIsError(true); setMessage(errMessage(error)); }
        finally { setBusy(false); }
      }} />
    </div>
    {message && <p role={isError ? "alert" : "status"} className="mt-3 text-xs text-text-2">{message}</p>}
  </Surface>;
}
