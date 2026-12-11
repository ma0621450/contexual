export const clientPageClass =
  'mx-auto w-full max-w-[1118px] px-4 pt-8 pb-10 sm:px-6';

export const clientTitleClass =
  'text-[32px] leading-10 font-semibold tracking-[-1.2px] text-white sm:text-[48px] sm:leading-[56px] sm:tracking-[-1.92px]';

export const clientActionClass =
  'bg-white text-[#111111] shadow-none hover:bg-white/90 focus-visible:ring-white/40 focus-visible:ring-offset-0';

export const clientFieldClass =
  'border-white/10 bg-transparent text-white shadow-none selection:bg-white/20 selection:text-white placeholder:text-[#737373] focus-visible:border-white/30 focus-visible:ring-white/20';

export function formatCents(cents: number) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(cents / 100);
}

export function formatCount(value: number) {
  return new Intl.NumberFormat('en-US').format(value);
}

export function formatDay(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function roleLabel(role: string) {
  if (role === 'MANAGER') return 'Manager';
  if (role === 'CONTRIBUTOR') return 'Contributor';
  if (role === 'VIEWER') return 'Viewer';
  return role;
}
