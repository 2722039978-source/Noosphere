export function SectionTitle({
  id, description, number,
  icon,
  accent,
  children,
}: {
  id: string;
  number?: string;
  description: string;
  icon: React.ReactNode;
  accent?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="ns-section-heading">
      {number && <span className="ns-section-number" aria-hidden="true">{number}</span>}
      <div><h2 id={id} className="flex items-center gap-2"><span aria-hidden="true" className={accent}>{icon}</span>{children}</h2><p>{description}</p></div>
    </div>
  );
}
