import { Progress } from '@/components/ui/progress';
import type { SystemMetrics } from '@/lib/api';

export function isMetric(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function readMetric(metrics: SystemMetrics | undefined, key: string, legacy?: number) {
  const sample = metrics?.samples?.[key];
  const value = sample ? sample.value : legacy;
  return isMetric(value) ? value : undefined;
}

export function capacity(bytes: number | undefined) {
  return isMetric(bytes) ? (bytes / (2 ** 30)).toFixed(1) + ' GiB' : '未采集';
}

export function RuntimeMetrics({ sample }: { sample?: SystemMetrics }) {
  const cpu = readMetric(sample, 'cpu_percent', sample?.cpu?.usage_percent);
  const used = readMetric(sample, 'ram_used_bytes', isMetric(sample?.memory?.used_gb) ? sample.memory.used_gb * (2 ** 30) : undefined);
  const total = readMetric(sample, 'ram_total_bytes', isMetric(sample?.memory?.total_gb) ? sample.memory.total_gb * (2 ** 30) : undefined);
  const memory = isMetric(total) && total > 0 && isMetric(used) ? used / total * 100 : undefined;
  const disk = readMetric(sample, 'disk_used_percent', sample?.disk?.usage_percent);
  const processes = readMetric(sample, 'process_count', sample?.process_count);
  const rows = [
    { name: 'CPU', percent: cpu, detail: isMetric(sample?.cpu?.cores) && sample.cpu.cores > 0 ? sample.cpu.cores + ' 核' : undefined },
    { name: '内存', percent: memory, detail: isMetric(used) && isMetric(total) && total > 0 ? capacity(used) + ' / ' + capacity(total) : undefined },
    { name: '磁盘', percent: disk, detail: isMetric(disk) && isMetric(sample?.disk?.free_gb) ? '剩余 ' + sample.disk.free_gb.toFixed(1) + ' GiB' : undefined },
    { name: '系统进程数', value: processes?.toLocaleString() },
  ];

  return <dl className="divide-y divide-border-soft border-y border-border-soft">
    {rows.map(({ name, percent, detail, value }) => {
      const measured = isMetric(percent) && percent <= 100;
      return <div key={name} className="grid min-h-12 grid-cols-[minmax(6rem,1fr)_minmax(0,2fr)] items-center gap-3 py-2 sm:grid-cols-[9rem_minmax(0,2fr)]">
        <dt className="font-medium">{name}</dt>
        <dd className="grid items-center gap-2 sm:grid-cols-2">
          <span className="flex flex-wrap items-baseline gap-x-2 font-mono tabular-nums">
            {measured || value !== undefined ? <span>{measured ? percent.toFixed(1) + '%' : value}</span> : <span className="font-sans text-label text-text-3">未采集</span>}
            {detail && <span className="text-label text-text-3">{detail}</span>}
          </span>
          {measured && <Progress className="h-1.5 max-w-44" aria-label={name + '使用率'} value={percent} />}
        </dd>
      </div>;
    })}
  </dl>;
}
