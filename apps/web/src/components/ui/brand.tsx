import { cn } from '../../lib/format';
import { useBranding } from '../../lib/branding';

/** Logo mark: the uploaded platform logo when set, otherwise the VoxPilot brand-kit mark. */
export function LogoMark({ size = 32, className, mono }: { size?: number; className?: string; mono?: boolean }) {
  const { branding } = useBranding();
  if (branding.logoUrl) return <img src={branding.logoUrl} alt="" width={size} height={size} className={cn('shrink-0 object-contain', className)} style={{ width: size, height: size }} />;
  return <DefaultLogoMark size={size} className={className} mono={mono} />;
}

/** VoxPilot logo mark: speech bubble + four-point star + sparkle (brand kit). */
export function DefaultLogoMark({ size = 32, className, mono }: { size?: number; className?: string; mono?: boolean }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={className} aria-hidden="true">
      <defs>
        <linearGradient id="vpm-g" x1="10" y1="6" x2="52" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#B57BFF" />
          <stop offset="0.55" stopColor="#8B3DF0" />
          <stop offset="1" stopColor="#6D28D9" />
        </linearGradient>
        <linearGradient id="vpm-s" x1="46" y1="1" x2="60" y2="15" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#D8C2FF" />
          <stop offset="1" stopColor="#A855F7" />
        </linearGradient>
      </defs>
      <path d="M29 9.5c12.7 0 23 10.1 23 22.6S41.7 54.7 29 54.7c-3.9 0-7.6-.9-10.8-2.6L9.3 56.3c-1.3.6-2.7-.6-2.2-2l2.6-8.4A22.3 22.3 0 0 1 6 32.1C6 19.6 16.3 9.5 29 9.5Z" fill={mono ? '#fff' : 'url(#vpm-g)'} />
      <path d="M29 19.2c1 6.7 3.7 10.4 11.5 12.9-7.8 2.5-10.5 6.2-11.5 12.9-1-6.7-3.7-10.4-11.5-12.9 7.8-2.5 10.5-6.2 11.5-12.9Z" fill={mono ? '#7C3AED' : '#fff'} />
      <path d="M53 2.5c.6 3.6 2.1 5.3 5.6 6-3.5.7-5 2.4-5.6 6-.6-3.6-2.1-5.3-5.6-6 3.5-.7 5-2.4 5.6-6Z" fill={mono ? '#fff' : 'url(#vpm-s)'} />
    </svg>
  );
}

export function Logo({ theme = 'light', size = 32, tagline, className }: { theme?: 'light' | 'dark'; size?: number; tagline?: boolean; className?: string }) {
  const { branding } = useBranding();
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <LogoMark size={size} />
      <span className="flex flex-col leading-none">
        <span className={cn('font-display font-bold tracking-tight', theme === 'dark' ? 'text-white' : 'text-ink-950')} style={{ fontSize: size * 0.68 }}>
          {branding.appName}
        </span>
        {tagline && branding.tagline && (
          <span className={cn('mt-1 font-semibold uppercase', theme === 'dark' ? 'text-brand-300' : 'text-brand-700')} style={{ fontSize: Math.max(8, size * 0.2), letterSpacing: '0.22em' }}>
            {branding.tagline}
          </span>
        )}
      </span>
    </span>
  );
}

/** Animated voice waveform used across marketing and live-call UI. */
export function Waveform({ bars = 9, className, active = true, color = 'bg-white' }: { bars?: number; className?: string; active?: boolean; color?: string }) {
  return (
    <span className={cn('inline-flex h-6 items-center gap-[3px]', className)} aria-hidden="true">
      {Array.from({ length: bars }).map((_, i) => (
        <span
          key={i}
          className={cn('w-[3px] rounded-full', color, active && 'animate-[var(--animate-wave)]')}
          style={{ height: `${[40, 70, 100, 60, 90, 50, 80, 45, 65][i % 9]}%`, animationDelay: `${(i * 0.09).toFixed(2)}s` }}
        />
      ))}
    </span>
  );
}
