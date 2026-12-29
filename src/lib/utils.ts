import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** Value of a brand variable from index.css (--brand-navy, ...), for libraries
 *  such as the MUI theme that need a real color instead of var(). */
export function brandVar(name: `--brand-${string}`, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}
