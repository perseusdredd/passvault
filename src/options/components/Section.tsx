import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

export function Section({ title, icon: Icon, children, id }: { title: string; icon?: LucideIcon; children: ReactNode; id?: string }) {
  return (
    <section className="pv-section" id={id}>
      <h2 className="pv-section-title">
        {Icon && <span className="pv-section-icon" aria-hidden="true"><Icon size={16} /></span>}
        {title}
      </h2>
      <div className="pv-section-body">{children}</div>
    </section>
  );
}
