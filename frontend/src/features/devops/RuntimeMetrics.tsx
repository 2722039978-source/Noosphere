import { tr } from '../../lib/language.ts';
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
  return isMetric(bytes) ? (bytes / (2 ** 30)).toFixed(1) + ' GiB' : tr("未采集");
}

export function ResourceMeter({ label, percent }: { label: string; percent: number }) {
  return <div className="grid min-w-0 gap-1">
    <Progress className="h-1.5" aria-label={label} getValueLabel={value => value.toFixed(1) + '%'} value={percent} />
    <div className="flex justify-between gap-1 font-mono tabular-nums text-meta text-text-3" aria-hidden="true">
      <span>0</span><span>25</span><span>50</span><span>75</span><span>100%</span>
    </div>
  </div>;
}

export function RuntimeMetrics({ sample }: { sample?: SystemMetrics }) {
  const cpu = readMetric(sample, 'cpu_percent', sample?.cpu?.usage_percent);
  const used = readMetric(sample, 'ram_used_bytes', isMetric(sample?.memory?.used_gb) ? sample.memory.used_gb * (2 ** 30) : undefined);
  const total = readMetric(sample, 'ram_total_bytes', isMetric(sample?.memory?.total_gb) ? sample.memory.total_gb * (2 ** 30) : undefined);
  const memory = isMetric(total) && total > 0 && isMetric(used) ? used / total * 100 : undefined;
  const disk = readMetric(sample, 'disk_used_percent', sample?.disk?.usage_percent);
  const processes = readMetric(sample, 'process_count', sample?.process_count);
  const rows = [
    { name: 'CPU', percent: cpu, detail: isMetric(sample?.cpu?.cores) && sample.cpu.cores > 0 ? sample.cpu.cores + (" " + tr("核")) : undefined },
    { name: tr("内存"), percent: memory, detail: isMetric(used) && isMetric(total) && total > 0 ? capacity(used) + ' / ' + capacity(total) : undefined },
    { name: tr("磁盘"), percent: disk, detail: isMetric(disk) && isMetric(sample?.disk?.free_gb) ? (tr("剩余") + " ") + sample.disk.free_gb.toFixed(1) + ' GiB' : undefined },
    { name: tr("系统进程数"), value: processes?.toLocaleString() },
  ];

  return <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
    {rows.map(({ name, percent, detail, value }) => {
      const measured = isMetric(percent) && percent <= 100;
      return <div key={name} className="ns-shell grid min-w-0 content-start gap-2 rounded-panel border border-border-seam p-3">
        <dt className="text-label font-medium text-text-2">{name}</dt>
        <dd className="grid min-w-0 gap-2">
          <span className="flex flex-wrap items-baseline justify-between gap-x-2 font-mono tabular-nums">
            {measured || value !== undefined ? <span className="text-view">{measured ? percent.toFixed(1) + '%' : value}</span> : <span className="font-sans text-label text-text-3">{tr("未采集")}</span>}
            {detail && <span className="text-label text-text-3">{detail}</span>}
          </span>
          {measured && <ResourceMeter label={name + tr("使用率")} percent={percent} />}
        </dd>
      </div>;
    })}
  </dl>;
}
