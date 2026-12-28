import { useState } from 'react';

export const VIGNAN_LOGO_PATH = '/assets/aistudio/image_5b8fca9d.png';
export const SKILLFORGE_LOGO_PATH = '/assets/aistudio/image_3352a559.png';

interface VignanLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

export function VignanLogo({ size = 'md' }: VignanLogoProps) {
  const [failed, setFailed] = useState(false);

  const heightClass =
    size === 'xs'
      ? 'h-8'
      : size === 'sm'
        ? 'h-10 sm:h-11'
        : size === 'lg'
          ? 'h-14 sm:h-16 md:h-[72px] lg:h-[80px]'
          : 'h-11 sm:h-12';

  if (failed) {
    return (
      <span className="font-display text-xs font-extrabold tracking-tight text-ink whitespace-nowrap shrink-0">
        VIGNAN&apos;S IIT
      </span>
    );
  }

  return (
    <img
      src={VIGNAN_LOGO_PATH}
      alt="Vignan's Institute of Information Technology"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${heightClass} w-auto object-contain block shrink-0 select-none`}
    />
  );
}

interface SkillForgeLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showClubTag?: boolean;
  iconOnly?: boolean;
}

export function SkillForgeLogo({
  size = 'md',
  showClubTag = true,
  iconOnly = false,
}: SkillForgeLogoProps) {
  const [failed, setFailed] = useState(false);

  const imgSize =
    size === 'xs'
      ? 'h-7 w-7'
      : size === 'sm'
        ? 'h-8 w-8'
        : size === 'lg'
          ? 'h-14 w-14 sm:h-16 sm:w-16 md:h-[72px] md:w-[72px] lg:h-[80px] lg:w-[80px]'
          : 'h-9 w-9 sm:h-10 sm:w-10';

  if (iconOnly) {
    if (failed) {
      return (
        <span className="font-mono text-sm font-bold text-cyan whitespace-nowrap shrink-0">
          SF
        </span>
      );
    }
    return (
      <img
        src={SKILLFORGE_LOGO_PATH}
        alt="SkillForge Club Logo"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${imgSize} w-auto object-contain block shrink-0 select-none`}
      />
    );
  }

  const nameSize =
    size === 'xs'
      ? 'text-[13px]'
      : size === 'sm'
        ? 'text-[14px]'
        : size === 'lg'
          ? 'text-sm sm:text-base xl:text-[17px]'
          : 'text-[15px] sm:text-base';

  return (
    <div className="inline-flex items-center gap-2.5 shrink-0">
      {!failed ? (
        <img
          src={SKILLFORGE_LOGO_PATH}
          alt="SkillForge Club Logo"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className={`${imgSize} w-auto object-contain shrink-0 block select-none`}
        />
      ) : (
        <div
          className={`${imgSize} flex items-center justify-center font-mono text-xs font-bold text-cyan shrink-0`}
          aria-hidden="true"
        >
          SF
        </div>
      )}
      <div className="min-w-0 leading-none">
        <p className={`font-display font-extrabold tracking-tight text-ink whitespace-nowrap ${nameSize}`}>
          Skill<span className="text-brand-gradient">Forge</span>{' '}
          <span className="text-cyan font-semibold">Club</span>
        </p>
        {showClubTag && (
          <p className="mt-1 text-[10px] font-medium tracking-[0.12em] text-ink-muted whitespace-nowrap">
            Departmental Club
          </p>
        )}
      </div>
    </div>
  );
}

interface InstitutionalHeaderProps {
  sticky?: boolean;
}

/** Minimal official website header containing only the Vignan logo (left) and SkillForge logo (right). */
export function InstitutionalHeader({ sticky = true }: InstitutionalHeaderProps) {
  return (
    <header
      className={`${sticky ? 'sticky top-0 z-30' : ''} border-b border-border-hairline bg-[#060A14]/95 backdrop-blur-md`}
    >
      <div className="accent-rule" />
      <div className="mx-auto flex max-w-[1360px] items-center justify-between gap-4 px-5 sm:px-8 py-2.5 sm:py-3">
        <VignanLogo size="lg" />
        <SkillForgeLogo size="lg" iconOnly />
      </div>
    </header>
  );
}

interface BrandLogoProps {
  compact?: boolean;
  showSubtitle?: boolean;
}

export function BrandLogo({ compact = false, showSubtitle = true }: BrandLogoProps) {
  return (
    <div className="flex items-center gap-3 min-w-0 shrink-0">
      <div className="min-w-0 leading-none">
        <div className="flex items-baseline gap-1.5 whitespace-nowrap">
          <span
            className={`font-display font-extrabold tracking-tight text-brand-gradient ${
              compact ? 'text-[17px]' : 'text-xl'
            }`}
          >
            AGENTIX
          </span>
          <span
            className={`font-mono font-bold tracking-wider text-cyan ${
              compact ? 'text-[13px]' : 'text-sm'
            }`}
          >
            2K26
          </span>
        </div>
        {showSubtitle && (
          <p className="mt-1 font-mono text-[10px] font-medium tracking-[0.16em] text-ink-muted whitespace-nowrap">
            AI QUIZ CHAMPIONSHIP
          </p>
        )}
      </div>
    </div>
  );
}
