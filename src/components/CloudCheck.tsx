import type { SVGProps } from 'react';
export function CloudCheck({ size = 24, strokeWidth = 2, ...props }: SVGProps<SVGSVGElement> & { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}><path d="M19.5 15.6A4.5 4.5 0 0 0 18 7h-1.3a7 7 0 1 0-11.5 8.8" /><path d="m8 17 3 3 5-5" /></svg>;
}
