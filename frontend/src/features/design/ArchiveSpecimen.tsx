import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ArchiveFallback } from '@/features/home/ArchiveFallback';
import type { ProjectArchiveCard } from '@/features/home/scene/project-archive';
import type { Theme } from '@/stores/theme-store';

const ArchiveCanvas = lazy(() => import('@/features/home/ArchiveCanvas'));
const variants = [
  { id: 'empty', label: '无项目' },
  { id: 'one', label: '1 个项目' },
  { id: 'many', label: '多个项目' },
  { id: 'pending', label: '有待审批' },
  { id: 'fallback', label: 'WebGL 失败回退' },
] as const;
type Variant = typeof variants[number]['id'];

const sampleProjects: readonly ProjectArchiveCard[] = [
  { id: 'prototype', name: '示例项目 · 目录索引', path: 'D:/本机项目/目录索引',
    threadCount: 6, taskCount: 2, memoryCount: 4, lastOpenedAt: '2026-12-10T09:42:00+08:00' },
  { id: 'docs', name: '示例项目 · 使用手册', path: 'D:/本机项目/交付/使用手册',
    threadCount: 3, taskCount: 1, memoryCount: 2, lastOpenedAt: '2026-12-09T15:26:00+08:00' },
  { id: 'review', name: '示例项目 · 数据采样', path: 'D:/本机项目/采样/验证记录',
    threadCount: 4, taskCount: 3, memoryCount: 1, lastOpenedAt: '2026-12-08T12:10:00+08:00' },
];
const pendingProjects = [
  { ...sampleProjects[0], pendingApprovalCount: 2 },
  { ...sampleProjects[1], running: true },
  sampleProjects[2],
];

export function ArchiveSpecimen() {
  const label = useId();
  const section = useRef<HTMLElement>(null);
  const [variant, setVariant] = useState<Variant>('empty');
  const [theme, setTheme] = useState<Theme>('light');
  const [nearViewport, setNearViewport] = useState(false);
  const [failure, setFailure] = useState(false);
  const [hoveredId, setHovered] = useState<string>();
  const [selectedId, setSelected] = useState<string>();
  const projects = variant === 'empty' ? [] : variant === 'one' ? sampleProjects.slice(0, 1) :
    variant === 'pending' || variant === 'fallback' ? pendingProjects : sampleProjects;

  useEffect(() => {
    if (!section.current) return;
    const observer = new IntersectionObserver(([entry]) => setNearViewport(entry.isIntersecting), { rootMargin: '160px' });
    observer.observe(section.current);
    return () => observer.disconnect();
  }, []);

  return <section ref={section} aria-labelledby={label} className="grid gap-4 rounded-panel border border-border-soft bg-bg-panel p-4 sm:p-6">
    <header className="grid gap-1">
      <h2 id={label} className="text-view font-semibold">项目档案墙</h2>
      <p className="text-label text-text-2">示例项目只用于设计基准。</p>
    </header>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap gap-1" role="group" aria-label="档案墙状态">
        {variants.map(({ id, label }) => <Button key={id} type="button" size="sm" variant={variant === id ? 'secondary' : 'ghost'}
          aria-pressed={variant === id} onClick={() => {
            setVariant(id);
            setSelected(undefined);
            setHovered(undefined);
          }}>{label}</Button>)}
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="档案墙主题">
        <Button type="button" size="sm" variant={theme === 'light' ? 'secondary' : 'ghost'} aria-pressed={theme === 'light'}
          onClick={() => setTheme('light')}>亮色</Button>
        <Button type="button" size="sm" variant={theme === 'dark' ? 'secondary' : 'ghost'} aria-pressed={theme === 'dark'}
          onClick={() => setTheme('dark')}>暗色</Button>
      </div>
    </div>
    <div className={theme + ' grid overflow-hidden rounded-panel border border-border-soft bg-bg-app text-text-1 min-[700px]:grid-cols-[16rem_minmax(0,1fr)]'}
      data-design-archive-view={variant} data-archive-theme={theme}>
      <div className="min-w-0 bg-bg-panel p-4 min-[700px]:border-r min-[700px]:border-border-soft">
        <h3 className="mb-3 text-ui font-semibold">项目</h3>
        {projects.length === 0 ? <p className="text-label text-text-3">暂无项目。</p> :
          <ul aria-label="设计示例项目" className="grid gap-1">
            {projects.map(project => <li key={project.id}>
              <Button type="button" variant="ghost" className="grid h-auto w-full justify-stretch gap-1 p-2 text-left whitespace-normal"
                aria-pressed={selectedId === project.id}
                onClick={() => setSelected(project.id)}
                onMouseEnter={() => setHovered(project.id)} onMouseLeave={() => setHovered(undefined)}
                onFocus={() => setHovered(project.id)} onBlur={() => setHovered(undefined)}>
                <span>{project.name}</span>
                <span className="truncate font-mono text-meta text-text-3" title={project.path}>{project.path}</span>
                {!!project.pendingApprovalCount && <Badge className="w-fit" variant="pending">{project.pendingApprovalCount} 待审批任务</Badge>}
              </Button>
            </li>)}
          </ul>}
      </div>
      <div className="relative min-h-80 min-w-0 bg-bg-app" aria-hidden="true">
        {variant === 'fallback' || failure ? <ArchiveFallback theme={theme} /> :
          nearViewport && <div className="absolute inset-0">
            <Suspense fallback={null}>
              <ArchiveCanvas projects={projects} selectedId={selectedId} hoveredId={hoveredId}
                onSelect={setSelected} onOpen={setSelected} onHover={id => setHovered(id ?? undefined)}
                highQuality adaptive={false} onFailure={() => setFailure(true)} onAutoQuality={() => {}} />
            </Suspense>
          </div>}
      </div>
    </div>
  </section>;
}
