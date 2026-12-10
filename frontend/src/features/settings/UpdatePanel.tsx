import { errMessage } from "@/lib/api";
import { useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";
import { exportChatBackup, flushChatPersistence, useChatPersistence } from "@/features/chat/chat-store";
import { useGenerationStore } from "@/features/chat/chat-runtime";

interface UpdateInfo {
  current_version: string;
  available_version: string | null;
  installer_available: boolean;
  downloaded_version: string | null;
  package_type?: string | null;
}

interface DownloadedUpdate {
  version: string;
  installer: string;
  package_type?: string;
}

const installInstructions: Record<string, string> = {
  nsis: '请打开下载目录，退出 Noosphere，再运行安装器。',
  zip: '请关闭 Noosphere，将 ZIP 完整解压到新目录。如旧目录已有便携配置，请先备份配置和数据，再按使用说明迁移。',
  dmg: '请用 ⌘Q 退出 Noosphere，再打开 DMG，并按系统提示替换应用。',
  deb: '请退出 Noosphere，再用系统软件安装器或软件包管理器安装下载的 deb。',
  appimage: '请退出 Noosphere，将新 AppImage 放在自己可写的目录，设置可执行权限后再启动。',
};

export function UpdatePanel() {
  const [info, setInfo] = useState<UpdateInfo>();
  const [prepared, setPrepared] = useState<DownloadedUpdate>();
  const [busy, setBusy] = useState<"check" | "download">();
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const [isError, setIsError] = useState(false);
  const ready = useChatPersistence(state => state.ready);
  const generating = useGenerationStore(state => !!state.active);

  if (!isTauri()) return null;

  async function check() {
    if (inFlight.current) return;
    inFlight.current = true; setIsError(false); setPrepared(undefined);
    setBusy("check");
    setMessage("");
    setInfo(undefined);
    try {
      const next = await invoke<UpdateInfo>("update_check");
      setInfo(next);
      setMessage(next.available_version
        ? next.installer_available
          ? `可以更新到 ${next.available_version}。`
          : `${next.available_version} 没有匹配当前系统、架构及安装方式的可校验更新包。`
        : next.current_version === next.downloaded_version
          ? `当前运行的是已下载的 ${next.current_version} 版。`
          : next.current_version.includes("-")
            ? `当前运行候选版 ${next.current_version}，暂无更高的正式版。`
            : "当前已是最新正式版。");
    } catch (error) {
      setIsError(true); setMessage(errMessage(error));
    } finally {
      inFlight.current = false; setBusy(undefined);
    }
  }

  async function download() {
    if (!info?.available_version || inFlight.current) return;
    inFlight.current = true; setIsError(false);
    setBusy("download");
    setMessage("");
    try {
      if (!(await flushChatPersistence())) throw new Error("会话尚未保存，请重试后再下载更新。");
      const update = await invoke<DownloadedUpdate>("update_download", {
        expectedVersion: info.available_version,
        chatBackup: exportChatBackup(),
      });
      setPrepared(update);
      setMessage(`${update.version} 更新包已通过 SHA-256 校验，会话备份已保存。${installInstructions[update.package_type ?? 'nsis'] ?? '请退出 Noosphere 后手动更新。'}`);
    } catch (error) {
      setIsError(true); setMessage(errMessage(error));
    } finally {
      inFlight.current = false; setBusy(undefined);
    }
  }

  return (
    <Surface id="app-update" className="scroll-mt-[calc(var(--ns-titlebar-h)+12px)] px-6 py-5">
      <h2 className="text-[15px] font-semibold text-text-1">软件更新</h2>
      <p className="mt-2 text-[13px] text-text-2">安装前请关闭 Noosphere。</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button variant="outline" disabled={!!busy} onClick={() => void check()}>{busy === "check" ? "正在检查…" : "检查更新"}</Button>
        {info?.installer_available && (
          <Button variant="outline" disabled={!!busy || !ready || generating} onClick={() => void download()}>{busy === "download" ? "正在下载和校验…" : "下载更新并备份会话"}</Button>
        )}
        {(prepared || info?.downloaded_version) && (
          <Button variant="outline" onClick={() => {
            void invoke("update_show_folder").catch(error => { setIsError(true); setMessage(errMessage(error)); });
          }}>打开下载目录</Button>
        )}
      </div>
      {message && <p role={isError ? "alert" : "status"} className="mt-3 text-xs text-text-2">{message}</p>}
      {prepared && <p className="mt-2 break-all text-xs text-text-3">{prepared.installer}</p>}
    </Surface>
  );
}
