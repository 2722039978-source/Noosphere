import { tr } from '../lib/language.ts';
import { Component, type ReactNode } from "react";

export class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null; copy: string }
> {
  state = { error: null as Error | null, copy: "" };
  static getDerivedStateFromError(error: unknown) {
    return {
      error: error instanceof Error ? error : Error(String(error)),
      copy: "",
    };
  }
  render() {
    const { error, copy } = this.state;
    if (!error) return this.props.children;
    return (
      <main className="mx-auto max-w-xl p-8" role="alert">
        <h1 className="text-xl font-semibold">{tr("工作台遇到了问题")}</h1>
        <p className="my-4 break-words">{error.message}</p>
        <div className="flex flex-wrap gap-4">
          <button onClick={() => this.setState({ error: null, copy: "" })}>
            {tr("重试")}
          </button>
          <button onClick={() => location.reload()}>{tr("重新载入")}</button>
          <button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  error.stack || error.message,
                );
                this.setState({ copy: tr("已复制") });
              } catch {
                this.setState({ copy: tr("无法访问剪贴板，可选中上方摘要复制") });
              }
            }}
          >
            {tr("复制诊断")}
          </button>
        </div>
        <p role="status">{copy}</p>
      </main>
    );
  }
}
