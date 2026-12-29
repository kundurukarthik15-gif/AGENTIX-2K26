import { TEAM_MEMBERS } from '../config/team';
import { SkillForgeLogo } from './BrandLogo';

export function SiteFooter() {
  return (
    <footer className="border-t border-border-hairline bg-[#060A14]">
      <div className="mx-auto max-w-[1280px] px-5 sm:px-6 py-6">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-12 md:items-center">
          {/* Left: Institution & Event Identity */}
          <div className="md:col-span-5 space-y-1">
            <p className="font-display text-sm font-bold tracking-tight text-ink">
              Vignan’s Institute of Information Technology (Autonomous)
            </p>
            <p className="text-xs font-medium text-cyan">
              Department of Data Science
            </p>
            <p className="text-xs text-ink-secondary">
              AGENTIX 2K26
              <span className="mx-2 text-border-strong" aria-hidden="true">–</span>
              AI Quiz Championship
            </p>
          </div>

          {/* Center: Dedicated Team Members & Roles Section (no fictional entries) */}
          <div className="md:col-span-4 md:border-l md:border-border-hairline md:pl-6 space-y-1.5">
            <p className="text-xs font-semibold text-ink-muted">
              Organizing Team
            </p>
            {TEAM_MEMBERS.length === 0 ? (
              <p className="text-xs text-ink-secondary/80 leading-relaxed">
                Team members and designations will be updated here.
              </p>
            ) : (
              <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
                {TEAM_MEMBERS.map((member) => (
                  <li key={`${member.name}-${member.role}`} className="text-xs leading-snug">
                    <span className="font-medium text-ink">{member.name}</span>
                    <span className="mx-1.5 text-border-strong" aria-hidden="true">·</span>
                    <span className="text-ink-muted">{member.role}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Right: SkillForge Club promotional branding only */}
          <div className="md:col-span-3 flex md:justify-end">
            <SkillForgeLogo size="xs" tooltipPosition="top" />
          </div>
        </div>
      </div>
    </footer>
  );
}
