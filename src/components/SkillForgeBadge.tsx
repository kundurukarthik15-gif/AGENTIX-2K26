import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { SKILLFORGE_LOGO_PATH, SKILLFORGE_URL } from './BrandLogo';

interface SkillForgeBadgeProps {
  /** Hide during active fullscreen proctored exams so it never distracts or blocks controls. */
  hidden?: boolean;
}

/**
 * Persistent floating bottom-right SkillForge badge linking to https://www.skillforge.net.in/.
 * Expands smoothly on hover/focus to show a mini logo preview + label.
 */
export function SkillForgeBadge({ hidden = false }: SkillForgeBadgeProps) {
  const [failed, setFailed] = useState(false);

  if (hidden) return null;

  return (
    <a
      href={SKILLFORGE_URL}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Visit SkillForge website"
      className="group fixed bottom-5 right-5 z-50 inline-flex items-center rounded-full border border-cyan/35 bg-[#0B1120]/90 p-2 shadow-lg shadow-black/50 backdrop-blur-md cursor-pointer transition-all duration-200 hover:border-cyan/70 hover:bg-[#0E172B] hover:shadow-cyan/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan/80"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#060A14]/80 border border-border-hairline overflow-hidden transition-transform duration-200 group-hover:scale-105">
        {!failed ? (
          <img
            src={SKILLFORGE_LOGO_PATH}
            alt="SkillForge"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="h-7 w-7 object-contain select-none"
          />
        ) : (
          <span className="font-mono text-xs font-bold text-cyan">SF</span>
        )}
      </span>

      <span className="flex max-w-0 items-center gap-1.5 overflow-hidden opacity-0 transition-all duration-200 group-hover:max-w-[160px] group-hover:pl-2.5 group-hover:pr-2 group-hover:opacity-100 group-focus-visible:max-w-[160px] group-focus-visible:pl-2.5 group-focus-visible:pr-2 group-focus-visible:opacity-100 whitespace-nowrap">
        <span className="font-display text-xs font-bold tracking-tight text-ink">
          Skill<span className="text-brand-gradient">Forge</span>
        </span>
        <ExternalLink className="h-3.5 w-3.5 text-cyan shrink-0" aria-hidden="true" />
      </span>
    </a>
  );
}
