import { useId, useRef, useState } from 'react';
import { ArchiveSpecimen } from './ArchiveSpecimen';
import { FolderOpen, Info } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState, LoadingState } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ApprovalCard } from '@/components/workbench/ApprovalCard';
import { CitationChip } from '@/components/workbench/CitationChip';
import { Composer } from '@/components/workbench/Composer';
import { MemoryHint } from '@/components/workbench/MemoryHint';
import { ModelStatus } from '@/components/workbench/ModelStatus';
import { Inspector } from '@/components/workbench/Inspector';
import { RunTimeline } from '@/components/workbench/RunTimeline';
import { ViewHeader } from '@/components/workbench/ViewHeader';
import { RuntimeMetrics } from '@/features/devops/RuntimeMetrics';
import { SourceFileTree } from '@/features/codelens/SourceFileTree';
import { buildSourceTree } from '@/features/codelens/source-tree';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { AgentAction, RunEvent, SystemMetrics, WorkspaceRun } from '@/lib/api';

const swatches = [
  { name: '页面', color: 'bg-bg-app' },
  { name: '面板', color: 'bg-bg-panel' },
  { name: '浮层', color: 'bg-bg-elevated' },
  { name: '正文', color: 'bg-text-1' },
  { name: '次要', color: 'bg-text-2' },
  { name: '辅助', color: 'bg-text-3' },
  { name: '信号', color: 'bg-signal' },
];

function ThemeSpecimen({ theme }: { theme: 'light' | 'dark' }) {
  const id = useId();
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
  const [sort, setSort] = useState('time');
  const [preference, setPreference] = useState('列表');

  return (
    <section
      ref={setPortalContainer}
      className={theme + ' min-w-0 overflow-clip rounded-panel border border-border-soft bg-bg-app p-4 text-text-1 sm:p-6 lg:p-8'}
      aria-labelledby={id + '-heading'}
    >
      <header className="flex items-center justify-between gap-4 border-b border-border-soft pb-4">
        <h2 id={id + '-heading'} className="text-view font-semibold">{theme === 'light' ? '亮色' : '暗色'}</h2>
        <span className="text-label text-text-3">{theme === 'light' ? '暖纸白' : '砚台深灰'}</span>
      </header>

      <div className="grid gap-6 pt-6">
        <section aria-labelledby={id + '-color'} className="grid gap-3">
          <h3 id={id + '-color'} className="text-ui font-semibold">颜色</h3>
          <ul className="grid grid-cols-7 gap-2 text-center">
            {swatches.map(({ name, color }) => (
              <li key={name} className="grid gap-2 text-meta text-text-2">
                <span aria-hidden="true" className={'block h-8 rounded-control border border-border-soft ' + color} />
                {name}
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby={id + '-type'} className="grid gap-3">
          <h3 id={id + '-type'} className="text-ui font-semibold">排版</h3>
          <Card className="gap-0 py-0">
            <CardContent className="grid gap-2 p-4">
              <p className="text-launch font-semibold">项目</p>
              <p className="text-view font-semibold">查找项目入口</p>
              <p className="text-answer">服务启动前会加载项目目录里的配置。</p>
              <p className="text-ui font-medium">查看启动流程</p>
              <p className="text-label text-text-2">项目中的文件</p>
              <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-meta text-text-3">
                <code>cmd/server/main.go:42</code>
                <span>最近打开</span>
                <time dateTime="09:42" className="font-mono">09:42</time>
              </p>
            </CardContent>
          </Card>
        </section>

        <section aria-labelledby={id + '-actions'} className="grid gap-3">
          <h3 id={id + '-actions'} className="text-ui font-semibold">按钮与标记</h3>
          <div className="flex flex-wrap items-center gap-2">
            <Button><FolderOpen aria-hidden="true" />打开目录</Button>
            <Button variant="outline">保存</Button>
            <Button variant="ghost">返回</Button>
            <Button variant="destructive">拒绝</Button>
            <Button variant="outline" disabled>不可用</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge variant="secondary">本地模型</Badge>
            <Badge variant="outline">已索引</Badge>
            <Badge variant="pending">待审批</Badge>
          </div>
        </section>

        <section aria-labelledby={id + '-fields'} className="grid gap-3">
          <h3 id={id + '-fields'} className="text-ui font-semibold">输入与选择</h3>
          <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2">
            <div className="grid content-start gap-2">
              <label htmlFor={id + '-name'}>项目名称</label>
              <Input id={id + '-name'} placeholder="输入项目名称" />
            </div>
            <div className="grid content-start gap-2">
              <label htmlFor={id + '-path'}>项目路径</label>
              <Input id={id + '-path'} aria-invalid="true" aria-describedby={id + '-path-error'} placeholder="选择目录" />
              <p id={id + '-path-error'} className="text-meta text-signal">请先选择一个目录。</p>
            </div>
            <div className="grid content-start gap-2">
              <label htmlFor={id + '-sort'}>排序</label>
              <Select value={sort} onValueChange={setSort}>
                <SelectTrigger id={id + '-sort'} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent container={portalContainer}>
                  <SelectItem value="time">最近打开</SelectItem>
                  <SelectItem value="name">项目名称</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid content-start gap-2">
              <label htmlFor={id + '-format'}>资料类型</label>
              <Input id={id + '-format'} disabled defaultValue="项目文件" />
            </div>
          </div>
        </section>

        <section aria-labelledby={id + '-overlays'} className="grid gap-3">
          <h3 id={id + '-overlays'} className="text-ui font-semibold">弹层与导航</h3>
          <div className="flex flex-wrap items-center gap-2">
            <Dialog>
              <DialogTrigger asChild><Button variant="outline">打开对话框</Button></DialogTrigger>
              <DialogContent container={portalContainer}>
                <DialogHeader>
                  <DialogTitle>打开项目</DialogTitle>
                  <DialogDescription>选择本地目录后，就能在工作区里查看资料和继续对话。</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose asChild><Button variant="outline">关闭</Button></DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline">显示方式</Button></DropdownMenuTrigger>
              <DropdownMenuContent container={portalContainer}>
                <DropdownMenuItem onSelect={() => setPreference('列表')}>列表</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setPreference('详细')}>详细</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <span role="status" className="text-label text-text-3">{preference}</span>
            <Tooltip>
              <TooltipTrigger asChild><Button size="icon" variant="ghost" aria-label="资料说明"><Info aria-hidden="true" /></Button></TooltipTrigger>
              <TooltipContent container={portalContainer}>资料包含当前项目中的文件</TooltipContent>
            </Tooltip>
          </div>
          <Tabs defaultValue="empty">
            <TabsList aria-label="反馈示例">
              <TabsTrigger value="empty">空状态</TabsTrigger>
              <TabsTrigger value="loading">加载中</TabsTrigger>
              <TabsTrigger value="unavailable" disabled>不可用</TabsTrigger>
            </TabsList>
            <TabsContent value="empty">
              <EmptyState className="py-4" title="还没有项目资料" description="打开目录后就可以建立索引。" />
            </TabsContent>
            <TabsContent value="loading">
              <LoadingState className="py-4" label="正在读取目录…" />
            </TabsContent>
          </Tabs>
        </section>
        <ConversationSpecimen />
        <TaskSpecimen />
        <SourceSpecimen />
        <RuntimeSpecimen />
      </div>
    </section>
  );
}

function ConversationSpecimen() {
  const label = useId();
  const [response, setResponse] = useState('');
  const [memory, setMemory] = useState<'pending' | 'saved' | 'ignored'>('pending');

  return (
    <section className="grid gap-3" aria-labelledby={label}>
      <h3 id={label} className="text-ui font-semibold">对话控件示例</h3>
      <p className="text-answer">启动入口在 <CitationChip label="main.go:42" onOpen={() => setResponse('已定位到第 42 行。')} />。</p>
      {response && <p role="status" className="text-label text-text-2">{response}</p>}
      <p className="text-meta text-text-3">未引用项目资料</p>
      {memory === 'pending' ? <MemoryHint content="提交前运行单元测试" pending={false}
        onRemember={() => setMemory('saved')} onIgnore={() => setMemory('ignored')} />
        : <p role="status" className="text-label text-text-3">{memory === 'saved' ? '示例记忆已保存。' : '已忽略这条示例。'}</p>}
      <Composer>
        <textarea aria-label="对话输入示例" className="min-h-12 resize-none rounded-control bg-bg-app px-2 py-1 text-ui" placeholder="输入问题，或键入 @ /" />
        <ModelStatus readiness="ready"
          model={{ id: 'design-local', name: '本地示例模型', provider: 'openai_compatible', base_url: 'http://127.0.0.1:8080/v1', model_name: 'design-local' }}
          telemetry={{ tokensPerSecond: 17.4, vram: { usedBytes: 7.4e9, totalBytes: 8e9 } }} />
      </Composer>
    </section>
  );
}

const taskSampleTime = '2026-12-07T10:12:00Z';
const taskSample: WorkspaceRun = {
  id: 'design-task', workspace_id: 'design-project', session_id: 'design-thread', kind: 'agent',
  title: '检查启动流程', goal: '检查启动前是否会读取配置。', status: 'completed', phase: 'completed',
  error: '', model_id: 'design-local', created_at: taskSampleTime, updated_at: taskSampleTime, result: null,
};
const taskSampleEvents: RunEvent[] = [{
  seq: 1, run_id: taskSample.id, phase: 'tool_completed', created_at: taskSampleTime,
  message: '工具完成 · project_read_file',
  data: { number: 1, tool: 'project_read_file', duration_ms: 8, result: { success: true, output: '已读取启动配置。' } },
}];
const approvalSample: AgentAction = {
  id: 'design-approval', workspace_id: taskSample.workspace_id, run_id: taskSample.id,
  project_path: 'D:/projects/notes', kind: 'file', status: 'pending', reason: '给启动配置增加一行说明。',
  path: 'main.go', existed: true, before: '// 读取配置', after: '// 启动服务前先读取项目配置',
};

function TaskSpecimen() {
  const id = useId();
  const [status, setStatus] = useState(approvalSample.status);
  const [adjustment, setAdjustment] = useState('');

  return (
    <section aria-labelledby={id} className="grid gap-3">
      <h3 id={id} className="text-ui font-semibold">任务控件示例</h3>
      <RunTimeline run={taskSample} events={taskSampleEvents} goal={taskSample.goal ?? ''}
        approvals={<div className="grid gap-2">
          <p className="text-ui font-semibold">审批</p>
          <ApprovalCard action={{ ...approvalSample, status }} inScope
            onDecision={async decision => setStatus(({ approve: 'applied', reject: 'rejected', cancel: 'cancelled', rollback: 'rolled_back' })[decision])}
            onModify={setAdjustment} />
          {adjustment && <p role="status" className="wrap-anywhere text-label text-text-2">示例调整要求：{adjustment}</p>}
          {status !== 'pending' && <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => {
            setStatus(approvalSample.status);
            setAdjustment('');
          }}>重置示例</Button>}
        </div>}
        result={<p className="text-ui text-text-2">已检查启动入口。项目配置在服务启动前读取。</p>} />
    </section>
  );
}
const sourceSample = buildSourceTree([
  { file: 'cmd/server/main.go', start_line: 42, end_line: 43 },
  { file: 'cmd/server/config.go', start_line: 18, end_line: 20 },
  { file: 'README.md', start_line: 5, end_line: 5 },
]);

function SourceSpecimen() {
  const id = useId();
  const [selected, setSelected] = useState('');

  return (
    <section aria-labelledby={id} className="grid gap-3">
      <h3 id={id} className="text-ui font-semibold">资料控件示例</h3>
      <Tabs defaultValue="hits">
        <TabsList aria-label="资料状态">
          <TabsTrigger value="hits">搜索结果</TabsTrigger>
          <TabsTrigger value="empty">无结果</TabsTrigger>
        </TabsList>
        <TabsContent value="hits">
          <SourceFileTree nodes={sourceSample} onOpen={source => setSelected(source.file + ':' + source.start_line)} />
          {selected && <p role="status" className="mt-2 font-mono text-meta text-text-3">{selected}</p>}
        </TabsContent>
        <TabsContent value="empty">
          <EmptyState className="py-4" title="没有匹配的文件或符号" description="试试更短的名称，或输入相对路径。" />
        </TabsContent>
      </Tabs>
    </section>
  );
}
const runtimeSample: SystemMetrics = {
  cpu: { usage_percent: 18, cores: 8 },
  memory: { total_gb: 16, used_gb: 8, usage_percent: 50 },
  disk: { total_gb: 0, free_gb: 0, usage_percent: 0 },
  process_count: 126,
  timestamp: '2026-12-07T10:12:00Z',
  samples: {
    disk_used_percent: { value: null, unit: 'percent', source: 'design', quality: 'unknown' },
  },
};

function RuntimeSpecimen() {
  const id = useId();
  return <section className="grid gap-3" aria-labelledby={id}>
    <h3 id={id} className="text-ui font-semibold">运行状态示例</h3>
    <RuntimeMetrics sample={runtimeSample} />
  </section>;
}
function WorkbenchSpecimen() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = () => trigger.current?.focus();
  const close = () => {
    setOpen(false);
    restoreFocus();
  };

  return (
    <section aria-label="工作区框架" className="flex min-h-36 overflow-hidden rounded-panel border border-border-soft bg-bg-panel">
      <div className="min-w-0 flex-1">
        <ViewHeader heading="h2" title="工作区框架"
          actions={<Button ref={trigger} type="button" variant="outline" aria-pressed={open} onClick={open ? close : () => setOpen(true)}>检查器</Button>} />
        <p className="px-4 py-4 text-ui text-text-2 sm:px-6">打开检查器，检查栏宽、空状态和焦点返回。</p>
      </div>
      <Inspector open={open} onClose={close} restoreFocus={restoreFocus} />
    </section>
  );
}

export default function DesignPage() {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto bg-bg-app px-4 py-8 sm:px-8 lg:py-12">
      <div className="mx-auto grid w-full max-w-6xl gap-6">
        <header className="grid gap-2">
          <h1 className="text-launch font-semibold">项目手记 · 设计基准</h1>
          <p className="text-ui text-text-2">检查两套主题的可读性、控件状态与键盘操作。</p>
        </header>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <ThemeSpecimen theme="light" />
          <ThemeSpecimen theme="dark" />
        </div>
        <WorkbenchSpecimen />
        <ArchiveSpecimen />
      </div>
    </main>
  );
}
